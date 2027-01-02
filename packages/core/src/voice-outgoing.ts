import { voiceCallSchedules, voiceMeetingTypes, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { WEEKDAYS } from "./availability";
import { sendCallAlert } from "./comm-calls";
import { call } from "./comm-rpc";
import { isPermissionDenied, UserFacingError } from "./errors";
import { isTimeZone } from "./my-profile";
import type { VoiceClientPerson, VoiceMeetingType, VoiceRing, VoiceSchedule } from "./voice-agent-client";

/** Calls the voice Account Manager makes, when it makes them by itself, and the meetings it can book (docs/VOICE-AGENT.md "Outgoing calls"). */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const denied = (message: string) => (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code === "22023" && cause.message) throw new UserFacingError(`${cause.message[0]!.toUpperCase()}${cause.message.slice(1)}.`);
  throw error;
};
const parse = <S extends z.ZodType>(schema: S, input: unknown): z.output<S> => {
  const r = schema.safeParse(input);
  if (!r.success) throw new UserFacingError(r.error.issues[0]?.message ?? "Check what you filled in.");
  return r.data;
};

// ── Calling a client now ──

/** The client's people it can call, whoever talks to the agency most first (the agency's team on that client). */
export const listVoiceClientPeople = async (tx: UserTx, subAccountId: string) => (await call<VoiceClientPerson[] | null>(tx, sql`select app.voice_client_people(${subAccountId}::uuid) as v`)) ?? [];

export const voicePurpose = z.string().trim().min(1, "Say what the call is about.").max(1000, "Keep it under 1,000 characters.");
/** "Have the Account Manager call": rings the client's person in the app. Then sendCallAlert(service, "voice", id) tells their phone. */
export async function callClientByVoice(tx: UserTx, input: { subAccountId: string; userId: string | null; purpose: string }): Promise<string> {
  return call<string>(tx, sql`select app.voice_call_client(${input.subAccountId}::uuid, ${input.userId}::uuid, ${parse(voicePurpose, input.purpose)}) as v`);
}

/** A call from it, ringing for the signed-in person now. */
export async function incomingVoiceCall(tx: UserTx): Promise<VoiceRing | null> {
  const r = await call<{ id: string; sub_account_id: string; name: string; avatar: string; notice: string; created_at: string } | null>(tx, sql`select app.voice_incoming() as v`);
  return r && { id: r.id, subAccountId: r.sub_account_id, name: r.name, avatar: r.avatar, notice: r.notice, createdAt: r.created_at };
}
/** They answered here. False: it stopped ringing, or they answered on another device. */
export const acceptVoiceCall = (tx: UserTx, callId: string) => call<boolean>(tx, sql`select app.voice_call_accept(${callId}::uuid) as v`);

// ── By itself ──

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time.");
const zone = z.string().refine(isTimeZone, "Pick a time zone.");
export const voiceScheduleInput = z.object({
  kind: z.enum(["weekly", "before_meeting", "once"]),
  userId: z.uuid().nullable().default(null),
  purpose: voicePurpose,
  days: z.array(z.enum(WEEKDAYS)).max(7).default([]),
  atTime: time.nullable().default(null),
  timezone: zone.default("Asia/Kolkata"),
  minutesBefore: z.number().int().min(5, "At least 5 minutes before.").max(2880, "At most 2 days before.").nullable().default(null),
  /** Once: when. */
  at: z.iso.datetime({ offset: true }).nullable().default(null),
  enabled: z.boolean().default(true),
}).superRefine((d, ctx) => {
  const say = (message: string) => ctx.addIssue({ code: "custom", message });
  if (d.kind === "weekly" && !d.days.length) say("Pick at least one day.");
  if (d.kind === "weekly" && !d.atTime) say("Pick a time.");
  if (d.kind === "before_meeting" && !d.minutesBefore) say("Say how long before the meeting.");
  if (d.kind === "once" && !d.at) say("Pick when to call.");
});

export async function listVoiceSchedules(tx: UserTx, subAccountId: string): Promise<VoiceSchedule[]> {
  const rows = await tx
    .select({ r: voiceCallSchedules, person: sql<string | null>`(select coalesce(nullif(btrim(p.full_name), ''), p.email) from public.profiles p where p.id = ${voiceCallSchedules.userId})` })
    .from(voiceCallSchedules).where(eq(voiceCallSchedules.subAccountId, subAccountId)).orderBy(asc(voiceCallSchedules.createdAt));
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return rows.map(({ r, person }) => ({ id: r.id, kind: r.kind as VoiceSchedule["kind"], userId: r.userId, person, purpose: r.purpose, days: r.days, atTime: r.atTime, timezone: r.timezone, minutesBefore: r.minutesBefore, enabled: r.enabled, nextRunAt: iso(r.nextRunAt), lastRunAt: iso(r.lastRunAt), lastError: r.lastError }));
}

