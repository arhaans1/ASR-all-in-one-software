"use server";

import {
  adjustMemberPoints,
  awardBadge,
  awardCustomPointAction,
  deleteChannelPointsRule,
  deleteCustomPointAction,
  deleteLevelStep,
  LEVEL_STEP_KINDS,
  LEVEL_UNLOCK_MODES,
  markEventAttendance,
  saveChannelPointsRule,
  saveCustomPointAction,
  saveLevelStep,
  unmarkEventAttendance,
  type LevelStepKind,
  type LevelUnlockMode,
  BADGE_CRITERIA,
  CHALLENGE_STATUSES,
  deleteBadge,
  deleteChallenge,
  deleteCommunityTeam,
  EVENT_JOIN_TYPES,
  POINTS_RULE_KEYS,
  revokeBadge,
  saveBadge,
  saveChallenge,
  saveCommunityTeam,
  setChallengeStatus,
  setChallengeTasks,
  setCommunityTeamMembers,
  setEngagementSettings,
  setLevels,
  setPointsRules,
  updateEventLive,
  UserFacingError,
  type BadgeCriteria,
  type ChallengeStatus,
  type ChallengeTaskInput,
  type EngagementScope,
  type EventJoinType,
  type LevelInput,
  type PointsRuleInput,
  type FeedWidgetsInput,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

// The Engagement tab's actions (docs/COMMUNITY.md "Engagement"): as the person (RLS: "Moderate the community" or an
// account admin), in the community being worked on (docs/MULTI-PORTAL.md "In the CRM").

const page = (sub: string) => `/s/${sub}/learning/engagement`;
async function scope(sub: string): Promise<EngagementScope> {
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}
const on = (form: FormData, key: string) => form.get(key) === "on";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (form: FormData, key: string) => {
  const v = formText(form, key);
  return v === "" ? null : Number(v);
};

export async function pointsRulesAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const rules: PointsRuleInput[] = POINTS_RULE_KEYS.map((key) => ({
      key,
      points: num(form, `points_${key}`) ?? 0,
      dailyCap: num(form, `cap_${key}`) || null,
      enabled: on(form, `on_${key}`),
    }));
    await asUser((tx) => setPointsRules(tx, s, rules));
    revalidatePath(page(sub));
    return { message: "Points saved. New activity earns the new amounts." };
  });
}

export async function adjustPointsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const contactId = formText(form, "contactId");
    if (!uuid.test(contactId)) throw new UserFacingError("Pick a member.");
    const r = await asUser((tx) => adjustMemberPoints(tx, s, { contactId, points: formText(form, "points"), note: formText(form, "note") }));
    revalidatePath(page(sub));
    return { message: `Done. Their total is now ${r.total.toLocaleString("en-IN")} points.` };
  });
}

export async function levelsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const levels: LevelInput[] = [];
    for (let i = 1; i <= 20; i++) {
      const name = formText(form, `name_${i}`);
      if (!name) continue;
      const mode = formText(form, `mode_${i}`) as LevelUnlockMode;
      levels.push({
        level: levels.length + 1,
        name,
        minPoints: num(form, `min_${i}`) ?? 0,
        // Only what the form shows is sent, so a level keeps the rest (setLevels).
        ...(form.has(`icon_${i}`) ? { icon: formText(form, `icon_${i}`) || null } : {}),
        ...(form.has(`badge_${i}`) ? { badge: formText(form, `badge_${i}`) || null } : {}),
        ...(form.has(`badgeImage_${i}`) ? { badgeImageUrl: formText(form, `badgeImage_${i}`) || null } : {}),
        ...(form.has(`description_${i}`) ? { description: formText(form, `description_${i}`) || null } : {}),
        ...(form.has(`reward_${i}`) ? { reward: formText(form, `reward_${i}`) || null } : {}),
        ...((LEVEL_UNLOCK_MODES as readonly string[]).includes(mode) ? { unlockMode: mode } : {}),
        ...(form.has(`tier_${i}`) ? { requiredTierId: formText(form, `tier_${i}`) || null } : {}),
      });
    }
    if (!levels.length) throw new UserFacingError("Keep at least one level, or use Reset to go back to the default nine.");
    await asUser((tx) => setLevels(tx, s, levels));
    revalidatePath(page(sub));
    return { message: "Levels saved." };
  });
}

