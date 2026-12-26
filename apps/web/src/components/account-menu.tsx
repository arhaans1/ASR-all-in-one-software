"use client";

import type { PlanOptions } from "@asr/core";
import { CreditCard, MoreHorizontal, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { ActionState, DataResult } from "@/lib/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { PlanPaymentLinkPicker } from "./plan-payment-link";
import { buttonClass } from "./ui/button";
import { Field, SelectField } from "./ui";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator } from "./ui/overlay";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;
export type AccountSummary = { id: string; name: string; timezone: string; kind: "client" | "internal"; management: "managed" | "self"; onboardingLock?: "open" | "locked" };

/** IANA time zones the browser knows, plus the account's own (the database checks the name again). */
function useTimezones(current: string) {
  return useMemo(() => {
    let zones: string[] = [];
    try {
      zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {
      zones = [];
    }
    return Array.from(new Set([current, "Asia/Kolkata", ...zones])).sort();
  }, [current]);
}

/** Name, time zone and (for agency staff who can create client accounts) the kind and who manages it. */
export function SubAccountFields({ account, canChangeKind, idPrefix = "acct" }: { account: AccountSummary; canChangeKind: boolean; idPrefix?: string }) {
  const zones = useTimezones(account.timezone);
  const listId = `${idPrefix}-${account.id}-zones`;
  return (
    <>
      <Field label="Name" name="name" id={`${idPrefix}-${account.id}-name`} defaultValue={account.name} required minLength={2} maxLength={100} />
      <Field
        label="Time zone"
        name="timezone"
        id={`${idPrefix}-${account.id}-tz`}
        defaultValue={account.timezone}
        required
        list={listId}
        autoComplete="off"
        hint="e.g. Asia/Kolkata"
      />
      <datalist id={listId}>
        {zones.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      {canChangeKind ? (
        <SelectField label="Kind" name="kind" id={`${idPrefix}-${account.id}-kind`} defaultValue={account.kind}>
          <option value="client">Client business</option>
          <option value="internal">Our own workspace</option>
        </SelectField>
      ) : null}
      {canChangeKind ? (
        <div>
          <SelectField label="Who manages it" name="management" id={`${idPrefix}-${account.id}-management`} defaultValue={account.management}>
            <option value="managed">Managed by agency</option>
            <option value="self">Self-managed by client</option>
          </SelectField>
          <p className="mt-1 text-xs text-muted">Self-managed: no onboarding, project tracker, fixed Library folders (they become ordinary folders) or chat with you: they use support tickets, and Team Chat among themselves. Nothing is deleted.</p>
        </div>
      ) : null}
      {canChangeKind && account.onboardingLock ? <OnboardingLockField id={`${idPrefix}-${account.id}-lock`} defaultValue={account.onboardingLock} /> : null}
    </>
  );
}

/**
 * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): managed client accounts only. Choosing Open unlocks
 * an account that's locked now.
 */
export function OnboardingLockField({ id, defaultValue = "open" }: { id?: string; defaultValue?: "open" | "locked" }) {
  return (
    <div>
      <SelectField label="Client's app access" name="onboardingLock" {...(id ? { id } : {})} defaultValue={defaultValue}>
        <option value="open">Open</option>
        <option value="locked">Lock app until onboarding is complete</option>
      </SelectField>
      <p className="mt-1 text-xs text-muted">
        Locked: the client&apos;s own logins only see Onboarding, Team Chat and the Library until they finish onboarding; then the whole app opens. Your team always sees everything. Managed client accounts only.
      </p>
    </div>
  );
}

/**
 * The "…" menu on a client account card: Edit, Payment link and Pause / Resume (SaaS mode) and Delete, each in its own
 * dialog.
 */
export function AccountMenu({
  account,
  canEdit,
  canChangeKind,
  editAction,
  deleteAction,
  deleteNote,
  pause,
  planLink,
}: {
  account: AccountSummary;
  canEdit: boolean;
  canChangeKind: boolean;
  editAction: Action;
  /** Absent when they can't delete client accounts. */
  deleteAction?: Action;
  deleteNote?: string;
  /** SaaS mode, client accounts only. */
  pause?: { paused: boolean; scheduled: boolean; action: Action };
  /** SaaS mode, client accounts only: a signed payment link for one of the agency's client plans, tied to this account. */
  planLink?: { load: () => Promise<DataResult<PlanOptions>>; makeLink: (productId: string) => Promise<DataResult<string>> };
}) {
  const [open, setOpen] = useState<"edit" | "pause" | "delete" | "plan" | null>(null);
  const close = () => setOpen(null);
  if (!canEdit && !deleteAction && !pause && !planLink) return null;
  const onOpenChange = (o: boolean) => (o ? undefined : close());
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" className={buttonClass("ghost", "icon")} aria-label={`Actions for ${account.name}`}>
            <MoreHorizontal />
          </button>
        }
      >
        {canEdit ? (
          <DropdownItem onSelect={() => setOpen("edit")}>
            <Pencil /> Edit
          </DropdownItem>
        ) : null}
        {planLink ? (
          <DropdownItem onSelect={() => setOpen("plan")}>
            <CreditCard /> Payment link
          </DropdownItem>
        ) : null}
        {pause ? (
          <DropdownItem onSelect={() => setOpen("pause")}>
            {pause.paused ? <Play /> : <Pause />} {pause.paused ? "Resume account" : pause.scheduled ? "Pause now" : "Pause account"}
          </DropdownItem>
        ) : null}
        {deleteAction ? (
          <>
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setOpen("delete")}>
              <Trash2 /> Delete
            </DropdownItem>
          </>
        ) : null}
      </DropdownMenu>

      {canEdit ? (
        <Dialog open={open === "edit"} onOpenChange={onOpenChange} title={`Edit ${account.name}`}>
          <ActionForm action={editAction} className="space-y-4" onSuccess={close}>
            <SubAccountFields account={account} canChangeKind={canChangeKind} idPrefix="card" />
            <DialogButtons onCancel={close} label="Save" />
          </ActionForm>
        </Dialog>
      ) : null}

      {planLink ? (
        <Dialog
          open={open === "plan"}
          onOpenChange={onOpenChange}
          title={`Payment link for ${account.name}`}
          description="Pick a client plan and send the link. When it's paid, this account moves to that plan: no new account is created and nobody is invited again."
        >
          {open === "plan" ? <PlanPaymentLinkPicker accountName={account.name} load={planLink.load} makeLink={planLink.makeLink} /> : null}
        </Dialog>
      ) : null}

      {pause ? (
        <Dialog
          open={open === "pause"}
          onOpenChange={onOpenChange}
          title={pause.paused ? `Resume ${account.name}?` : `Pause ${account.name}?`}
          description={
            pause.paused
              ? "Its client's team can sign in and use the account again."
              : "Its client's team can't open the account until you resume it. Your agency team keeps access, and nothing is deleted."
          }
        >
          <ActionForm action={pause.action} className="space-y-4" onSuccess={close} successMessage={pause.paused ? "Account resumed" : "Account paused"}>
            <DialogButtons onCancel={close} label={pause.paused ? "Resume" : "Pause"} danger={!pause.paused} />
          </ActionForm>
        </Dialog>
      ) : null}

      {deleteAction ? (
        <Dialog
          open={open === "delete"}
          onOpenChange={onOpenChange}
          title={`Delete ${account.name}?`}
          description="Nobody can open it, its pages, forms and booking links stop working and nothing more is sent from it. You can restore it for 7 days; after that it's deleted for good with all its contacts and data."
        >
          <ActionForm action={deleteAction} className="space-y-4" onSuccess={close}>
            {deleteNote ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-ink">{deleteNote}</p> : null}
            <Field label={`Type “${account.name}” to confirm`} name="confirm" id={`del-${account.id}`} required autoComplete="off" spellCheck={false} placeholder={account.name} />
            <DialogButtons onCancel={close} label="Delete account" danger />
          </ActionForm>
        </Dialog>
      ) : null}
    </>
  );
}

function DialogButtons({ onCancel, label, danger }: { onCancel: () => void; label: string; danger?: boolean }) {
  return (
    <div className="flex justify-end gap-2 pt-2">
      <button type="button" className={buttonClass("secondary")} onClick={onCancel}>
        Cancel
      </button>
      <SubmitButton variant={danger ? "danger" : "primary"}>{label}</SubmitButton>
    </div>
  );
}
