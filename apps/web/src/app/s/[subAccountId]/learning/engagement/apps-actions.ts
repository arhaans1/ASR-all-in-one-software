"use server";

import {
  APP_PLACEMENTS,
  APP_STATUSES,
  deleteCommunityApp,
  saveCommunityApp,
  setCommunityAppStatus,
  setCommunityAppTiers,
  UserFacingError,
  type AppPlacement,
  type AppStatus,
  type EngagementScope,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

// Engagement → Mini apps (docs/COMMUNITY.md "Mini apps"): as the person (RLS: "Moderate the community" or an account
// admin), in the community being worked on (docs/MULTI-PORTAL.md "In the CRM").

const page = (sub: string) => `/s/${sub}/learning/engagement`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function scope(sub: string): Promise<EngagementScope> {
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}

/** Adds or saves an app (its details, code, events, placements and tiers). A new app opens in the editor. */
export async function appAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const was = formText(form, "id");
  const state = await runAction(async () => {
    const s = await scope(sub);
    const placements = APP_PLACEMENTS.filter((p) => form.get(`placement_${p}`) === "on") as AppPlacement[];
    const tierIds = form.getAll("tierIds").map(String).filter((t) => uuid.test(t));
    id = await asUser(async (tx) => {
      const appId = await saveCommunityApp(tx, s, {
        ...(uuid.test(was) ? { id: was } : {}),
        name: formText(form, "name"),
        slug: formText(form, "slug"),
        description: formText(form, "description") || null,
        icon: formText(form, "icon") || null,
        // Code is kept as written (no trimming).
        html: String(form.get("html") ?? ""),
        css: String(form.get("css") ?? ""),
        js: String(form.get("js") ?? ""),
        allowedEvents: formText(form, "allowedEvents"),
        placements,
      });
      if (form.get("tiersSent") === "1") await setCommunityAppTiers(tx, s, appId, tierIds);
      return appId;
    });
    revalidatePath(page(sub));
    return { message: "App saved." };
  });
  if (state?.error || uuid.test(was)) return state;
  redirect(`${page(sub)}?tab=apps&app=${id}`);
}

export async function appStatusAction(sub: string, appId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const status = formText(form, "status") as AppStatus;
    if (!(APP_STATUSES as readonly string[]).includes(status)) throw new UserFacingError("Pick a status.");
    await asUser((tx) => setCommunityAppStatus(tx, s, appId, status));
    revalidatePath(page(sub));
    return { message: status === "published" ? "Published. Members see it under Apps (and on courses, if placed there)." : status === "archived" ? "Archived. Members no longer see it; their saved data is kept." : "Saved as a draft." };
  });
}

export async function deleteAppAction(sub: string, appId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCommunityApp(tx, sub, appId));
    revalidatePath(page(sub));
  });
  if (state?.error) return state;
  redirect(`${page(sub)}?tab=apps`);
}
