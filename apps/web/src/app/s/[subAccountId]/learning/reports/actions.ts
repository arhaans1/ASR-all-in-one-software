"use server";

import { createCommunityTag, deleteCommunityTag, parseBlockedWords, reorderCommunityTags, resolveCommunityReport, setCommunityHidden, setFeedSettings, TAG_COLORS, updateCommunityTag, type TagColor } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

// Reports, tags and posting rules for the community being worked on (docs/COMMUNITY.md "Reports" and "Tags").
// Every write runs as the person (RLS: managers, or staff with "Moderate the community").

const path = (sub: string) => `/s/${sub}/learning/reports`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}
const color = (v: string): TagColor => ((TAG_COLORS as readonly string[]).includes(v) ? (v as TagColor) : "primary");

export async function resolveReportAction(sub: string, reportId: string, status: "resolved" | "dismissed", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => resolveCommunityReport(tx, sub, s.userId, reportId, status));
    revalidatePath(path(sub));
    return { message: status === "resolved" ? "Marked resolved." : "Dismissed." };
  });
}

export async function hideTargetAction(sub: string, target: { type: "post" | "comment"; id: string }, hidden: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => setCommunityHidden(tx, s, target, hidden));
    revalidatePath(path(sub));
    return { message: hidden ? "Hidden from members." : "Members can see it again." };
  });
}

export async function createTagAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => createCommunityTag(tx, s, { name: formText(form, "name"), color: color(formText(form, "color")) }));
    revalidatePath(path(sub));
    return { message: "Tag added." };
  });
}

export async function updateTagAction(sub: string, tagId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateCommunityTag(tx, sub, tagId, { name: formText(form, "name"), color: color(formText(form, "color")) }));
    revalidatePath(path(sub));
    return { message: "Tag saved." };
  });
}

export async function deleteTagAction(sub: string, tagId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCommunityTag(tx, sub, tagId));
    revalidatePath(path(sub));
    return { message: "Tag deleted. Posts keep their text; only the tag comes off." };
  });
}

export async function moveTagAction(sub: string, ids: string[], _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => reorderCommunityTags(tx, sub, s.portalId, ids));
    revalidatePath(path(sub));
  });
}

export async function feedSettingsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => setFeedSettings(tx, s, { memberPolls: form.get("memberPolls") === "on", blockedWords: parseBlockedWords(formText(form, "blockedWords")) }));
    revalidatePath(path(sub));
    return { message: "Saved." };
  });
}
