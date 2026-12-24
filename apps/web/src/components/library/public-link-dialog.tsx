"use client";

import type { LibraryFile } from "@asr/core/library-client";
import { Globe, Link2, Loader2, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { publicLinkAction, setPublicLinkAction } from "@/app/library-actions";
import { Button, Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";

/** A private document's public link (docs/ONBOARDING-REVAMP.md §4 "Public links"): on or off, and Copy link. */
export function PublicLinkDialog({ subAccountId, item, open, onOpenChange, onChanged }: { subAccountId: string; item: LibraryFile; open: boolean; onOpenChange: (open: boolean) => void; onChanged: () => void }) {
  const [link, setLink] = useState<{ enabled: boolean; url: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void publicLinkAction(subAccountId, item.id)
      .catch(() => ({ ok: false as const, error: "Couldn't read this file's link. Try again." }))
      .then((res) => {
        if (!live) return;
        setError(res.ok ? null : res.error);
        if (res.ok) setLink(res.data);
      });
    return () => {
      live = false;
    };
  }, [open, subAccountId, item.id]);
  const change = async (on: boolean) => {
    setBusy(true);
    const res = await setPublicLinkAction(subAccountId, item.id, on).catch(() => ({ ok: false as const, error: "Couldn't change the link. Try again." }));
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError(null);
    setLink(res.data);
    toast.success(on ? "Public link on" : "Public link off. The link no longer opens the file.");
    onChanged();
  };
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link: the browser blocked the clipboard.");
    }
  };
  const on = !!link?.enabled;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Public link" description={item.name}>
      <div className="space-y-4">
        <label className="flex items-center justify-between gap-4 rounded-lg border border-line p-3">
          <span className="flex min-w-0 items-start gap-2.5">
            {on ? <Globe className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden /> : <Lock className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">Public link</span>
              <span className="block text-xs text-muted">{on ? "Anyone with the link can open this file, without signing in." : "Off: only people with access to this Library can open this file."}</span>
            </span>
          </span>
          <span className="relative inline-flex shrink-0">
            <input type="checkbox" role="switch" aria-label="Public link" checked={on} disabled={busy || !link} onChange={(e) => void change(e.target.checked)} className="peer absolute inset-0 z-10 cursor-pointer opacity-0 disabled:cursor-not-allowed" />
            <span aria-hidden className={cn("h-[18px] w-8 rounded-full transition-colors peer-focus-visible:ring-3 peer-focus-visible:ring-brand/25 peer-disabled:opacity-50", on ? "bg-brand" : "bg-line-strong")} />
            <span aria-hidden className={cn("pointer-events-none absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform", on && "translate-x-3.5")} />
          </span>
        </label>
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        {!link && !error ? <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading…</p> : null}
        {on && link?.url ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={link.url} aria-label="Link to the file" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 basis-56" />
              <Button type="button" size="sm" onClick={() => void copy(link.url!)}>
                <Link2 /> Copy link
              </Button>
            </div>
            <p className="text-xs text-muted">The link never expires and stays the same when you replace the file with a new version. Search engines are told not to list it. Turn it off, or delete the file, and it stops working at once.</p>
          </>
        ) : null}
        {link && !on && link.url ? <p className="text-xs text-muted">Turning it back on brings back the same link, so copies you&apos;ve already sent work again.</p> : null}
      </div>
    </Dialog>
  );
}
