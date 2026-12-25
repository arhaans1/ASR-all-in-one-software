"use client";

import { useState, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import type { ActionState } from "@/lib/actions";
import { LinkedText } from "@/components/linked-text";

type Save = (state: ActionState, form: FormData) => Promise<ActionState>;
const field = "w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base outline-none focus:border-black/25";
const link = "rounded-full px-2.5 py-1.5 text-[13px] text-[var(--muted)] hover:bg-black/[0.04] hover:text-black";

/**
 * A member's own post on its page: the title and text, with an Edit button that swaps them for a form
 * (docs/COMMUNITY.md "Editing your posts and comments"). Others see the post as it is.
 */
export function OwnPost({ title, body, save }: { title: string | null; body: string; save: Save | null }) {
  const [editing, setEditing] = useState(false);
  if (editing && save) {
    return (
      <ActionForm action={save} onSuccess={() => setEditing(false)} successMessage="Saved." className="mt-4 space-y-2">
        <input name="title" defaultValue={title ?? ""} maxLength={200} placeholder="Title (optional)" aria-label="Title" className={`${field} font-semibold`} />
        <textarea name="body" defaultValue={body} rows={Math.min(14, Math.max(4, body.split("\n").length + 1))} maxLength={10_000} aria-label="Post" className={field} />
        <div className="flex items-center gap-2">
          <SubmitButton size="sm">Save</SubmitButton>
          <button type="button" onClick={() => setEditing(false)} className={link}>Cancel</button>
        </div>
      </ActionForm>
    );
  }
  return (
    <>
      {title ? <h1 className="mt-4 text-xl leading-snug font-bold">{title}</h1> : null}
      <LinkedText text={body} className={`${title ? "mt-2" : "mt-4"} text-[15px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-soft)]`} />
      {save ? (
        <button type="button" onClick={() => setEditing(true)} className={`${link} mt-1 -ml-2.5`}>Edit my post</button>
      ) : null}
    </>
  );
}

/** The author's own comment: its text with an Edit link that swaps it for a form. The time and Delete come in as footer. */
export function OwnCommentBlock({ body, save, header, footer }: { body: string; save: Save; header: ReactNode; footer: ReactNode }) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="rounded-2xl rounded-tl-sm bg-black/[0.035] px-3.5 py-2.5">
        {header}
        {editing ? (
          <ActionForm action={save} onSuccess={() => setEditing(false)} successMessage="Saved." className="mt-1 space-y-2">
            <textarea name="body" defaultValue={body} required rows={Math.min(10, Math.max(2, body.split("\n").length + 1))} maxLength={5000} aria-label="Comment" className={field} />
            <div className="flex items-center gap-2">
              <SubmitButton size="sm">Save</SubmitButton>
              <button type="button" onClick={() => setEditing(false)} className={link}>Cancel</button>
            </div>
          </ActionForm>
        ) : (
          <LinkedText text={body} className="mt-0.5 text-[15px] whitespace-pre-wrap break-words" />
        )}
      </div>
      <p data-tap-row className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1 text-[13px] text-[var(--muted)]">
        {footer}
        {editing ? null : <button type="button" onClick={() => setEditing(true)} className="hover:underline">Edit</button>}
      </p>
    </>
  );
}
