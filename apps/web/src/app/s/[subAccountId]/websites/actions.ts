"use server";

import {
  addPagesToWebsite,
  createFolder,
  createWebsite,
  createWebsitePage,
  deleteFolder,
  deletePage,
  deletePages,
  deleteWebsite,
  websitesBulk,
  duplicatePage,
  copyWebsiteToAccount,
  duplicateWebsite,
  moveToFolder,
  publishPage,
  publishWebsite,
  removePageFromWebsite,
  renameFolder,
  savePageQuickSettings,
  setPageFolder,
  setPageInMenu,
  unpublishPages,
  unpublishWebsite,
  updateWebsite,
  UserFacingError,
  type FolderKind,
  type updateWebsiteInput,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { purgeAccountPages } from "@/lib/public-cache";
import { asUser, requireModule } from "@/lib/session";

/**
 * Websites (docs/FUNNELS.md "Websites"). Anyone who can edit pages (`funnels.edit`, checked by row-level security)
 * changes websites, their menus and their pages; everyone with Pages & websites sees them.
 */
const base = (subAccountId: string) => `/s/${subAccountId}/websites`;

async function scopeFor(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

function refresh(subAccountId: string, websiteId?: string) {
  revalidatePath(base(subAccountId));
  if (websiteId) revalidatePath(`${base(subAccountId)}/${websiteId}`);
}

export async function createWebsiteAction(subAccountId: string, input: { name: string; domainId?: string | null; folderId?: string | null }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const id = await asUser((tx) => createWebsite(tx, scope, input));
    refresh(subAccountId);
    return id;
  });
}

export async function updateWebsiteAction(subAccountId: string, websiteId: string, input: z.input<typeof updateWebsiteInput>): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => updateWebsite(tx, subAccountId, websiteId, input));
    // The domain and home page are live at once (the domain's root opens the home page).
    if (input.domainId !== undefined || input.homePageId !== undefined) purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return null;
  });
}

export async function publishWebsiteAction(subAccountId: string, websiteId: string, pages = true): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const r = await asUser((tx) => publishWebsite(tx, subAccountId, websiteId, { pages }));
    // Every page of the site shows the menu and footer, so all of them change.
    purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return r.published;
  });
}

/** A draft copy of a website with copies of its pages, folders, menu, footer and look (docs/FUNNELS.md "Websites"). */
export async function duplicateWebsiteAction(subAccountId: string, websiteId: string): Promise<DataResult<{ id: string; name: string; pages: number }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const copy = await asUser((tx) => duplicateWebsite(tx, scope, websiteId));
    refresh(subAccountId);
    return copy;
  });
}

/** A draft copy of a website in another client account of the agency (docs/FUNNELS.md "Websites"). */
export async function copyWebsiteToAccountAction(
  subAccountId: string,
  websiteId: string,
  targetSubAccountId: string,
): Promise<DataResult<{ message: string; url: string }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const copy = await asUser((tx) => copyWebsiteToAccount(tx, scope, websiteId, targetSubAccountId));
    revalidatePath(base(targetSubAccountId));
    const todo = copy.gaps.map((g) => WEBSITE_COPY_GAPS[g]);
    const what = `${copy.pages} draft page${copy.pages === 1 ? "" : "s"}${copy.forms ? `, ${copy.forms} form${copy.forms === 1 ? "" : "s"}` : ""}`;
    return { message: `Copied as "${copy.name}" (${what}).${todo.length ? ` To do there: ${todo.join("; ")}.` : ""}`, url: `${base(targetSubAccountId)}/${copy.id}` };
  });
}

const WEBSITE_COPY_GAPS: Record<string, string> = {
  calendar: "pick the booking calendars again",
  product: "pick the products again",
  outsideLinks: "menu links to pages outside the website were left out",
  customCode: "page code was left out (custom code isn't allowed there)",
};

export async function unpublishWebsiteAction(subAccountId: string, websiteId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => unpublishWebsite(tx, subAccountId, websiteId));
    purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return null;
  });
}

export async function deleteWebsiteAction(subAccountId: string, websiteId: string, alsoPages = false): Promise<DataResult<{ pagesDeleted: number; kept: string[] }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const r = await asUser((tx) => deleteWebsite(tx, subAccountId, websiteId, { pages: alsoPages }));
    purgeAccountPages(subAccountId);
    refresh(subAccountId);
    revalidatePath(`/s/${subAccountId}/pages`);
    return r;
  });
}

// Folders (website folders on the list; page folders inside a website).

export async function createSiteFolderAction(subAccountId: string, kind: FolderKind, name: string, websiteId?: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const id = await asUser((tx) => createFolder(tx, scope, { kind, name, websiteId: websiteId ?? null }));
    refresh(subAccountId, websiteId);
    return id;
  });
}

export async function renameSiteFolderAction(subAccountId: string, kind: FolderKind, folderId: string, name: string, websiteId?: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => renameFolder(tx, subAccountId, folderId, name));
    refresh(subAccountId, websiteId);
    return null;
  });
}

export async function deleteSiteFolderAction(subAccountId: string, kind: FolderKind, folderId: string, websiteId?: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => deleteFolder(tx, subAccountId, folderId));
    refresh(subAccountId, websiteId);
    return null;
  });
}

/** The Websites list's bulk Publish / Delete on ticked websites. */
export async function websitesBulkAction(
  subAccountId: string,
  ids: string[],
  op: { kind: "publish" } | { kind: "delete"; pages?: boolean },
): Promise<DataResult<{ websites: number; pages: number; kept: string[] }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const r = await asUser((tx) => websitesBulk(tx, subAccountId, ids, op));
    purgeAccountPages(subAccountId);
    refresh(subAccountId);
    if (op.kind === "delete") revalidatePath(`/s/${subAccountId}/pages`);
    return r;
  });
}

