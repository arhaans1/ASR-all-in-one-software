import { memberships, notificationDefaults, notificationPreferences, subAccounts, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES, notificationType, resolveChannels, type ChannelChoices, type ChannelSwitches } from "./notification-types";

/**
 * Notification settings by type (docs/PUSH.md "Notification settings"): a person's own choices win over their
 * account's, which win over what the agency set for that account, which win over the type's own default. The database
 * applies the same order when a notification is made (app.notification_channels).
 */

/** Who a default was set by: the agency, for one of its accounts, or the account itself, for its own team. */
export type DefaultsLevel = "agency" | "account";
export type NotificationSetting = {
  type: string;
  /** What happens now. */
  channels: ChannelSwitches;
  /** True when this level has a choice of its own on at least one switch. */
  own: boolean;
  /** Your own settings only: your accounts have different defaults and you haven't chosen, so it depends on the account. */
  varies?: boolean;
  /** Your own settings only, for types with a sound of their own in the phone app: whether it plays. */
  sound?: boolean;
};
export type ChannelChange = { type: string; sound?: boolean } & Partial<ChannelSwitches>;

type Row = { type: string; sound?: boolean | null; push: boolean | null; email: boolean | null; inApp: boolean | null };
const byType = (rows: Row[]) => new Map<string, ChannelChoices & { sound?: boolean | null }>(rows.map((r) => [r.type, r]));
const hasOwn = (c?: ChannelChoices) => NOTIFICATION_CHANNELS.some((ch) => c?.[ch] != null);

async function defaultRows(tx: UserTx, subAccountId: string) {
  const rows = await tx
    .select({ level: notificationDefaults.level, type: notificationDefaults.type, push: notificationDefaults.push, email: notificationDefaults.email, inApp: notificationDefaults.inApp })
    .from(notificationDefaults)
    .where(eq(notificationDefaults.subAccountId, subAccountId));
  return { agency: byType(rows.filter((r) => r.level === "agency")), account: byType(rows.filter((r) => r.level === "account")) };
}

/** One account's defaults as that level sees them (the account's own sit on top of the agency's). */
export async function getNotificationDefaults(tx: UserTx, subAccountId: string, level: DefaultsLevel): Promise<NotificationSetting[]> {
  const rows = await defaultRows(tx, subAccountId);
  return NOTIFICATION_TYPES.map((t) => ({
    type: t.key,
    channels: level === "agency" ? resolveChannels(t, rows.agency.get(t.key)) : resolveChannels(t, rows.account.get(t.key), rows.agency.get(t.key)),
    own: hasOwn(rows[level].get(t.key)),
  }));
}