export async function resetLevelsAction(sub: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => setLevels(tx, s, []));
    revalidatePath(page(sub));
    return { message: "Back to the default nine levels." };
  });
}

export async function badgeAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const id = formText(form, "id");
    const criteria = formText(form, "criteria") as BadgeCriteria;
    if (!(BADGE_CRITERIA as readonly string[]).includes(criteria)) throw new UserFacingError("Pick how the badge is earned.");
    await asUser((tx) =>
      saveBadge(tx, s, {
        ...(uuid.test(id) ? { id } : {}),
        name: formText(form, "name"),
        description: formText(form, "description") || null,
        color: formText(form, "color") || null,
        // Only what the form has: a badge's icon isn't in it, so saving must not wipe it (saveBadge keeps what's left out).
        ...(form.has("icon") ? { icon: formText(form, "icon") || null } : {}),
        ...(form.has("imageUrl") ? { imageUrl: formText(form, "imageUrl") || null } : {}),
        criteria,
        threshold: criteria === "manual" ? null : num(form, "threshold"),
        enabled: id ? on(form, "enabled") : true,
      }),
    );
    revalidatePath(page(sub));
    return { message: id ? "Badge saved." : "Badge added. Members who already qualify get it with their next activity." };
  });
}

export async function deleteBadgeAction(sub: string, badgeId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteBadge(tx, sub, badgeId));
    revalidatePath(page(sub));
    return { message: "Badge deleted." };
  });
}

export async function awardBadgeAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const badgeId = formText(form, "badgeId");
    const contactId = formText(form, "contactId");
    if (!uuid.test(badgeId) || !uuid.test(contactId)) throw new UserFacingError("Pick a badge and a member.");
    await asUser((tx) => awardBadge(tx, s, badgeId, contactId));
    revalidatePath(page(sub));
    return { message: "Badge given." };
  });
}

export async function revokeBadgeAction(sub: string, badgeId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const contactId = formText(form, "contactId");
    if (!uuid.test(contactId)) throw new UserFacingError("Pick a member.");
    await asUser((tx) => revokeBadge(tx, s, badgeId, contactId));
    revalidatePath(page(sub));
    return { message: "Badge taken back." };
  });
}

export async function teamAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const id = formText(form, "id");
    await asUser((tx) => saveCommunityTeam(tx, s, { ...(uuid.test(id) ? { id } : {}), name: formText(form, "name"), color: formText(form, "color") || null }));
    revalidatePath(page(sub));
    return { message: id ? "Team saved." : "Team added. Add its members below." };
  });
}

export async function deleteTeamAction(sub: string, teamId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCommunityTeam(tx, sub, teamId));
    revalidatePath(page(sub));
    return { message: "Team deleted. Its members keep their points." };
  });
}

export async function teamMembersAction(sub: string, teamId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const ids = form.getAll("contactId").map(String).filter((x) => uuid.test(x));
    await asUser((tx) => setCommunityTeamMembers(tx, s, teamId, ids, "set"));
    revalidatePath(page(sub));
    return { message: `${ids.length} ${ids.length === 1 ? "member" : "members"} on the team.` };
  });
}

export async function challengeAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    const was = formText(form, "id");
    id = await asUser((tx) =>
      saveChallenge(tx, s, {
        ...(uuid.test(was) ? { id: was } : {}),
        title: formText(form, "title"),
        description: formText(form, "description") || null,
        coverUrl: formText(form, "coverUrl"),
        startsOn: formText(form, "startsOn"),
        days: formText(form, "days"),
        allowNotes: on(form, "allowNotes"),
      }),
    ).then((x) => x ?? "");
    revalidatePath(page(sub));
    return { message: "Challenge saved." };
  });
  if (state?.error || formText(form, "id")) return state;
  redirect(`${page(sub)}?tab=challenges&c=${id}`);
}

