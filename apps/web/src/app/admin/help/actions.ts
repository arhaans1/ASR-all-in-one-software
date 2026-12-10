"use server";

import { builtInKbArticles, createKbArticle, deleteKbArticle, syncKbArticles, updateKbArticle, type KbAudience } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";

/** Help articles (docs/SUPPORT.md): support staff only, checked by row-level security on every write. */
function fields(form: FormData) {
  return {
    title: formText(form, "title"),
    slug: formText(form, "slug"),
    summary: formText(form, "summary"),
    audience: formText(form, "audience") as KbAudience,
    area: formText(form, "area"),
    position: Number(formText(form, "position") || 1000),
    bodyMd: String(form.get("body") ?? ""),
    published: form.get("published") === "on",
  };
}

export async function createKbArticleAction(_: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    id = (await asUser((tx) => createKbArticle(tx, fields(form)))).id;
  }, "createKbArticle");
  if (result?.error || !id) return result;
  revalidatePath("/admin/help");
  redirect(`/admin/help/${id}`);
}

export async function updateKbArticleAction(id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => updateKbArticle(tx, id, fields(form)));
    revalidatePath("/admin/help", "layout");
  }, "updateKbArticle");
}

export async function deleteKbArticleAction(id: string, _: ActionState, __: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await asUser((tx) => deleteKbArticle(tx, id));
  }, "deleteKbArticle");
  if (result?.error) return result;
  revalidatePath("/admin/help");
  redirect("/admin/help");
}

export async function syncKbArticlesAction(_: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    const r = await asUser((tx) => syncKbArticles(tx, builtInKbArticles()));
    revalidatePath("/admin/help", "layout");
    const parts = [`${r.added.length} added`, `${r.updated.length} updated`, `${r.unchanged} already up to date`];
    if (r.edited.length) parts.push(`${r.edited.length} edited here kept as they are (${r.edited.join(", ")})`);
    return { message: `Built-in articles: ${parts.join(", ")}.` };
  }, "syncKbArticles");
}
