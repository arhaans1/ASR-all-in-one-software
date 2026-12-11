"use client";

import type { SocialFeedAction, SocialFeedRow } from "@asr/core";
import { Power, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Checkbox, Input, Label, Select, Textarea } from "@/components/ui";
import { ConfirmButton } from "@/components/confirm-button";
import { saveSocialFeedAction, socialFeedAction } from "../actions";

type Account = { id: string; name: string; platform: string };
const DEFAULT_TEMPLATE = "{{title}}\n\n{{link}}";

/** Add a feed, or change one (feed given). */
export function FeedForm({ subAccountId, accounts, canSchedule, requireApproval, timezone, feed }: { subAccountId: string; accounts: Account[]; canSchedule: boolean; requireApproval: boolean; timezone: string; feed?: SocialFeedRow }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const key = feed?.id ?? "new";
  const [url, setUrl] = useState(feed?.url ?? "");
  const [name, setName] = useState(feed?.name ?? "");
  const [action, setAction] = useState<SocialFeedAction>(feed?.action ?? "draft");
  const [when, setWhen] = useState(feed?.postAt ? "daily" : "asap");
  const [postAt, setPostAt] = useState(feed?.postAt ?? "10:00");
  const [picked, setPicked] = useState<string[]>(feed?.accountIds ?? accounts.filter((a) => a.platform === "facebook").map((a) => a.id));
  const [template, setTemplate] = useState(feed?.template ?? DEFAULT_TEMPLATE);
  const [active, setActive] = useState(feed?.active ?? true);
  const igBlocked = action !== "draft";
  const save = () =>
    start(async () => {
      const accountIds = picked.filter((id) => !igBlocked || accounts.find((a) => a.id === id)?.platform !== "instagram");
      const r = await saveSocialFeedAction(subAccountId, feed?.id ?? null, { url, name, action, postAt: action !== "draft" && when === "daily" ? postAt : null, accountIds, template, active });
      if (!r.ok) return void toast.error(r.error);
      toast.success(feed ? "Feed saved." : "Feed added. Items in it now are remembered; new ones become posts.");
      if (!feed) {
        setUrl("");
        setName("");
      }
      router.refresh();
    });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`url-${key}`}>Feed address</Label>
          <Input id={`url-${key}`} type="url" required maxLength={1000} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://yourblog.com/feed" />
        </div>
        <div>
          <Label htmlFor={`name-${key}`} hint="optional: the feed's own title">
            Name
          </Label>
          <Input id={`name-${key}`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Label htmlFor={`action-${key}`}>New items</Label>
          <Select id={`action-${key}`} value={action} onChange={(e) => setAction(e.target.value as SocialFeedAction)}>
            <option value="draft">Save as drafts</option>
            <option value="approval">Send for approval</option>
            {canSchedule ? <option value="schedule">{requireApproval ? "Schedule (waits for approval first)" : "Schedule"}</option> : null}
          </Select>
        </div>
        {action !== "draft" ? (
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Label htmlFor={`when-${key}`}>When</Label>
              <Select id={`when-${key}`} value={when} onChange={(e) => setWhen(e.target.value)}>
                <option value="asap">{action === "approval" ? "As soon as approved" : "As soon as it's found"}</option>
                <option value="daily">One a day at a time</option>
              </Select>
            </div>
            {when === "daily" ? (
              <div>
                <Label htmlFor={`at-${key}`} hint={timezone}>
                  Time
                </Label>
                <Input id={`at-${key}`} type="time" required value={postAt} onChange={(e) => setPostAt(e.target.value)} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-ink">Post to</legend>
        {accounts.length ? (
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {accounts.map((a) => {
              const blocked = igBlocked && a.platform === "instagram";
              return (
                <Checkbox
                  key={a.id}
                  label={`${a.name} (${a.platform === "facebook" ? "Facebook" : "Instagram"})${blocked ? ": drafts only" : ""}`}
                  checked={!blocked && picked.includes(a.id)}
                  disabled={blocked}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))}
                />
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-muted">No accounts connected yet: new items will be saved as drafts without accounts.</p>
        )}
        {igBlocked && accounts.some((a) => a.platform === "instagram") ? <p className="mt-1 text-xs text-muted">Instagram posts need a picture, so feeds only make drafts for Instagram; add a picture and schedule them yourself.</p> : null}
      </fieldset>
      <div>
        <Label htmlFor={`text-${key}`} hint="{{title}}, {{link}} and {{summary}} are filled in from the item">
          Post text
        </Label>
        <Textarea id={`text-${key}`} rows={3} maxLength={2000} value={template} onChange={(e) => setTemplate(e.target.value)} />
      </div>
      {feed ? <Checkbox label="On (read about once an hour)" checked={active} onChange={(e) => setActive(e.target.checked)} /> : null}
      <Button type="submit" disabled={busy || !url.trim()}>
        {busy ? "Reading the feed…" : feed ? "Save feed" : "Add feed"}
      </Button>
    </form>
  );
}

export function FeedButtons({ subAccountId, feedId, active }: { subAccountId: string; feedId: string; active: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (what: "check" | "on" | "off" | "delete", ok: string) =>
    start(async () => {
      const r = await socialFeedAction(subAccountId, feedId, what);
      if (!r.ok) return void toast.error(r.error);
      toast.success(ok);
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      {active ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("check", "It will be read within a minute.")}>
          <RefreshCw /> Check now
        </Button>
      ) : null}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(active ? "off" : "on", active ? "Feed turned off." : "Feed turned on.")}>
        <Power /> {active ? "Turn off" : "Turn on"}
      </Button>
      <ConfirmButton disabled={busy} aria-label="Remove feed" title="Remove this feed?" description="New items won't be read any more. Posts it already made stay in the planner." confirmLabel="Remove" onConfirm={() => run("delete", "Feed removed.")}>
        <Trash2 /> Remove
      </ConfirmButton>
    </div>
  );
}
