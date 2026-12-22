import type { TeamAuthor } from "@asr/core";
import { UserRoundPen } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Select } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

// "Post as" and "Change author" (docs/COMMUNITY.md "Post as and changing authors"): owners and admins only. The
// pickers show only when the page was given the team (postAsChoices); the database checks it again.

/** Who a team post or comment is written as. Nothing is shown to anyone who can only post as themselves. */
export function PostAsSelect({ authors, id, className }: { authors: TeamAuthor[] | null; id?: string; className?: string }) {
  if (!authors || authors.length < 2) return null;
  return (
    <label className={className ?? "flex items-center gap-1.5 text-xs text-muted"}>
      Post as
      <Select id={id} name="postAs" defaultValue={authors.find((a) => a.isMe)?.userId ?? ""} aria-label="Post as" className="h-8 w-auto text-xs">
        {authors.map((a) => (
          <option key={a.userId} value={a.userId}>
            {a.name}
            {a.isMe ? " (you)" : ""}
          </option>
        ))}
      </Select>
    </label>
  );
}

/**
 * "Change author" on a team post, comment / reply or scheduled post: only the author changes. A small disclosure so
 * it sits in a card's menu row.
 */
export function ChangeAuthor({
  authors,
  current,
  action,
  label = "Change author",
}: {
  authors: TeamAuthor[] | null;
  current: string | null;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  label?: string;
}) {
  if (!authors || authors.length < 2) return null;
  return (
    <details className="group relative text-xs" data-change-author>
      <summary className="inline-flex h-6 cursor-pointer list-none items-center gap-1 rounded-md px-2 text-muted hover:bg-brand/5 hover:text-ink">
        <UserRoundPen className="size-3.5" aria-hidden="true" /> {label}
      </summary>
      <div className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-line bg-surface p-3 shadow-lg">
        <ActionForm action={action} className="space-y-2">
          <Select name="toUserId" defaultValue={current ?? ""} aria-label="New author" className="h-8 text-xs">
            {current && !authors.some((a) => a.userId === current) ? <option value="">Someone who has left the team</option> : null}
            {authors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
                {a.isMe ? " (you)" : ""}
              </option>
            ))}
          </Select>
          <p className="text-[11px] leading-snug text-muted">Only the name and photo change. Text, date, likes and comments stay; nobody is notified.</p>
          <SubmitButton size="sm" className="h-7 w-full text-xs">Change author</SubmitButton>
        </ActionForm>
      </div>
    </details>
  );
}
