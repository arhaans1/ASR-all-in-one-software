"use client";

import type { GuestReview as Review } from "@asr/core";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { guestCommentAction, guestDecideAction, guestUnlockAction } from "@/app/studio-actions";
import { ReviewDocument } from "@/components/studio/review-document";
import { Button, Input, Textarea } from "@/components/ui";

export function GuestUnlock({ token, wrong }: { token: string; wrong: boolean }) {
  const [password, setPassword] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <form
      className="mx-auto max-w-sm space-y-3 rounded-2xl bg-white p-8 shadow-sm ring-1 ring-black/5"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          await guestUnlockAction(token, password);
          router.refresh();
        });
      }}
    >
      <h1 className="text-lg font-semibold">This review is password-protected</h1>
      {wrong ? <p className="text-sm text-red-600">That password isn&apos;t right.</p> : null}
      <Input type="password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus required />
      <Button type="submit" disabled={busy} className="w-full">
        Open
      </Button>
    </form>
  );
}

export function GuestReview({ token, review }: { token: string; review: Review }) {
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const open = review.status === "in_review";
  const decide = (decision: "approved" | "changes_requested") =>
    start(async () => {
      if (!name.trim()) return void toast.error("Add your name first.");
      const res = await guestDecideAction(token, { name, decision, note });
      if (!res.ok) return void toast.error(res.error);
      toast.success(decision === "approved" ? "Approved. Thank you!" : "Sent back with your notes.");
      router.refresh();
    });
  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm text-neutral-500">{review.account} · for your review</p>
        <h1 className="text-2xl font-bold">{review.title}</h1>
        {review.message ? <p className="mt-2 rounded-lg bg-white px-3 py-2 text-sm ring-1 ring-black/5">&ldquo;{review.message}&rdquo;</p> : null}
        {!open ? <p className="mt-2 text-sm font-medium">{review.status === "approved" ? "This was approved." : review.status === "changes_requested" ? "Changes were requested." : "This review was replaced by a newer one."}</p> : null}
      </header>
      {open ? (
        <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-4 ring-1 ring-black/5">
          <div className="min-w-48 flex-1">
            <label className="text-xs text-neutral-500" htmlFor="g-name">
              Your name
            </label>
            <Input id="g-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </div>
          <div className="min-w-64 flex-[2]">
            <label className="text-xs text-neutral-500" htmlFor="g-note">
              Note (optional)
            </label>
            <Textarea id="g-note" rows={1} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          </div>
          <Button variant="secondary" disabled={busy} onClick={() => decide("changes_requested")}>
            Request changes
          </Button>
          <Button disabled={busy} onClick={() => decide("approved")}>
            Approve
          </Button>
        </div>
      ) : null}
      <ReviewDocument
        content={review.content}
        notes={review.comments.map((c) => ({ ...c, anchor: c.anchor as never }))}
        canComment={open}
        onComment={async (body, anchor) => {
          if (!name.trim()) {
            toast.error("Add your name first.");
            return false;
          }
          const res = await guestCommentAction(token, { name, body, anchor });
          if (!res.ok) toast.error(res.error);
          else router.refresh();
          return !!res.ok;
        }}
      />
    </div>
  );
}
