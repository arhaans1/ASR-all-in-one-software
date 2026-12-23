"use server";

import {
  contactIdByEmail,
  discardCommunityDraft,
  draftChannels,
  draftDeleteUpgradePage,
  draftGroupVisibility,
  draftMenuStyles,
  draftMenuTabs,
  draftSidebarLinks,
  draftSidebarPromo,
  draftTheme,
  draftThemePreset,
  draftTiers,
  draftUpgradePage,
  publishCommunityDraft,
  setMemberTier,
  setProductTier,
  UserFacingError,
  type PortalScope,
} from "@asr/core";
import { checkThemeContrast, parsePortalTheme, type MenusPatch } from "@asr/core/portal-theme";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

/**
 * The Design tab (docs/COMMUNITY.md "Design and drafts"): every structural change here is saved as a draft that members
 * don't see until it's published. Account admins only (and the database's own rules again).
 */
async function scope(sub: string): Promise<Required<PortalScope>> {
  const ctx = await requireLearning(sub);
  if (!ctx.manager) notFound();
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: ctx.portal.id };
}

function json(form: FormData, key = "json"): unknown {
  const raw = form.get(key);
  if (typeof raw !== "string" || !raw) throw new UserFacingError("Nothing to save.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new UserFacingError("Couldn't read the form. Reload the page and try again.");
  }
}

const drafted = (sub: string, what: string) => {
  revalidatePath(`/s/${sub}/learning/design`);
  return { message: `${what} saved as a draft. Members see it once you publish.` };
};

export async function saveThemeDraftAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const input = json(form);
    const parsed = parsePortalTheme(input);
    if (parsed.theme && form.get("confirm") !== "on") {
      const hard = checkThemeContrast(parsed.theme.colors).filter((r) => !r.ok);
      if (hard.length) {
        return {
          ok: false,
          code: "contrast",
          error: `Some colours are hard to read: ${hard.map((r) => `${r.what} (${r.ratio.toFixed(1)}:1, needs ${r.min}:1)`).join("; ")}. Tick "Save anyway" to keep them.`,
        };
      }
    }
    await asUser((tx) => draftTheme(tx, s, input));
    return drafted(sub, "The theme");
  });
}

/** The left and top menus' styling: only the fields sent change; null puts one (or a whole menu) back to its default. */
export async function saveMenuStyleAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const patch = json(form) as MenusPatch;
    if (!patch || typeof patch !== "object" || !Object.keys(patch).length) throw new UserFacingError("Nothing to save.");
    const { changes, adjusted } = await asUser((tx) => draftMenuStyles(tx, s, patch));
    const saved = drafted(sub, "The menu styling");
    // A reset with nothing live leaves nothing to publish.
    if (!changes.some((c) => c.key === "theme")) return { message: "The menus are back to the defaults." };
    return adjusted.length ? { message: `${saved.message} Kept in range: ${adjusted.join("; ")}.` } : saved;
  });
}

export async function applyPresetAction(sub: string, preset: string, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftThemePreset(tx, s, preset));
    return drafted(sub, "The preset");
  });
}

export async function saveMenuTabsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftMenuTabs(tx, s, json(form)));
    return drafted(sub, "The menu tabs");
  });
}

export async function saveSidebarLinksAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftSidebarLinks(tx, s, json(form)));
    return drafted(sub, "The sidebar links");
  });
}

export async function savePromoAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftSidebarPromo(tx, s, json(form)));
    return drafted(sub, "The promo card");
  });
}

export async function saveTiersAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftTiers(tx, s, json(form)));
    return drafted(sub, "The tiers");
  });
}

export async function saveChannelsAction(sub: string, communityId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftChannels(tx, s, communityId, json(form)));
    return drafted(sub, "The channels");
  });
}

export async function saveGroupVisibilityAction(sub: string, communityId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const v = form.get("locked_visibility") === "hide" ? "hide" : "show";
    await asUser((tx) => draftGroupVisibility(tx, s, communityId, v));
    return drafted(sub, "The group's visibility");
  });
}

export async function saveUpgradePageAction(sub: string, communityId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const html = String(form.get("html") ?? "").trim();
    const css = String(form.get("css") ?? "").trim();
    await asUser((tx) => draftUpgradePage(tx, s, communityId, { content: json(form), html: html || null, css: css || null }));
    return drafted(sub, "The Upgrade page");
  });
}

export async function deleteUpgradePageAction(sub: string, communityId: string | null, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => draftDeleteUpgradePage(tx, s, communityId));
    return drafted(sub, "Deleting the Upgrade page");
  });
}

/** Publish: all drafts, or the one key given, together (nothing goes live if any fails). */
export async function publishDraftAction(sub: string, key: string | null, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const out = await asUser((tx) => publishCommunityDraft(tx, s, key ? [key] : undefined));
    revalidatePath(`/s/${sub}/learning/design`);
    revalidatePath(`/learn/${sub}`, "layout");
    return { message: out.published.length ? "Published. Members see the changes now." : "Nothing to publish." };
  });
}

export async function discardDraftAction(sub: string, key: string | null, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const out = await asUser((tx) => discardCommunityDraft(tx, s, key ? [key] : undefined));
    revalidatePath(`/s/${sub}/learning/design`);
    return { message: out.discarded.length ? "Discarded. The portal stays as it is." : "Nothing to discard." };
  });
}

/** Which tier a product gives buyers: live at once (it changes no member until someone buys). */
export async function setProductTierAction(sub: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const tier = String(form.get("tier_id") ?? "");
    await asUser((tx) => setProductTier(tx, s, productId, tier || null));
    revalidatePath(`/s/${sub}/learning/design`);
    return { message: "Saved. Buyers of this product get that tier." };
  });
}

/** Change a member's tier (found by email): applies at once and says what they gained and lost. */
export async function changeMemberTierAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const tier = String(form.get("tier_id") ?? "");
    if (!email) throw new UserFacingError("Enter the member's email.");
    const out = await asUser(async (tx) => {
      const id = await contactIdByEmail(tx, sub, email);
      if (!id) throw new UserFacingError("There's no contact with that email in this account.");
      return setMemberTier(tx, s, id, tier || null);
    });
    revalidatePath(`/s/${sub}/learning/design`);
    const names = (x: { groups: { name: string }[]; courses: { name: string }[] }) => [...x.groups, ...x.courses].map((i) => i.name);
    const gained = names(out.gained);
    const lost = names(out.lost);
    const parts = [gained.length ? `Gained: ${gained.join(", ")}.` : "", lost.length ? `Lost: ${lost.join(", ")}.` : ""].filter(Boolean);
    const after = out.after as { name?: string } | null | undefined;
    return { message: `${after?.name ? `Now on ${after.name}.` : "No tier now."} ${parts.join(" ")}`.trim() };
  });
}
