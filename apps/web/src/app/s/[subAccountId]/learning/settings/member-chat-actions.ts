"use server";

import { resolveMemberChatReport, setMemberChatSettings } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

/**
 * Courses & Community → Settings → Member chat (docs/COMMUNITY.md "Messages"), as the signed-in person (RLS): turn
 * Messages on or off and who can start group chats, for the community being worked on; resolve members' reports.
 */
export async function memberChatSettingsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "community");
    const { portal } = await learningPortals(sub);
    const enabled = form.get("memberChat") === "on";
    const mode = formText(form, "groupMode");
    await asUser((tx) => setMemberChatSettings(tx, sub, { enabled, groupMode: mode === "team" || mode === "off" ? mode : "everyone" }, portal.id));
    revalidatePath(`/s/${sub}/learning/settings`);
    return { message: enabled ? "Members can message each other." : "Member chat is off." };
  }, "memberChat.settings");
}

export async function resolveReportAction(sub: string, reportId: string, status: "resolved" | "dismissed" | "open", _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "community");
    await asUser((tx) => resolveMemberChatReport(tx, reportId, status, formText(form, "note").trim() || null));
    revalidatePath(`/s/${sub}/learning/settings`);
    return { message: status === "resolved" ? "Marked resolved." : status === "dismissed" ? "Dismissed." : "Reopened." };
  }, "memberChat.report");
}
