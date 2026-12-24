"use client";

import { useParams } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { libraryFileLinkAction } from "@/app/media-actions";
import { insertAtCursor } from "@/components/insert-field";
import { LibraryPicker, type PickedFile } from "@/components/library-picker";

type TextField = HTMLInputElement | HTMLTextAreaElement;

/**
 * "Library file": picks any file of the account's Library and puts a link that opens it in a message, email, automation
 * or button (docs/ONBOARDING-REVAMP.md §4 "Public links"). A private document's public link is turned on by picking it
 * (the picker says so before, a message says so after). `onLink` gets the link (a link field); or `target` says which
 * text box it goes into at the cursor, and with none the link is copied.
 */
export function LibraryLinkPicker({
  onLink,
  target,
  label = "Library file",
  ariaLabel,
  subAccountId: subProp,
  disabled,
  className,
}: {
  onLink?: (url: string, file: PickedFile) => void;
  target?: () => Element | null | undefined;
  label?: string;
  ariaLabel?: string;
  subAccountId?: string;
  disabled?: boolean;
  className?: string;
}) {
  const params = useParams<{ subAccountId?: string }>();
  const subAccountId = subProp ?? params?.subAccountId;
  const [busy, start] = useTransition();
  if (!subAccountId) return null;
  const put = async (url: string, file: PickedFile) => {
    if (onLink) return onLink(url, file);
    const el = target?.();
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.isConnected && !el.disabled) return insertLinkAtCursor(el, url);
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied. Click in a text box and paste it.");
    } catch {
      toast.error("Click in a text box first, then pick the file.");
    }
  };
  const pick = (file: PickedFile) =>
    start(async () => {
      const res = await libraryFileLinkAction(subAccountId, file.id).catch(() => null);
      if (!res) return void toast.error("Couldn't get the file's link. Try again.");
      if (!res.ok) return void toast.error(res.error);
      await put(res.data.url, file);
      if (res.data.turnedOn) toast.success(`Public link turned on for ${file.name}. Anyone with the link can open it; you can turn it off in the Library.`);
    });
  return <LibraryPicker kind="link" label={busy ? "Adding link…" : label} ariaLabel={ariaLabel} subAccountId={subAccountId} disabled={disabled || busy} className={className} onPick={pick} />;
}

/** Puts a link at the cursor, with a space before it when it would run into a word. */
function insertLinkAtCursor(el: TextField, url: string) {
  const before = el.value.slice(0, el.selectionStart ?? el.value.length);
  insertAtCursor(el, (before && !/[\s"'(=>]$/.test(before) ? " " : "") + url);
}