/** The signed-in person's settings: their own choices, else the defaults of the accounts whose team they're on. */
export async function getMyNotificationSettings(tx: UserTx, userId: string): Promise<NotificationSetting[]> {
  const mine = byType(
    await tx
      .select({ type: notificationPreferences.type, push: notificationPreferences.push, email: notificationPreferences.email, inApp: notificationPreferences.inApp, sound: notificationPreferences.sound })
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId)),
  );
  const rows = await tx
    .select({
      sub: memberships.subAccountId,
      level: notificationDefaults.level,
      type: notificationDefaults.type,
      push: notificationDefaults.push,
      email: notificationDefaults.email,
      inApp: notificationDefaults.inApp,
    })
    .from(memberships)
    .innerJoin(subAccounts, and(eq(subAccounts.id, memberships.subAccountId), eq(subAccounts.status, "active"), isNull(subAccounts.deletedAt)))
    .leftJoin(notificationDefaults, eq(notificationDefaults.subAccountId, memberships.subAccountId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active")));
  const subs = [...new Set(rows.map((r) => r.sub))];
  const choice = new Map(rows.filter((r) => r.type).map((r) => [`${r.sub} ${r.level} ${r.type}`, r as ChannelChoices]));
  return NOTIFICATION_TYPES.map((t) => {
    const own = mine.get(t.key);
    const each = subs.map((s) => resolveChannels(t, own, choice.get(`${s} account ${t.key}`), choice.get(`${s} agency ${t.key}`)));
    if (!each.length) each.push(resolveChannels(t, own));
    const on = (c: (typeof NOTIFICATION_CHANNELS)[number]) => each.some((e) => e[c]);
    return {
      type: t.key,
      channels: { push: on("push"), email: on("email"), inApp: on("inApp") },
      own: hasOwn(own) || own?.sound != null,
      ...(t.sound ? { sound: own?.sound ?? true } : {}),
      varies: NOTIFICATION_CHANNELS.some((c) => each.some((e) => e[c] !== each[0]![c])),
    };
  });
}

/** Only known types and the switches that were sent. */
function clean(changes: ChannelChange[]): ChannelChange[] {
  return changes.map((c) => {
    if (!notificationType(c.type)) throw new UserFacingError(`There's no notification type "${c.type}".`);
    return c;
  }).filter((c) => c.sound !== undefined || NOTIFICATION_CHANNELS.some((ch) => c[ch] !== undefined));
}

/** The switches in `wanted` that differ from what's shown now: only those become someone's own choice. */
export function changedSwitches(now: NotificationSetting[], wanted: ({ type: string; sound?: boolean } & ChannelSwitches)[]): ChannelChange[] {
  const shown = new Map(now.map((s) => [s.type, s]));
  return wanted.flatMap((w) => {
    const was = shown.get(w.type);
    if (!was) return [];
    const diff: Partial<ChannelSwitches> & { sound?: boolean } = Object.fromEntries(NOTIFICATION_CHANNELS.filter((c) => was.channels[c] !== w[c]).map((c) => [c, w[c]]));
    if (was.sound !== undefined && w.sound !== undefined && was.sound !== w.sound) diff.sound = w.sound;
    return Object.keys(diff).length ? [{ type: w.type, ...diff }] : [];
  });
}

const values = (c: ChannelChange) => ({ push: c.push ?? null, email: c.email ?? null, inApp: c.inApp ?? null });
/** On a repeat, a switch that wasn't sent keeps its choice. */
const keep = (table: string) => ({
  push: sql.raw(`coalesce(excluded.push, ${table}.push)`),
  email: sql.raw(`coalesce(excluded.email, ${table}.email)`),
  inApp: sql.raw(`coalesce(excluded.in_app, ${table}.in_app)`),
});

export async function setMyNotificationSettings(tx: UserTx, userId: string, changes: ChannelChange[]): Promise<void> {
  for (const c of clean(changes)) {
    if (c.sound !== undefined && !notificationType(c.type)?.sound) throw new UserFacingError(`"${c.type}" has no sound of its own.`);
    await tx
      .insert(notificationPreferences)
      .values({ userId, type: c.type, ...values(c), sound: c.sound ?? null })
      .onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.type], set: { ...keep("notification_preferences"), sound: sql`coalesce(excluded.sound, notification_preferences.sound)` } });
  }
}

/** Forgets the person's own choices: they follow their accounts' defaults again. */
export async function resetMyNotificationSettings(tx: UserTx, userId: string): Promise<void> {
  await tx.delete(notificationPreferences).where(eq(notificationPreferences.userId, userId));
}

const NOT_ALLOWED: Record<DefaultsLevel, string> = {
  agency: "Only agency owners can set an account's default notifications.",
  account: "Only people who can change this account's settings can change its default notifications.",
};

export async function canSetNotificationDefaults(tx: UserTx, scope: { agencyId: string; subAccountId: string }, level: DefaultsLevel): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(
    level === "agency" ? sql`select app.is_agency_owner(${scope.agencyId}::uuid) as ok` : sql`select app.can_manage_sub_account(${scope.subAccountId}::uuid) as ok`,
  );
  return Boolean(row?.ok);
}

export async function setNotificationDefaults(tx: UserTx, scope: { agencyId: string; subAccountId: string }, level: DefaultsLevel, changes: ChannelChange[]): Promise<void> {
  const list = clean(changes.map(({ sound: _, ...c }) => c)); // the sound is each person's own
  if (!(await canSetNotificationDefaults(tx, scope, level))) throw new UserFacingError(NOT_ALLOWED[level]);
  for (const c of list) {
    await tx
      .insert(notificationDefaults)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, level, type: c.type, ...values(c) })
      .onConflictDoUpdate({ target: [notificationDefaults.subAccountId, notificationDefaults.level, notificationDefaults.type], set: keep("notification_defaults") });
  }
}

/** Forgets one level's defaults for an account: the account follows the agency again, the agency the app's own. */
export async function resetNotificationDefaults(tx: UserTx, scope: { agencyId: string; subAccountId: string }, level: DefaultsLevel): Promise<void> {
  if (!(await canSetNotificationDefaults(tx, scope, level))) throw new UserFacingError(NOT_ALLOWED[level]);
  await tx.delete(notificationDefaults).where(and(eq(notificationDefaults.subAccountId, scope.subAccountId), eq(notificationDefaults.level, level)));
}
