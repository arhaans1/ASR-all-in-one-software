"use server";

import {
  CHANNEL_LOCK_MODES,
  deletePointReward,
  grantRewardManually,
  grantRewardRetroactively,
  REWARD_TYPES,
  revokeMemberReward,
  savePointReward,
  setChannelReadLock,
  setLessonRewardLock,
  UserFacingError,
  type ChannelLockMode,
  type EngagementScope,
  type RewardType,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

// Rewards & locks (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward locks"): as the person (RLS:
// "Moderate the community" or an account admin; locking a lesson needs Courses edit), in the community being worked on.

const page = (sub: string) => `/s/${sub}/learning/rewards`;
async function scope(sub: string): Promise<EngagementScope> {
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const on = (form: FormData, key: string) => form.get(key) === "on";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

export async function rewardAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const id = formText(form, "id");
    const rewardType = formText(form, "rewardType") as RewardType;
    if (!REWARD_TYPES.includes(rewardType)) throw new UserFacingError("Pick what the reward does.");
    const r = await asUser((tx) =>
      savePointReward(
        tx,
        s,
        {
          id: uuid.test(id) ? id : undefined,
          name: formText(form, "name"),
          description: formText(form, "description"),
          minPoints: formText(form, "minPoints"),
          rewardType,
          badgeId: formText(form, `badgeId`),
          channelId: formText(form, `channelId`),
          lessonId: formText(form, `lessonId`),
          teamMessage: formText(form, "teamMessage"),
          ...(id ? { enabled: on(form, "enabled") } : {}),
        },
        { retroactive: !id && formText(form, "start") === "retroactive" },
      ),
    );
    revalidatePath(page(sub));
    const parts = [id ? "Reward saved." : "Reward added. Members whose points reach it from now on get it automatically."];
    if (r.retroactive !== null) parts.push(`${plural(r.retroactive, "member")} already past the mark got it now.`);
    if (r.locked === "channel") parts.push("The channel is now locked until a member earns it.");
    if (r.locked === "lesson") parts.push("The lesson is now locked until a member earns it.");
    return { message: parts.join(" ") };
  });
}

export async function deleteRewardAction(sub: string, rewardId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deletePointReward(tx, sub, rewardId));
    revalidatePath(page(sub));
    return { message: "Reward deleted." };
  });
}

export async function retroactiveAction(sub: string, rewardId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const n = await asUser((tx) => grantRewardRetroactively(tx, sub, rewardId));
    revalidatePath(page(sub));
    return { message: n ? `Given to ${plural(n, "member")} already past the mark.` : "No member was past the mark yet. From now on it's automatic." };
  });
}

export async function grantRewardAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const rewardId = formText(form, "rewardId");
    const contactId = formText(form, "contactId");
    if (!uuid.test(rewardId) || !uuid.test(contactId)) throw new UserFacingError("Pick a reward and a member.");
    const r = await asUser((tx) => grantRewardManually(tx, s, rewardId, contactId));
    revalidatePath(page(sub));
    return { message: r?.granted ? "Reward given." : "They already have it." };
  });
}

export async function revokeRewardAction(sub: string, rewardId: string, contactId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => revokeMemberReward(tx, sub, rewardId, contactId));
    revalidatePath(page(sub));
    return { message: "Reward taken back." };
  });
}

export async function channelLockAction(sub: string, channelId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const mode = formText(form, "mode") as ChannelLockMode;
    if (!CHANNEL_LOCK_MODES.includes(mode)) throw new UserFacingError("Pick who can read the channel.");
    const tierIds = form.getAll("tierIds").filter((v): v is string => typeof v === "string" && uuid.test(v));
    await asUser((tx) => setChannelReadLock(tx, sub, channelId, { mode, tierIds }));
    revalidatePath(page(sub));
    return { message: mode === "none" ? "Everyone in the community can read it again." : "Channel lock saved." };
  });
}

export async function lessonLockAction(sub: string, lessonId: string, locked: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setLessonRewardLock(tx, sub, lessonId, locked));
    revalidatePath(page(sub));
    return { message: locked ? "Lesson locked until a member earns its reward." : "Lesson open again for everyone in the course." };
  });
}
