"use server";

import { createBlogPost, deleteBlogPost, publishBlogPost, renderBlogMarkdown, unpublishBlogPost, updateBlogPost, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { fromLocalInput } from "@/lib/zone-time";

const list = (subAccountId: string) => `/s/${subAccountId}/pages/blog`;

/** "New post": a draft with the title, then the editor. */
export async function createBlogPostAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const created = await asUser((tx) => createBlogPost(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { title: formText(form, "title") }));
    id = created!.id;
  }, "createBlogPost");
  if (id) redirect(`${list(subAccountId)}/${id}`);
  return result;
}

/**
 * The editor's buttons: "save" keeps the post as it is (a live post's changes go live), "publish" makes it live now or
 * at the chosen time, "unpublish" takes it back to a draft.
 */
export async function saveBlogPostAction(subAccountId: string, postId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const intent = formText(form, "intent") || "save";
    const at = formText(form, "publishAt").trim();
    const when = at ? fromLocalInput(at, ctx.subAccount.timezone) : "";
    if (at && !when) throw new UserFacingError("Give a valid publish time.");
    await asUser(async (tx) => {
      await updateBlogPost(tx, subAccountId, postId, {
        title: formText(form, "title"),
        slug: formText(form, "slug"),
        excerpt: formText(form, "excerpt"),
        body: formText(form, "body"),
        coverImageUrl: formText(form, "coverImageUrl"),
        authorName: formText(form, "authorName"),
        categories: formText(form, "categories"),
        seoTitle: formText(form, "seoTitle"),
        seoDescription: formText(form, "seoDescription"),
      });
      if (intent === "publish") await publishBlogPost(tx, subAccountId, postId, when ? new Date(when) : null);
      if (intent === "unpublish") await unpublishBlogPost(tx, subAccountId, postId);
    });
    revalidatePath(list(subAccountId));
    revalidatePath(`${list(subAccountId)}/${postId}`);
    return {
      message:
        intent === "publish" ? (when && new Date(when) > new Date() ? "Post scheduled." : "Post published.") : intent === "unpublish" ? "Post is a draft again." : "Saved.",
    };
  }, "saveBlogPost");
}

export async function deleteBlogPostAction(subAccountId: string, postId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => deleteBlogPost(tx, subAccountId, postId));
  }, "deleteBlogPost");
  if (result?.ok) redirect(list(subAccountId));
  return result;
}

/** The editor's Preview tab: the Markdown as visitors will see it. */
export async function previewBlogMarkdownAction(subAccountId: string, markdown: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    return renderBlogMarkdown(String(markdown ?? ""));
  }, "previewBlogMarkdown");
}
