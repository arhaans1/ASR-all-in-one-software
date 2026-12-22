"use client";

import type { TeamAuthor, TransferCounts } from "@asr/core";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label, Select } from "@/components/ui";
import { transferPostsAction } from "./actions";

// "Transfer posts" (docs/COMMUNITY.md "Post as and changing authors"): owners and admins move everything one team
// member wrote (team posts, comments and replies, scheduled posts) to another, in the whole account or one community.
// Preview shows the exact counts first; only the author changes, nobody is notified and no points move.

type Writer = { userId: string; name: string; count: number };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const summary = (c: Pick<TransferCounts, "posts" | "replies" | "scheduled">) =>
  `${plural(c.posts, "post", "posts")}, ${plural(c.replies, "comment or reply", "comments and replies")} and ${plural(c.scheduled, "scheduled post", "scheduled posts")}`;

export function TransferPosts({
  subAccountId,
  communityId,
  team,
  writers,
  communities,
  defaultTo,
}: {
  subAccountId: string;
  communityId: string;
  team: TeamAuthor[];
  writers: Writer[];
  communities: { id: string; name: string }[];
  defaultTo?: string | null;
}) {
  const toDefault = defaultTo && team.some((t) => t.userId === defaultTo) ? defaultTo : "";
  // "From" lists everyone who wrote something (people who left included), then the rest of the team.
  const fromList = [...writers, ...team.filter((t) => !writers.some((w) => w.userId === t.userId)).map((t) => ({ userId: t.userId, name: t.name, count: 0 }))];
  const [from, setFrom] = useState(() => fromList.find((w) => w.userId !== toDefault && w.count > 0)?.userId ?? "");
  const [to, setTo] = useState(toDefault);
  const [where, setWhere] = useState("");
  const [preview, setPreview] = useState<{ key: string; counts: TransferCounts } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const key = `${from}|${to}|${where}`;
  const shown = preview?.key === key ? preview.counts : null;
  const total = shown ? shown.posts + shown.replies + shown.scheduled : 0;
  const name = (id: string) => team.find((t) => t.userId === id)?.name ?? fromList.find((w) => w.userId === id)?.name ?? "them";

  const run = (dryRun: boolean) =>
    start(async () => {
      setError(null);
      const r = await transferPostsAction(subAccountId, communityId, { fromUserId: from, toUserId: to, communityId: where || null, preview: dryRun });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (dryRun) {
        setPreview({ key, counts: r.data });
        return;
      }
      setPreview(null);
      toast.success(`Moved ${summary(r.data)} to ${name(to)}.`);
    });

  return (
    <div className="space-y-4" data-testid="transfer-posts">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="transferFrom">From</Label>
          <Select id="transferFrom" value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Pick a team member</option>
            {fromList.map((w) => (
              <option key={w.userId} value={w.userId}>
                {w.name}
                {w.count ? ` (${w.count})` : ""}
                {team.some((t) => t.userId === w.userId) ? "" : " · left the team"}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="transferTo">To</Label>
          <Select id="transferTo" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Pick a team member</option>
            {team.map((t) => (
              <option key={t.userId} value={t.userId}>
                {t.name}
                {t.isMe ? " (you)" : ""}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor="transferWhere">Where</Label>
        <Select id="transferWhere" value={where} onChange={(e) => setWhere(e.target.value)}>
          <option value="">The whole account (every community and group)</option>
          {communities.map((c) => (
            <option key={c.id} value={c.id}>
              Only {c.name}
            </option>
          ))}
        </Select>
      </div>
      {shown ? (
        <p className="rounded-lg bg-brand/5 px-3 py-2 text-sm text-ink" data-testid="transfer-preview" aria-live="polite">
          {total ? <>This moves {summary(shown)} from {name(from)} to {name(to)}.</> : <>{name(from)} has nothing to move here.</>}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={pending || !from || !to} onClick={() => run(true)}>
          Preview
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={pending || !shown || !total}
          onClick={() => {
            if (shown && window.confirm(`Move ${summary(shown)} from ${name(from)} to ${name(to)}? Only the author changes.`)) run(false);
          }}
        >
          Transfer posts
        </Button>
        <span className="text-xs text-muted">Only the author changes: text, images, dates, pins, likes, comments and schedules stay. Nobody is notified and no points move.</span>
      </div>
    </div>
  );
}