const NOT_YOURS = "Only the agency's team on this client can change its calls, while the Account Manager is on for it.";
/** Adds a schedule, or changes one (`id`). */
export async function saveVoiceSchedule(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof voiceScheduleInput>, id: string | null = null): Promise<string> {
  const d = parse(voiceScheduleInput, input);
  const row = {
    kind: d.kind, userId: d.userId, purpose: d.purpose, timezone: d.timezone, enabled: d.enabled, lastError: "",
    days: d.kind === "weekly" ? d.days : [], atTime: d.kind === "weekly" ? d.atTime : null, minutesBefore: d.kind === "before_meeting" ? d.minutesBefore : null,
    nextRunAt: d.kind === "once" && d.at ? new Date(d.at) : null,
  };
  if (d.kind === "once" && d.enabled && row.nextRunAt!.getTime() < Date.now() - 60_000) throw new UserFacingError("Pick a time that hasn't passed.");
  const [saved] = id
    ? await tx.update(voiceCallSchedules).set(row).where(and(eq(voiceCallSchedules.id, id), eq(voiceCallSchedules.subAccountId, scope.subAccountId))).returning({ id: voiceCallSchedules.id }).catch(denied(NOT_YOURS))
    : await tx.insert(voiceCallSchedules).values({ ...row, agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId }).returning({ id: voiceCallSchedules.id }).catch(denied(NOT_YOURS));
  if (!saved) throw new UserFacingError("That schedule isn't there any more.");
  return saved.id;
}
/** On or off, without touching the rest. */
export async function setVoiceScheduleOn(tx: UserTx, subAccountId: string, id: string, enabled: boolean): Promise<void> {
  const done = await tx.update(voiceCallSchedules).set({ enabled }).where(and(eq(voiceCallSchedules.id, id), eq(voiceCallSchedules.subAccountId, subAccountId))).returning({ id: voiceCallSchedules.id }).catch(denied(NOT_YOURS));
  if (!done.length) throw new UserFacingError("That schedule isn't there any more.");
}
export async function deleteVoiceSchedule(tx: UserTx, subAccountId: string, id: string): Promise<void> {
  await tx.delete(voiceCallSchedules).where(and(eq(voiceCallSchedules.id, id), eq(voiceCallSchedules.subAccountId, subAccountId)));
}

/** Rings everyone whose scheduled call is due, and pushes those calls for as long as they ring (withService). */
export async function runVoiceSchedules(run: Run, alert: typeof sendCallAlert = sendCallAlert): Promise<number> {
  const ids = await run((tx) => call<string[]>(tx, sql`select to_jsonb(app.voice_schedules_run()) as v`));
  await Promise.all(ids.map((id) => alert(run, "voice", id)));
  return ids.length;
}

// ── Meetings it can book ──

export const voiceMeetingTypeInput = z.object({
  name: z.string().trim().min(1, "Give the meeting a name.").max(80, "Keep the name under 80 characters."),
  whenToUse: z.string().trim().max(500, "Keep it under 500 characters.").default(""),
  minutes: z.number().int().min(10, "At least 10 minutes.").max(240, "At most 4 hours."),
  memberIds: z.array(z.uuid()).max(30).default([]),
  days: z.array(z.enum(WEEKDAYS)).min(1, "Pick at least one day.").max(7),
  fromTime: time,
  toTime: time,
  timezone: zone.default("Asia/Kolkata"),
}).refine((d) => d.fromTime < d.toTime, "The end has to be after the start.");

export async function listVoiceMeetingTypes(tx: UserTx, agencyId: string): Promise<VoiceMeetingType[]> {
  const t = voiceMeetingTypes;
  return tx.select({ id: t.id, name: t.name, whenToUse: t.whenToUse, minutes: t.minutes, memberIds: t.memberIds, days: t.days, fromTime: t.fromTime, toTime: t.toTime, timezone: t.timezone }).from(t).where(eq(t.agencyId, agencyId)).orderBy(asc(t.position), asc(t.createdAt));
}
const NOT_TRAINER = "Only the platform owner and the agency's people with the AI settings permission can change this.";
export async function saveVoiceMeetingType(tx: UserTx, scope: { agencyId: string; userId: string }, input: z.input<typeof voiceMeetingTypeInput>, id: string | null = null): Promise<string> {
  const d = parse(voiceMeetingTypeInput, input);
  const t = voiceMeetingTypes;
  if (!id) {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(eq(t.agencyId, scope.agencyId));
    if ((n?.n ?? 0) >= 20) throw new UserFacingError("20 kinds of meetings is the most.");
  }
  const [saved] = id
    ? await tx.update(t).set(d).where(and(eq(t.id, id), eq(t.agencyId, scope.agencyId))).returning({ id: t.id }).catch(denied(NOT_TRAINER))
    : await tx.insert(t).values({ ...d, agencyId: scope.agencyId, createdBy: scope.userId, position: Math.floor(Date.now() / 1000) }).returning({ id: t.id }).catch(denied(NOT_TRAINER));
  if (!saved) throw new UserFacingError(NOT_TRAINER);
  return saved.id;
}
export async function deleteVoiceMeetingType(tx: UserTx, agencyId: string, id: string): Promise<void> {
  await tx.delete(voiceMeetingTypes).where(and(eq(voiceMeetingTypes.id, id), eq(voiceMeetingTypes.agencyId, agencyId)));
}