/** Tasks as lines: "3 | Walk 20 minutes | optional details" (day | task | details). */
export async function challengeTasksAction(sub: string, challengeId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const ids = new Map<string, string>();
    for (const [k, v] of form.entries()) if (k.startsWith("key_") && uuid.test(String(v))) ids.set(k.slice(4), String(v));
    const tasks: ChallengeTaskInput[] = [];
    for (const [n, raw] of formText(form, "tasks").split("\n").entries()) {
      const line = raw.trim();
      if (!line) continue;
      const [d, title, ...rest] = line.split("|").map((x) => x.trim());
      const day = Number(d);
      if (!Number.isInteger(day) || day < 1 || !title) throw new UserFacingError(`Line ${n + 1}: write it as "day | task", like "1 | Walk 20 minutes".`);
      const key = `${day}|${title}`;
      tasks.push({ ...(ids.get(key) ? { id: ids.get(key) } : {}), day, title, description: rest.join(" | ") || null });
    }
    await asUser((tx) => setChallengeTasks(tx, s, challengeId, tasks));
    revalidatePath(page(sub));
    return { message: `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} saved.` };
  });
}

export async function challengeStatusAction(sub: string, challengeId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const status = formText(form, "status") as ChallengeStatus;
    if (!(CHALLENGE_STATUSES as readonly string[]).includes(status)) throw new UserFacingError("Pick a status.");
    await asUser((tx) => setChallengeStatus(tx, s, challengeId, status));
    revalidatePath(page(sub));
    return { message: status === "published" ? "Published. Members see it under Challenges." : "Saved." };
  });
}

export async function deleteChallengeAction(sub: string, challengeId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteChallenge(tx, sub, challengeId));
    revalidatePath(page(sub));
  });
  if (state?.error) return state;
  redirect(`${page(sub)}?tab=challenges`);
}

export async function eventLiveAction(sub: string, eventId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const joinType = formText(form, "joinType") as EventJoinType;
    if (!(EVENT_JOIN_TYPES as readonly string[]).includes(joinType)) throw new UserFacingError("Pick how members join.");
    const r = await asUser((tx) =>
      updateEventLive(tx, s, eventId, {
        joinType,
        youtubeUrl: formText(form, "youtubeUrl"),
        coverUrl: formText(form, "coverUrl"),
        rsvpEnabled: on(form, "rsvpEnabled"),
        rsvpLimit: num(form, "rsvpLimit"),
        replayUrl: formText(form, "replayUrl"),
        replayChannelId: formText(form, "replayChannelId"),
        seriesLabel: formText(form, "seriesLabel") || null,
      }),
    );
    revalidatePath(page(sub));
    return { message: r.replayPosted ? "Saved, and the replay is posted to the community." : "Event saved." };
  });
}

export async function engagementSettingsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) =>
      setEngagementSettings(tx, s, { replayChannelId: formText(form, "replayChannelId"), recordingsPage: on(form, "recordingsPage"), checkinsEnabled: on(form, "checkinsEnabled") }),
    );
    revalidatePath(page(sub));
    return { message: "Saved." };
  });
}

/** Effort-only mode (docs/COMMUNITY.md "Effort-only mode"). */
export async function effortOnlyAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const r = await asUser((tx) =>
      setEngagementSettings(tx, s, { effortOnlyMode: on(form, "effortOnlyMode"), winsChannelId: formText(form, "winsChannelId"), effortOnlyNotice: formText(form, "effortOnlyNotice") || null }),
    );
    revalidatePath(page(sub));
    return { message: r.effortOnlyMode ? "Effort-only mode is on." : "Saved." };
  });
}

export async function channelRuleAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const channelId = formText(form, "channelId");
    if (!uuid.test(channelId)) throw new UserFacingError("Pick a channel.");
    await asUser((tx) =>
      saveChannelPointsRule(tx, s, {
        channelId,
        points: num(form, "points") ?? 0,
        dailyCap: num(form, "dailyCap") || null,
        enabled: form.has("enabled") ? on(form, "enabled") : true,
        countsAsCheckin: on(form, "countsAsCheckin"),
      }),
    );
    revalidatePath(page(sub));
    return { message: "Channel points saved." };
  });
}

export async function deleteChannelRuleAction(sub: string, channelId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => deleteChannelPointsRule(tx, s, channelId));
    revalidatePath(page(sub));
    return { message: "Removed. Posts there earn the usual post points again." };
  });
}

