"use client";

import { Ban, CalendarDays, CheckSquare, Download, Link2, Mail, MessageCircle, MessagesSquare, MoreHorizontal, Phone, Plus, ShieldCheck, StickyNote, Trash2, Users, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/form-dialog";
import { IntentLink as Link } from "@/components/intent-link";
import { Button, buttonClass } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";
import { setContactBlockedAction } from "../../conversations/actions";
import { setContactTagAction } from "./record-actions";
import { emitRecord, useRecordEvent } from "./record-events";

const BLOCK_EXPLAINER =
  "Nothing more is sent to them (your messages, automations and broadcasts), and anything they send lands in Blocked instead of the inbox. Unblock them any time.";

/**
 * The header's quick actions (docs/CONTACTS.md "Contact page"): Message opens their conversation; Call, Email,
 * WhatsApp, Note and Task open that tab of the composer; Book opens the booking dialog; ⋯ holds the rest.
 */
export function QuickActions({
  messageAction,
  can,
  more,
}: {
  messageAction: (() => Promise<void>) | null;
  can: { message: boolean; book: boolean };
  more: React.ReactNode;
}) {
  const btn = buttonClass("secondary", "md", "h-9 px-3");
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="quick-actions">
      {messageAction ? (
        <form action={messageAction}>
          <button type="submit" className={buttonClass("primary", "md", "h-9 px-3.5")}>
            <MessagesSquare /> Message
          </button>
        </form>
      ) : null}
      <button type="button" className={btn} onClick={() => emitRecord({ type: "compose", tab: "call" })}>
        <Phone /> Call
      </button>
      {can.message ? (
        <>
          <button type="button" className={btn} onClick={() => emitRecord({ type: "compose", tab: "email" })}>
            <Mail /> Email
          </button>
          <button type="button" className={btn} onClick={() => emitRecord({ type: "compose", tab: "whatsapp" })}>
            <MessageCircle /> WhatsApp
          </button>
        </>
      ) : null}
      {can.book ? (
        <button type="button" className={btn} onClick={() => emitRecord({ type: "book" })}>
          <CalendarDays /> Book
        </button>
      ) : null}
      <button type="button" className={btn} onClick={() => emitRecord({ type: "compose", tab: "note" })}>
        <StickyNote /> Note
      </button>
      <button type="button" className={btn} onClick={() => emitRecord({ type: "compose", tab: "task" })}>
        <CheckSquare /> Task
      </button>
      {more}
    </div>
  );
}

/**
 * ⋯ on the header: block or unblock messages, merge duplicates, export, copy the link, and Delete (last, in red). The
 * block and delete dialogs live here, so the phone's "More" sheet opens the same ones.
 */