export async function moveWebsitesToFolderAction(subAccountId: string, ids: string[], folderId: string | null): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const n = await asUser((tx) => moveToFolder(tx, subAccountId, "website", ids, folderId));
    refresh(subAccountId);
    return n;
  });
}

// Pages of a website.

export async function addWebsitePageAction(
  subAccountId: string,
  websiteId: string,
  input: { title: string; slug?: string; folderId?: string | null; inMenu?: boolean; menuParentId?: string | null },
): Promise<DataResult<{ id: string; slug: string }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const page = await asUser((tx) => createWebsitePage(tx, scope, websiteId, input));
    refresh(subAccountId, websiteId);
    return page;
  });
}

export async function addExistingPagesAction(subAccountId: string, websiteId: string, pageIds: string[], opts: { folderId?: string | null; inMenu?: boolean }): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const ids = await asUser((tx) => addPagesToWebsite(tx, subAccountId, websiteId, pageIds, opts));
    purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    revalidatePath(`/s/${subAccountId}/pages`);
    return ids.length;
  });
}

/** All pages → Publish for the ticked pages (each page's draft goes live). */
export async function publishPagesAction(subAccountId: string, pageIds: string[]): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const ids = [...new Set(pageIds)].slice(0, 200);
    await asUser(async (tx) => {
      for (const id of ids) await publishPage(tx, subAccountId, id);
    });
    purgeAccountPages(subAccountId);
    revalidatePath(`/s/${subAccountId}/pages`);
    refresh(subAccountId);
    return ids.length;
  });
}

/** Ticked pages (or one page's menu) on All pages or a website's Pages tab, taken offline; steps of a live funnel are skipped. */
export async function unpublishPagesAction(subAccountId: string, pageIds: string[], websiteId?: string): Promise<DataResult<{ unpublished: number; skipped: string[] }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const r = await asUser((tx) => unpublishPages(tx, subAccountId, pageIds));
    if (r.unpublished) purgeAccountPages(subAccountId);
    revalidatePath(`/s/${subAccountId}/pages`);
    refresh(subAccountId, websiteId);
    return r;
  });
}

export async function setPageInMenuAction(subAccountId: string, websiteId: string, pageId: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => setPageInMenu(tx, subAccountId, websiteId, pageId, on));
    refresh(subAccountId, websiteId);
    return null;
  });
}

export async function setPageFolderAction(subAccountId: string, websiteId: string, pageId: string, folderId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => setPageFolder(tx, subAccountId, pageId, folderId));
    refresh(subAccountId, websiteId);
    return null;
  });
}

export async function removeWebsitePageAction(subAccountId: string, websiteId: string, pageId: string, alsoDelete: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser(async (tx) => {
      await removePageFromWebsite(tx, subAccountId, websiteId, pageId);
      if (alsoDelete) await deletePage(tx, subAccountId, pageId);
    });
    purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return null;
  });
}

/** Ticked pages on a website's Pages tab: publish them, move them to a folder, or take them out of the website (kept). */
export async function websitePagesBulkAction(
  subAccountId: string,
  websiteId: string,
  pageIds: string[],
  op: { kind: "publish" } | { kind: "move"; folderId: string | null } | { kind: "remove" },
): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const ids = [...new Set(pageIds)].slice(0, 200);
    if (!ids.length) throw new UserFacingError("Tick the pages first.");
    await asUser(async (tx) => {
      if (op.kind === "move") return void (await moveToFolder(tx, subAccountId, "page", ids, op.folderId));
      for (const id of ids) {
        if (op.kind === "publish") await publishPage(tx, subAccountId, id);
        else await removePageFromWebsite(tx, subAccountId, websiteId, id);
      }
    });
    if (op.kind !== "move") purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return ids.length;
  });
}

/** Ticked pages on All pages or a website's Pages tab, deleted for good (funnel steps are skipped). */
export async function deletePagesAction(subAccountId: string, pageIds: string[], websiteId?: string): Promise<DataResult<{ deleted: number; skipped: string[] }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const r = await asUser((tx) => deletePages(tx, subAccountId, pageIds));
    purgeAccountPages(subAccountId);
    revalidatePath(`/s/${subAccountId}/pages`);
    refresh(subAccountId, websiteId);
    return r;
  });
}

export async function duplicateWebsitePageAction(subAccountId: string, websiteId: string, pageId: string, folderId: string | null): Promise<DataResult<{ id: string; slug: string }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const copy = await asUser(async (tx) => {
      const c = await duplicatePage(tx, scope, pageId);
      await addPagesToWebsite(tx, subAccountId, websiteId, [c.id], { folderId, inMenu: false });
      return c;
    });
    refresh(subAccountId, websiteId);
    return copy;
  });
}

export async function publishWebsitePageAction(subAccountId: string, websiteId: string, pageId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => publishPage(tx, subAccountId, pageId));
    purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return null;
  });
}

/** The pencil (address only) and the gear (quick settings) on a website's page rows. */
export async function savePageSettingsAction(
  subAccountId: string,
  websiteId: string,
  pageId: string,
  input: { title?: string; slug?: string; seoTitle?: string; seoDescription?: string; seoImage?: string | null; noindex?: boolean; headCode?: string; bodyCode?: string },
): Promise<DataResult<{ changed: string[]; previousSlug: string | null }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    if (input.title !== undefined && !input.title.trim()) throw new UserFacingError("Give the page a name.");
    const r = await asUser((tx) => savePageQuickSettings(tx, subAccountId, pageId, input));
    if (r.changed.includes("address") || r.changed.includes("name")) purgeAccountPages(subAccountId);
    refresh(subAccountId, websiteId);
    return r;
  });
}
