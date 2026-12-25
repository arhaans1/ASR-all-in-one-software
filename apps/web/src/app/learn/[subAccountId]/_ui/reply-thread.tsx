"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import type { ActionState } from "@/lib/actions";
import { CommentField } from "./feed/comment-parts";

type Save = (state: ActionState, form: FormData) => Promise<ActionState>;
const Open = createContext<((name: string) => void) | null>(null);

/**
 * A top-level comment and its replies (docs/COMMUNITY.md "Replies to comments"). A Reply link on any of them opens one
 * box under the thread, starting with "@Name " so the person answered gets a notification even under someone else's comment.
 */
export function ReplyThread({ save, children, sub }: { save: Save; children: ReactNode; /** With @mention suggestions (Phase 2). */ sub?: string }) {
  const [to, setTo] = useState<string | null>(null);
  return (
    <Open.Provider value={setTo}>
      {children}
      {to !== null ? (
        <ActionForm action={save} onSuccess={() => setTo(null)} className="mt-2 ml-11 space-y-2">
          {sub ? (
            <CommentField
              key={to}
              sub={sub}
              initial={to ? `@${to} ` : ""}
              required
              autoFocus
              rows={2}
              maxLength={5000}
              aria-label="Write a reply"
              placeholder="Write a reply… (type @ to mention someone)"
              className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base leading-relaxed outline-none focus:border-black/25"
            />
          ) : (
            <textarea
              key={to}
              name="body"
              required
              autoFocus
              rows={2}
              maxLength={5000}
              defaultValue={to ? `@${to} ` : ""}
              aria-label="Write a reply"
              placeholder="Write a reply…"
              className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base outline-none focus:border-black/25"
            />
          )}
          <div className="flex items-center gap-2">
            <SubmitButton className="h-11">Reply</SubmitButton>
            <button type="button" onClick={() => setTo(null)} className="rounded-full px-2.5 py-1.5 text-[13px] text-[var(--muted)] hover:bg-black/[0.04] hover:text-black">Cancel</button>
          </div>
        </ActionForm>
      ) : null}
    </Open.Provider>
  );
}

/** "Reply" under a comment in a ReplyThread; `name` is who it answers (their community name). */
export function ReplyButton({ name }: { name: string }) {
  const open = useContext(Open);
  if (!open) return null;
  return <button type="button" onClick={() => open(name)} className="hover:underline">Reply</button>;
}
