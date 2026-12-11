"use client";

import { Check, MessageSquare, MoreHorizontal, RotateCcw, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  addDocCommentAction,
  deleteDocCommentAction,
  editDocCommentAction,
  resolveDocCommentAction,
  setDocCommentingAction,
  type CommentResult,
  type DocCommentsState,
  type DocCommentView,
} from "@/app/s/[subAccountId]/docs/actions";
import { Avatar, Button, cn } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { MentionTextarea, type MentionPerson } from "./mention-textarea";

export type CommentDraft = { quote: string };

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function when(iso: string): string {
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (s > -45) return "just now";
  const m = Math.round(s / 60);
  if (m > -60) return RELATIVE.format(m, "minute");
  const h = Math.round(m / 60);
  if (h > -24) return RELATIVE.format(h, "hour");
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** A comment's text with its @mentions in bold. */
function Body({ text, mentions }: { text: string; mentions: { name: string }[] }) {
  const names = mentions.map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return <p className="text-sm whitespace-pre-wrap text-ink">{text}</p>;
  const re = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`, "gi");
  const parts: ReactNode[] = text.split(re).map((p, i) => (i % 2 ? <strong key={i} className="font-semibold text-brand">{p}</strong> : p));
  return <p className="text-sm whitespace-pre-wrap text-ink">{parts}</p>;
}

type Props = {
  subAccountId: string;
  docId: string;
  state: DocCommentsState;
  onState: (s: DocCommentsState) => void;
  me: string;
  /** docs.delete: may delete anyone's comment. */
  canModerate: boolean;
  /** docs.edit: may turn comments on or off. */
  canToggle: boolean;
  people: MentionPerson[];
  active: string | null;
  onActivate: (id: string | null) => void;
  draft: CommentDraft | null;
  onDraftSubmit: (body: string) => Promise<boolean>;
  onDraftCancel: () => void;
  onClose: () => void;
  className?: string;
};

/**
 * The comments panel beside a doc, Google Docs style: threads on text (the text is highlighted in the doc) and on the
 * whole doc, replies, @mentions, resolve / reopen, edit and delete. Open and resolved threads are listed apart.
 */
export function DocComments(p: Props) {
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [docBody, setDocBody] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [busy, setBusy] = useState(false);
  const threads = p.state.threads.filter((t) => (tab === "open" ? !t.resolvedAt : !!t.resolvedAt));
  const openCount = p.state.threads.filter((t) => !t.resolvedAt).length;
  const resolvedCount = p.state.threads.length - openCount;

  async function run(step: () => Promise<CommentResult<DocCommentsState>>): Promise<boolean> {
    setBusy(true);
    const res = await step().catch(() => ({ ok: false as const, error: "Couldn't reach the server. Try again." }));
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    p.onState({ threads: res.threads, revision: res.revision, allowComments: res.allowComments });
    return true;
  }

  async function submitDraft() {
    if (!draftBody.trim() || busy) return;
    setBusy(true);
    const ok = await p.onDraftSubmit(draftBody).finally(() => setBusy(false));
    if (ok) {
      setDraftBody("");
      setTab("open");
    }
  }
  async function submitDocComment() {
    if (!docBody.trim() || busy) return;
    if (await run(() => addDocCommentAction(p.subAccountId, p.docId, { body: docBody }))) setDocBody("");
  }

  return (
    <aside data-doc-no-print aria-label="Comments" className={cn("flex flex-col gap-3", p.className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <MessageSquare className="size-4" /> Comments
        </h2>
        <div className="flex items-center gap-1">
          {p.canToggle ? (
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={p.state.allowComments}
                onChange={(e) => {
                  const allow = e.target.checked;
                  const before = p.state;
                  p.onState({ ...before, allowComments: allow });
                  void run(() => setDocCommentingAction(p.subAccountId, p.docId, allow)).then((ok) => ok || p.onState(before));
                }}
                className="size-3.5 rounded border-line"
              />
              Allow comments
            </label>
          ) : null}
          <button type="button" aria-label="Close comments" onClick={p.onClose} className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div role="tablist" aria-label="Comment threads" className="flex gap-1 rounded-lg bg-surface-muted p-0.5 text-xs">
        {(["open", "resolved"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn("flex-1 rounded-md px-2 py-1 font-medium text-muted", tab === k && "bg-surface text-ink shadow-sm")}
          >
            {k === "open" ? `Open (${openCount})` : `Resolved (${resolvedCount})`}
          </button>
        ))}
      </div>

      {!p.state.allowComments ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-xs text-muted">Comments are turned off for this doc.</p> : null}

      {p.draft && p.state.allowComments ? (
        <div className="rounded-xl border border-brand/40 bg-surface p-3 shadow-sm">
          <blockquote className="mb-2 line-clamp-3 border-l-2 border-amber-400 pl-2 text-xs text-muted">{p.draft.quote}</blockquote>
          <MentionTextarea value={draftBody} onChange={setDraftBody} people={p.people} onSubmit={submitDraft} onCancel={p.onDraftCancel} autoFocus label="New comment" />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" type="button" onClick={p.onDraftCancel}>
              Cancel
            </Button>
            <Button size="sm" type="button" disabled={busy || !draftBody.trim()} onClick={submitDraft}>
              Comment
            </Button>
          </div>
        </div>
      ) : null}

      {threads.length ? (
        <ul className="flex flex-col gap-2">
          {threads.map((t) => (
            <Thread key={t.id} t={t} p={p} busy={busy} run={run} />
          ))}
        </ul>
      ) : (
        <p className="px-1 py-4 text-center text-xs text-muted">
          {tab === "open" ? (p.state.allowComments ? "No open comments. Select text in the doc and choose Comment, or comment on the whole doc below." : "No open comments.") : "No resolved comments."}
        </p>
      )}

      {tab === "open" && p.state.allowComments ? (
        <div className="border-t border-line pt-3">
          <MentionTextarea value={docBody} onChange={setDocBody} people={p.people} onSubmit={submitDocComment} placeholder="Comment on the whole doc…" label="Comment on the whole doc" />
          {docBody.trim() ? (
            <div className="mt-2 flex justify-end">
              <Button size="sm" type="button" disabled={busy} onClick={submitDocComment}>
                Comment
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}

function Thread({ t, p, busy, run }: { t: DocCommentView; p: Props; busy: boolean; run: (step: () => Promise<CommentResult<DocCommentsState>>) => Promise<boolean> }) {
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const active = p.active === t.id;
  const sub = p.subAccountId;

  return (
    <li
      id={`comment-${t.id}`}
      data-testid="comment-thread"
      onClick={() => p.onActivate(t.id)}
      className={cn("rounded-xl border bg-surface p-3 transition-shadow", active ? "border-amber-400 shadow-md" : "border-line hover:shadow-sm")}
    >
      {t.quote ? (
        <blockquote className={cn("mb-2 line-clamp-2 border-l-2 pl-2 text-xs", t.anchored ? "border-amber-400 text-muted" : "border-line text-subtle italic")}>
          {t.quote}
          {!t.anchored ? <span className="ml-1 not-italic">(this text was removed)</span> : null}
        </blockquote>
      ) : (
        <p className="mb-2 text-[11px] font-medium tracking-wide text-subtle uppercase">On the whole doc</p>
      )}
      <Comment c={t} p={p} run={run} root={t}>
        {!t.resolvedAt ? (
          <button
            type="button"
            title="Resolve"
            aria-label="Resolve"
            disabled={busy}
            onClick={(e) => (e.stopPropagation(), void run(() => resolveDocCommentAction(sub, p.docId, t.id, true)))}
            className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-success"
          >
            <Check className="size-4" />
          </button>
        ) : (
          <button
            type="button"
            title="Reopen"
            aria-label="Reopen"
            disabled={busy}
            onClick={(e) => (e.stopPropagation(), void run(() => resolveDocCommentAction(sub, p.docId, t.id, false)))}
            className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink"
          >
            <RotateCcw className="size-4" />
          </button>
        )}
      </Comment>
      {t.replies.map((r) => (
        <div key={r.id} id={`comment-${r.id}`} className="mt-3 border-t border-line pt-3">
          <Comment c={r} p={p} run={run} root={t} />
        </div>
      ))}
      {t.resolvedAt ? <p className="mt-2 text-xs text-muted">Resolved by {t.resolvedByName ?? "someone"} {when(t.resolvedAt)}</p> : null}
      {p.state.allowComments && (active || replying) ? (
        <div className="mt-3" onClick={(e) => e.stopPropagation()}>
          <MentionTextarea
            value={reply}
            onChange={(v) => (setReply(v), setReplying(true))}
            people={p.people}
            label="Reply"
            placeholder={t.resolvedAt ? "Reply (reopens the thread)…" : "Reply…"}
            onSubmit={() => void sendReply()}
            onCancel={() => (setReply(""), setReplying(false))}
          />
          {reply.trim() ? (
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="ghost" type="button" onClick={() => (setReply(""), setReplying(false))}>
                Cancel
              </Button>
              <Button size="sm" type="button" disabled={busy} onClick={() => void sendReply()}>
                Reply
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );

  async function sendReply() {
    if (!reply.trim()) return;
    if (await run(() => addDocCommentAction(sub, p.docId, { body: reply, parentId: t.id }))) {
      setReply("");
      setReplying(false);
    }
  }
}

function Comment({
  c,
  p,
  run,
  root,
  children,
}: {
  c: DocCommentView | DocCommentView["replies"][number];
  p: Props;
  run: (step: () => Promise<CommentResult<DocCommentsState>>) => Promise<boolean>;
  root: DocCommentView;
  children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mine = c.createdBy === p.me;
  const isRoot = c.id === root.id;

  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar name={c.createdByName} size="sm" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{c.createdByName}</p>
            <p className="text-xs text-muted">
              {when(c.createdAt)}
              {c.editedAt ? " · edited" : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
          {children}
          {mine || p.canModerate ? (
            <DropdownMenu
              align="end"
              trigger={
                <button type="button" aria-label="Comment actions" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink">
                  <MoreHorizontal className="size-4" />
                </button>
              }
            >
              {mine ? <DropdownItem onSelect={() => (setText(c.body), setEditing(true))}>Edit</DropdownItem> : null}
              <DropdownItem
                danger
                onSelect={() => setConfirmDelete(true)}
              >
                Delete
              </DropdownItem>
            </DropdownMenu>
          ) : null}
          <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title={isRoot ? "Delete this comment and its replies?" : "Delete this reply?"}>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setConfirmDelete(false);
                  void run(() => deleteDocCommentAction(p.subAccountId, p.docId, c.id));
                }}
              >
                Delete
              </Button>
            </div>
          </Dialog>
        </div>
      </div>
      <div className="mt-2">
        {editing ? (
          <div onClick={(e) => e.stopPropagation()}>
            <MentionTextarea
              value={text}
              onChange={setText}
              people={p.people}
              autoFocus
              label="Edit comment"
              onSubmit={() => void save()}
              onCancel={() => setEditing(false)}
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button size="sm" type="button" disabled={!text.trim()} onClick={() => void save()}>
                Save
              </Button>
            </div>
          </div>
        ) : (
          <Body text={c.body} mentions={c.mentions} />
        )}
      </div>
    </div>
  );

  async function save() {
    if (await run(() => editDocCommentAction(p.subAccountId, p.docId, c.id, text))) setEditing(false);
  }
}