export function MoreMenu({
  subAccountId,
  contactId,
  name,
  blocked,
  canBlock,
  canMerge,
  canExport,
  deleteAction,
}: {
  subAccountId: string;
  contactId: string;
  name: string;
  blocked: boolean;
  canBlock: boolean;
  canMerge: boolean;
  canExport: boolean;
  /** Delete the contact (managers only); null hides it. */
  deleteAction: ((state: ActionState) => Promise<ActionState>) | null;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [pending, start] = useTransition();
  const exportForm = useRef<HTMLFormElement>(null);
  const block = (on: boolean) =>
    start(async () => {
      const res = await setContactBlockedAction(subAccountId, contactId, on);
      setConfirmBlock(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(on ? `Messages from ${name} are blocked.` : `Messages from ${name} are unblocked.`);
      router.refresh();
    });
  useRecordEvent((a) => {
    if (a.type === "delete" && deleteAction) setConfirmDelete(true);
    if (a.type === "block" && canBlock) {
      if (blocked) block(false);
      else setConfirmBlock(true);
    }
  });
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" aria-label="More actions" className={buttonClass("secondary", "icon", "size-9")}>
            <MoreHorizontal />
          </button>
        }
      >
        {canBlock ? (
          blocked ? (
            <DropdownItem onSelect={() => block(false)}>
              <ShieldCheck /> Unblock messages
            </DropdownItem>
          ) : (
            <DropdownItem onSelect={() => setConfirmBlock(true)}>
              <Ban /> Block messages…
            </DropdownItem>
          )
        ) : null}
        {canMerge ? (
          <DropdownItem asChild>
            <Link href={`/s/${subAccountId}/contacts/duplicates`}>
              <Users /> Merge duplicates
            </Link>
          </DropdownItem>
        ) : null}
        {canExport ? (
          <DropdownItem onSelect={() => exportForm.current?.requestSubmit()}>
            <Download /> Export as CSV
          </DropdownItem>
        ) : null}
        <DropdownItem
          onSelect={async () => {
            try {
              await navigator.clipboard.writeText(window.location.origin + window.location.pathname);
              toast.success("Link copied.");
            } catch {
              toast.error("Couldn't copy the link.");
            }
          }}
        >
          <Link2 /> Copy link
        </DropdownItem>
        {deleteAction ? (
          <>
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setConfirmDelete(true)}>
              <Trash2 className="text-danger!" /> Delete contact
            </DropdownItem>
          </>
        ) : null}
      </DropdownMenu>
      <form ref={exportForm} method="post" action={`/s/${subAccountId}/contacts/export`} className="hidden">
        <input type="hidden" name="ids" value={contactId} />
      </form>
      {deleteAction ? (
        <FormDialog
          trigger={null}
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Delete this contact?"
          description="This deletes the contact for good, with their deals, notes, tasks and conversations. It can't be undone."
          action={deleteAction}
          submitLabel="Delete contact"
          submitVariant="danger"
        >
          {null}
        </FormDialog>
      ) : null}
      {canBlock && !blocked ? (
        <Dialog open={confirmBlock} onOpenChange={setConfirmBlock} title={`Block messages from ${name}?`}>
          <p className="text-sm text-muted">{BLOCK_EXPLAINER}</p>
          <div className="mt-5 flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="secondary" size="sm">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" variant="danger" size="sm" disabled={pending} onClick={() => block(true)}>
              Block messages
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

/** "Unblock" next to the "Messages blocked" status (About → Messaging preferences). */
export function UnblockButton({ subAccountId, contactId, name }: { subAccountId: string; contactId: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await setContactBlockedAction(subAccountId, contactId, false);
          if (!res.ok) return void toast.error(res.error);
          toast.success(`Messages from ${name} are unblocked.`);
          router.refresh();
        })
      }
      className="text-xs font-medium text-brand hover:underline disabled:opacity-60"
    >
      Unblock contact
    </button>
  );
}

/** Tag chips with "+ Tag" (and × on each when the person can edit). */
export function TagEditor({ subAccountId, contactId, tags, canEdit }: { subAccountId: string; contactId: string; tags: string[]; canEdit: boolean }) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const run = (tag: string, add: boolean) =>
    start(async () => {
      const res = await setContactTagAction(subAccountId, contactId, tag, add);
      if (!res.ok) return void toast.error(res.error);
      if (add) {
        setValue("");
        setAdding(false);
      }
    });
  const chip = "inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-muted px-2 text-xs font-medium text-ink";
  return (
    <>
      {tags.map((t) => (
        <span key={t} className={cn(chip, "group")} data-tag={t}>
          {t}
          {canEdit ? (
            <button type="button" disabled={pending} onClick={() => run(t, false)} aria-label={`Remove tag ${t}`} className="-mr-1 grid size-4 place-items-center rounded text-subtle hover:text-danger">
              <X className="size-3" />
            </button>
          ) : null}
        </span>
      ))}
      {canEdit ? (
        adding ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (value.trim()) run(value, true);
            }}
            className="inline-flex"
          >
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onBlur={() => !value.trim() && setAdding(false)}
              onKeyDown={(e) => e.key === "Escape" && setAdding(false)}
              maxLength={50}
              placeholder="New tag"
              aria-label="New tag"
              disabled={pending}
              className="h-6 w-28 rounded-md border border-brand bg-surface px-2 text-xs text-ink outline-none ring-3 ring-brand/15"
            />
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)} className={cn(chip, "border-dashed bg-transparent text-muted hover:text-ink")}>
            <Plus className="size-3" /> Tag
          </button>
        )
      ) : null}
    </>
  );
}
