"use client";

import { Ban, MoreVertical, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { Dialog, DialogClose, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { setContactBlockedAction } from "./actions";

/** What "Block messages from this contact" does, shown before blocking (docs/CONVERSATIONS.md "Blocking a contact"). */
export const BLOCK_EXPLAINER =
  "New messages from them on WhatsApp, email, website chat, Facebook and Instagram (DMs, story replies and comments) are dropped: they don't show in Conversations, raise no unread count or notification, and start no automations or AI replies. Nothing is sent to them and nothing changes on Facebook, Instagram or WhatsApp. Messages they sent while blocked aren't kept, so unblocking doesn't bring them back.";

/** The thread header's "More" menu (⋯): block or unblock the contact's messages. */
export function ThreadMenu({ subAccountId, contactId, name, blocked }: { subAccountId: string; contactId: string; name: string; blocked: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const run = (block: boolean) =>
    start(async () => {
      const res = await setContactBlockedAction(subAccountId, contactId, block);
      setOpen(false);
      if (!res.ok) toast.error(res.error);
      else {
        toast.success(block ? `Messages from ${name} are blocked.` : `Messages from ${name} are unblocked.`);
        router.refresh();
      }
    });
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="More actions" title="More actions">
            <MoreVertical className="size-4" />
          </button>
        }
      >
        {blocked ? (
          <DropdownItem onSelect={() => run(false)}>
            <ShieldCheck /> Unblock messages
          </DropdownItem>
        ) : (
          <DropdownItem danger onSelect={() => setOpen(true)}>
            <Ban /> Block messages from this contact
          </DropdownItem>
        )}
      </DropdownMenu>
      <Dialog open={open} onOpenChange={setOpen} title={`Block messages from ${name}?`}>
        <p className="text-sm text-muted">{BLOCK_EXPLAINER}</p>
        <p className="mt-2 text-sm text-muted">You can unblock them from this menu, their contact page or Conversations → Blocked.</p>
        <div className="mt-5 flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="secondary" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" variant="danger" size="sm" disabled={pending} onClick={() => run(true)}>
            Block messages
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/** Shown above a blocked contact's messages (the thread still opens from their contact page or a link). */
export function BlockedBanner({ subAccountId, contactId, name }: { subAccountId: string; contactId: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div data-messages-blocked className="flex flex-wrap items-center gap-3 border-b border-line bg-red-50 px-4 py-2 text-sm text-red-900">
      <Ban className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">Messages from {name} are blocked: anything new they send is dropped. You can still send to them.</p>
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await setContactBlockedAction(subAccountId, contactId, false);
            if (!res.ok) toast.error(res.error);
            else {
              toast.success(`Messages from ${name} are unblocked.`);
              router.refresh();
            }
          })
        }
      >
        Unblock
      </Button>
    </div>
  );
}

/** The contact page's (and Blocked list's) "Block contact" / "Unblock contact" button: blocks their messages. */
export function ContactBlockButton({ subAccountId, contactId, name, blocked }: { subAccountId: string; contactId: string; name: string; blocked: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const run = (block: boolean) =>
    start(async () => {
      const res = await setContactBlockedAction(subAccountId, contactId, block);
      setOpen(false);
      if (!res.ok) toast.error(res.error);
      else {
        toast.success(block ? `Messages from ${name} are blocked.` : `Messages from ${name} are unblocked.`);
        router.refresh();
      }
    });
  if (blocked)
    return (
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(false)}>
        <ShieldCheck className="size-4" /> Unblock contact
      </Button>
    );
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={`Block messages from ${name}?`}
      trigger={
        <Button size="sm" variant="ghost" className="text-danger hover:bg-danger/10 hover:text-danger">
          <Ban className="size-4" /> Block contact
        </Button>
      }
    >
      <p className="text-sm text-muted">{BLOCK_EXPLAINER}</p>
      <div className="mt-5 flex justify-end gap-2">
        <DialogClose asChild>
          <Button type="button" variant="secondary" size="sm">
            Cancel
          </Button>
        </DialogClose>
        <Button type="button" variant="danger" size="sm" disabled={pending} onClick={() => run(true)}>
          Block messages
        </Button>
      </div>
    </Dialog>
  );
}