export async function customActionAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const id = formText(form, "id");
    await asUser((tx) =>
      saveCustomPointAction(tx, s, {
        ...(uuid.test(id) ? { id } : {}),
        label: formText(form, "label"),
        description: formText(form, "description") || null,
        points: num(form, "points") ?? undefined,
        dailyCap: num(form, "dailyCap") || null,
        ...(id ? { enabled: on(form, "enabled") } : {}),
        isEffortOnly: on(form, "isEffortOnly"),
      }),
    );
    revalidatePath(page(sub));
    return { message: id ? "Action saved." : "Action added. Give it to members below." };
  });
}

export async function deleteCustomActionAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => deleteCustomPointAction(tx, s, id));
    revalidatePath(page(sub));
    return { message: "Action deleted. Points already given stay." };
  });
}

export async function awardActionAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const contactId = formText(form, "contactId");
    if (!uuid.test(contactId)) throw new UserFacingError("Pick a member.");
    const n = await asUser((tx) => awardCustomPointAction(tx, s, { contactId, actionKey: formText(form, "actionKey"), note: formText(form, "note") || null }));
    revalidatePath(page(sub));
    return { message: n > 0 ? `Given: ${n} ${n === 1 ? "point" : "points"}.` : "Recorded, but they've reached today's cap for it, so no points this time." };
  });
}

export async function levelStepAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const kind = formText(form, "kind") as LevelStepKind;
    if (!(LEVEL_STEP_KINDS as readonly string[]).includes(kind)) throw new UserFacingError("Pick what the step counts.");
    const id = formText(form, "id");
    await asUser((tx) =>
      saveLevelStep(tx, s, {
        ...(uuid.test(id) ? { id } : {}),
        level: formText(form, "level"),
        kind,
        target: formText(form, `target_${kind}`) || null,
        appId: formText(form, "appId") || null,
        count: num(form, "count"),
        days: num(form, "days"),
        label: formText(form, "label") || null,
        effortOnlySafe: !on(form, "countsResult"),
      }),
    );
    revalidatePath(page(sub));
    return { message: "Step saved." };
  });
}

export async function deleteLevelStepAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => deleteLevelStep(tx, s, id));
    revalidatePath(page(sub));
    return { message: "Step removed." };
  });
}

/** The team marks who was at one date of an event (docs/COMMUNITY.md "Attendance"). */
export async function attendanceAction(sub: string, eventId: string, occursAt: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const ids = form.getAll("contactId").map(String).filter((x) => uuid.test(x));
    const r = await asUser((tx) => markEventAttendance(tx, s, { eventId, occursAt, contactIds: ids, note: formText(form, "note") || null }));
    revalidatePath(page(sub));
    return { message: `${r.added} marked as attending${r.already ? ` (${r.already} already counted)` : ""}.` };
  });
}

export async function unmarkAttendanceAction(sub: string, eventId: string, occursAt: string, contactId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => unmarkEventAttendance(tx, s, { eventId, occursAt, contactIds: [contactId] }));
    revalidatePath(page(sub));
    return { message: "Taken off the list, with the points." };
  });
}

/** The feed's right rail: its boxes' order and which show (docs/COMMUNITY.md "Right rail"). */
export async function railAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    let rail: unknown = null;
    try {
      rail = JSON.parse(formText(form, "rail"));
    } catch {
      /* not JSON: refused below */
    }
    if (!Array.isArray(rail)) throw new UserFacingError("Reload the page and try again.");
    await asUser((tx) => setEngagementSettings(tx, s, { widgets: { rail: rail as FeedWidgetsInput["rail"] } }));
    revalidatePath(page(sub));
    return { message: "Right rail saved." };
  });
}

export async function widgetsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) =>
      setEngagementSettings(tx, s, {
        widgets: {
          hero: {
            enabled: on(form, "heroEnabled"),
            title: formText(form, "heroTitle"),
            body: formText(form, "heroBody"),
            imageUrl: formText(form, "heroImageUrl"),
            ctaLabel: formText(form, "heroCtaLabel"),
            ctaUrl: formText(form, "heroCtaUrl"),
          },
          countdown: { enabled: on(form, "countdownEnabled") },
          events: { enabled: on(form, "eventsEnabled") },
        },
      }),
    );
    revalidatePath(page(sub));
    return { message: "Widgets saved." };
  });
}
