"use client";

import { useEffect, useState } from "react";
import { UserRoundPen, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";

// When a client account gets a new owner (in the last 30 days), owners and admins get a gentle nudge to move what
// the team wrote to them (docs/COMMUNITY.md "Post as and changing authors"). Dismissed per owner, on this device.

type Owner = { key: string; userId: string; name: string };
const storageKey = (key: string) => `asr:new-owner-transfer:${key}`;

export function NewOwnerPrompt({ owners, settingsHref }: { owners: Owner[]; settingsHref: string }) {
  // Shown after mount only: whether it was dismissed lives in this browser.
  const [shown, setShown] = useState<Owner | null>(null);
  useEffect(() => {
    const next = owners.find((o) => {
      try {
        return !window.localStorage.getItem(storageKey(o.key));
      } catch {
        return true;
      }
    });
    setShown(next ?? null);
  }, [owners]);
  if (!shown) return null;
  const dismiss = () => {
    try {
      window.localStorage.setItem(storageKey(shown.key), "1");
    } catch {
      // Private mode: it just shows again next time.
    }
    setShown(owners.find((o) => o.key !== shown.key && !window.localStorage.getItem(storageKey(o.key))) ?? null);
  };
  return (
    <div role="status" data-testid="new-owner-prompt" className="mb-4 flex items-center gap-3 rounded-xl border border-brand/20 bg-brand/5 px-4 py-3 text-sm">
      <UserRoundPen className="size-4 shrink-0 text-brand" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-ink">
        Move posts written by your team to {shown.name}?{" "}
        <Link href={`${settingsHref}&transfer_to=${shown.userId}#transfer`} className="font-medium text-brand underline underline-offset-2" onClick={dismiss}>
          Transfer posts
        </Link>
      </p>
      <button type="button" onClick={dismiss} aria-label="Not now" className="rounded-md p-1 text-muted hover:text-ink">
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
