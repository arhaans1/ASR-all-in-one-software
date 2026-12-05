"use client";

import type { StudioContent } from "@asr/db";
import { Check, Link2, Save, Send, ShieldOff, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  newReviewLinkAction,
  reviewCommentAction,
  reviewDecideAction,
  reviewEditCopyAction,
  revokeReviewLinkAction,
  saveStudioItemAction,
  sendForReviewAction,
} from "@/app/studio-actions";
import { ReviewDocument, type ReviewNote } from "@/components/studio/review-document";
import { Badge, Button, Card, Input, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Review = { id: string; status: string; content: StudioContent; message: string | null; decidedByGuest: string | null; decisionNote: string | null };
type LinkRow = { id: string; expiresAt: string; revoked: boolean; hasPassword: boolean; older: boolean; lastUsedAt: string | null };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });
const REVIEW_STATUS: Record<string, string> = { in_review: "In review", approved: "Approved", changes_requested: "Changes requested", cancelled: "Replaced by a newer version" };

export function StudioItemView(p: {
  subAccountId: string;
  itemId: string;
  title: string;
  status: string;
  draftText: string;
  review: Review | null;
  reviewText: string;
  notes: ReviewNote[];
  links: LinkRow[];
  can: { edit: boolean; send: boolean; comment: boolean; approve: boolean; editCopy: boolean };
}) {
  const [title, setTitle] = useState(p.title);
  const [text, setText] = useState(p.draftText);
  const [sendOpen, setSendOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [emails, setEmails] = useState("");
  const [password, setPassword] = useState("");
  const [shared, setShared] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copy, setCopy] = useState(p.reviewText);
  const [busy, start] = useTransition();
  const router = useRouter();
  const open = p.review?.status === "in_review";
  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      if (done) toast.success(done);
      router.refresh();
    });

  return (
    <div className="space-y-8">
      {p.can.edit ? (
        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-ink">Draft</p>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => saveStudioItemAction(p.subAccountId, p.itemId, title, text), "Saved.")}>
                <Save /> Save
              </Button>
              {p.can.send ? (
                <Button size="sm" disabled={busy || !text.trim()} onClick={() => setSendOpen(true)}>
                  <Send /> Send for review
                </Button>
              ) : null}
            </div>
          </div>
          <Label htmlFor="st-title">Title</Label>
          <Input id="st-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="mb-3" />
          <Label htmlFor="st-text" hint="a blank line starts a new block; an image link on its own line becomes an image">
            Content
          </Label>
          <Textarea id="st-text" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
        </Card>
      ) : null}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">
            Review{" "}
            {p.review ? <Badge tone={p.review.status === "approved" ? "success" : p.review.status === "in_review" ? "warning" : "danger"}>{REVIEW_STATUS[p.review.status] ?? p.review.status.replace("_", " ")}</Badge> : null}
          </p>
          {open ? (
            <div className="flex flex-wrap gap-2">
              {p.can.editCopy ? (
                <Button size="sm" variant="secondary" onClick={() => setCopyOpen(true)}>
                  Edit copy
                </Button>
              ) : null}
              {p.can.approve ? (
                <>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => reviewDecideAction(p.subAccountId, p.itemId, p.review!.id, "changes_requested"), "Sent back for changes.")}>
                    <Undo2 /> Request changes
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => run(() => reviewDecideAction(p.subAccountId, p.itemId, p.review!.id, "approved"), "Approved.")}>
                    <Check /> Approve
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        {!p.review ? (
          <p className="text-sm text-muted">Not sent for review yet.</p>
        ) : (
          <>
            {p.review.message ? <p className="mb-3 rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink">&ldquo;{p.review.message}&rdquo;</p> : null}
            {p.review.decisionNote ? (
              <p className="mb-3 text-sm text-muted">
                {p.review.decidedByGuest ? `${p.review.decidedByGuest} (guest)` : "Reviewer"}: {p.review.decisionNote}
              </p>
            ) : null}
            <ReviewDocument
              content={p.review.content}
              notes={p.notes}
              canComment={open && p.can.comment}
              onComment={async (body, anchor) => {
                const res = await reviewCommentAction(p.subAccountId, p.itemId, p.review!.id, body, anchor);
                if (!res.ok) toast.error(res.error);
                else router.refresh();
                return !!res.ok;
              }}
            />
          </>
        )}
      </section>

      {p.can.send && p.review ? (
        <Card className="p-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-ink">No-login review links</p>
            {open ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => start(async () => {
                const res = await newReviewLinkAction(p.subAccountId, p.itemId, p.review!.id);
                if (!res.ok) return void toast.error(res.error);
                setShared(res.data);
                router.refresh();
              })}>
                <Link2 /> New link
              </Button>
            ) : null}
          </div>
          {shared ? (
            <p className="mb-2 break-all rounded bg-surface-muted px-2 py-1 text-xs text-ink">
              {shared}{" "}
              <a className="text-brand" href={`https://wa.me/?text=${encodeURIComponent(`Please review: ${shared}`)}`} target="_blank" rel="noreferrer">
                Share on WhatsApp
              </a>
            </p>
          ) : null}
          <ul className="space-y-1 text-sm">
            {p.links.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-2">
                <span className="text-muted">
                  {l.revoked ? "Turned off" : new Date(l.expiresAt) < new Date() ? "Expired" : `Works until ${DATE.format(new Date(l.expiresAt))}`}
                  {l.hasPassword ? " · password" : ""}
                  {l.older ? " · earlier version" : ""}
                  {l.lastUsedAt ? ` · last opened ${DATE.format(new Date(l.lastUsedAt))}` : ""}
                </span>
                {!l.revoked ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => revokeReviewLinkAction(p.subAccountId, p.itemId, l.id), "Link turned off.")}>
                    <ShieldOff /> Turn off
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Dialog open={sendOpen} onOpenChange={setSendOpen} title="Send for review" description="The current draft is frozen for review. Reviewers get an email with a sign-in link and a no-login link (14 days).">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const save = await saveStudioItemAction(p.subAccountId, p.itemId, title, text);
              if (!save.ok) return void toast.error(save.error);
              const res = await sendForReviewAction(p.subAccountId, p.itemId, { message, emails: emails.split(/[\s,;]+/).filter(Boolean), password: password || undefined });
              if (!res.ok) return void toast.error(res.error);
              setShared(res.data.guestUrl);
              setSendOpen(false);
              toast.success(res.data.emailed ? `Sent to ${res.data.emailed} reviewer(s).` : "Ready for review. Share the link below.");
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="sr-msg" hint="optional">
              Message
            </Label>
            <Textarea id="sr-msg" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000} />
          </div>
          <div>
            <Label htmlFor="sr-emails" hint="optional, comma-separated">
              Email reviewers
            </Label>
            <Input id="sr-emails" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="client@business.com" />
          </div>
          <div>
            <Label htmlFor="sr-pw" hint="optional">
              Password for the no-login link
            </Label>
            <Input id="sr-pw" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={100} />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              <Send /> Send
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={copyOpen} onOpenChange={setCopyOpen} title="Edit copy in review" description="Changes the copy under review (logged in the comments).">
        <Textarea aria-label="Copy" rows={12} value={copy} onChange={(e) => setCopy(e.target.value)} />
        <div className="mt-3 flex justify-end">
          <Button disabled={busy} onClick={() => run(() => reviewEditCopyAction(p.subAccountId, p.itemId, p.review!.id, copy), "Copy updated.")}>
            Save copy
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
