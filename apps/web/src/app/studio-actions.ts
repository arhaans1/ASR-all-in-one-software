"use server";

import {
  createReviewLink,
  createStudioItem,
  deleteStudioItem,
  getStudioItem,
  importStudioDocuments,
  guestComment,
  guestDecide,
  reviewComment,
  reviewDecide,
  reviewEditCopy,
  revokeReviewLink,
  sendForReview,
  agencyEmailBrand,
  sendPlatformEmail,
  textToContent,
  updateStudioItem,
  UserFacingError,
  type ReviewAnchor,
} from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { runDataAction, type DataResult } from "@/lib/actions";
import { appUrl } from "@/lib/app-url";
import { asUser, requireModule } from "@/lib/session";

/** Hierarchy phase 6: Project Studio. The database checks every permission (app.send_for_review and friends). */
const path = (sub: string, item?: string) => `/s/${sub}/project-studio${item ? `/${item}` : ""}`;

export async function createStudioItemAction(subAccountId: string, title: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "project_studio");
    const id = await asUser((tx) => createStudioItem(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, title));
    revalidatePath(path(subAccountId));
    return id;
  });
}

/** "Import from Google Drive": the documents' text (read in the browser) becomes drafts. */
export async function importDriveDocsAction(subAccountId: string, docs: { title: string; text: string }[]): Promise<DataResult<string[]>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "project_studio");
    const ids = await asUser((tx) => importStudioDocuments(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, docs));
    revalidatePath(path(subAccountId));
    return ids;
  });
}

export async function saveStudioItemAction(subAccountId: string, itemId: string, title: string, text: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => updateStudioItem(tx, itemId, { title, content: textToContent(text) }));
    revalidatePath(path(subAccountId, itemId));
    return null;
  });
}

/** Deletes a draft; its review links stop working first (deleteStudioItem). */
export async function deleteStudioItemAction(subAccountId: string, itemId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => deleteStudioItem(tx, subAccountId, itemId));
    revalidatePath(path(subAccountId));
    return null;
  });
}

/** Send for review: freezes the copy, makes a guest link (optional password), and emails reviewers both links. */
export async function sendForReviewAction(
  subAccountId: string,
  itemId: string,
  input: { message?: string; emails: string[]; password?: string },
): Promise<DataResult<{ reviewId: string; guestUrl: string; inAppUrl: string; emailed: number }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "project_studio");
    const { reviewId, token, title } = await asUser(async (tx) => {
      const reviewId = await sendForReview(tx, itemId, input.message);
      const title = (await getStudioItem(tx, subAccountId, itemId))?.item.title ?? "";
      return { reviewId, token: await createReviewLink(tx, reviewId, { password: input.password }), title };
    });
    const base = await appUrl();
    const guestUrl = `${base}/review/${token}`;
    const inAppUrl = `${base}${path(subAccountId, itemId)}`;
    let emailed = 0;
    for (const to of input.emails.map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)).slice(0, 10)) {
      const text = `${ctx.agency.name} sent ${title ? `“${title}”` : "something"} for your review in ${ctx.subAccount.name}.${input.message ? `\n\n"${input.message}"` : ""}\n\nReview without signing in: ${guestUrl}${input.password ? "\n(You'll need the password you were given.)" : ""}\n\nOr sign in and open it: ${inAppUrl}\n\nThe review link works for 14 days.`;
      const sent = await sendPlatformEmail({ brand: agencyEmailBrand(ctx.agency.name, ctx.agency.branding), to, subject: title ? `Ready for your review: ${title} (${ctx.subAccount.name})` : `Ready for your review: ${ctx.subAccount.name}`, text }).catch((e) => (console.error("review email failed", e), null));
      if (sent) emailed++;
    }
    revalidatePath(path(subAccountId, itemId));
    return { reviewId, guestUrl, inAppUrl, emailed };
  });
}

export async function newReviewLinkAction(subAccountId: string, itemId: string, reviewId: string, password?: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    const token = await asUser((tx) => createReviewLink(tx, reviewId, { password }));
    revalidatePath(path(subAccountId, itemId));
    return `${await appUrl()}/review/${token}`;
  });
}

export async function revokeReviewLinkAction(subAccountId: string, itemId: string, linkId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => revokeReviewLink(tx, linkId));
    revalidatePath(path(subAccountId, itemId));
    return null;
  });
}

export async function reviewCommentAction(subAccountId: string, itemId: string, reviewId: string, body: string, anchor: ReviewAnchor): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => reviewComment(tx, reviewId, body, anchor));
    revalidatePath(path(subAccountId, itemId));
    return null;
  });
}

export async function reviewEditCopyAction(subAccountId: string, itemId: string, reviewId: string, text: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => reviewEditCopy(tx, reviewId, textToContent(text)));
    revalidatePath(path(subAccountId, itemId));
    return null;
  });
}

export async function reviewDecideAction(subAccountId: string, itemId: string, reviewId: string, decision: "approved" | "changes_requested", note?: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => reviewDecide(tx, reviewId, decision, note));
    revalidatePath(path(subAccountId, itemId));
    return null;
  });
}

// ── Guests (no login) ─────────────────────────────────────────────────────────────────────
const pwCookie = (token: string) => `rv_${token.slice(0, 12)}`;
export async function guestPassword(token: string) {
  return (await cookies()).get(pwCookie(token))?.value ?? null;
}

export async function guestUnlockAction(token: string, password: string): Promise<void> {
  (await cookies()).set(pwCookie(token), password.slice(0, 100), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: `/review/${token}`, maxAge: 14 * 86400 });
}

const guestMessage = (e: string) =>
  ({ not_found: "This review link doesn't exist.", revoked: "This review link was turned off.", expired: "This review link has expired.", password_required: "Enter the password.", wrong_password: "That password isn't right." })[e] ?? "Something went wrong.";

export async function guestCommentAction(token: string, input: { name: string; body: string; anchor: ReviewAnchor }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const res = await withAnon(getDatabase(), async (tx) => guestComment(tx, token, await guestPassword(token), input));
    if (!res.ok) throw new UserFacingError(guestMessage(res.error));
    revalidatePath(`/review/${token}`);
    return null;
  });
}

export async function guestDecideAction(token: string, input: { name: string; decision: "approved" | "changes_requested"; note?: string }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const res = await withAnon(getDatabase(), async (tx) => guestDecide(tx, token, await guestPassword(token), input));
    if (!res.ok) throw new UserFacingError(guestMessage(res.error));
    revalidatePath(`/review/${token}`);
    return null;
  });
}
