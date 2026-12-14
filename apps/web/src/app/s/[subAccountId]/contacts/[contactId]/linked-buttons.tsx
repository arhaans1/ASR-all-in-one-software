"use client";

import { Plus, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ComponentProps } from "react";
import { FormDialog } from "@/components/form-dialog";
import { Field, SelectField } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { BookAppointmentButton } from "../../calendars/book-appointment";
import { useRecordEvent } from "./record-events";
import { toast } from "sonner";
import { sendRetryLinkAction } from "./record-actions";

/** A failed charge's "Send link": the buyer gets the "Pay now" email again within a minute. */
export function RetryLinkButton({ subAccountId, contactId, failureId, product }: { subAccountId: string; contactId: string; failureId: string; product: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      aria-label={`Send the pay link for ${product} again`}
      onClick={() =>
        start(async () => {
          const res = await sendRetryLinkAction(subAccountId, contactId, failureId);
          if (!res.ok) return void toast.error(res.error);
          toast.success("The pay link email goes out within a minute.");
          router.refresh();
        })
      }
      className="inline-flex h-7 items-center gap-1 rounded-md border border-warning/40 bg-surface px-2 text-xs font-medium text-warning hover:bg-warning/10 disabled:opacity-60"
    >
      <Send className="size-3" /> {pending ? "Sending…" : "Send link"}
    </button>
  );
}

/** Deals card "+": a new deal for this contact, in the pipeline and stage picked here. */
export function NewDealButton({
  action,
  contactId,
  name,
  pipelines,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  contactId: string;
  name: string;
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
}) {
  const [pipelineId, setPipelineId] = useState(pipelines[0]?.id ?? "");
  const stages = pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  return (
    <FormDialog
      trigger={<Plus />}
      triggerLabel="Add deal"
      triggerVariant="ghost"
      triggerSize="icon"
      plusIcon={false}
      title="Add a deal"
      description={`For ${name}.`}
      action={action}
      submitLabel="Add deal"
      successMessage="Deal added."
    >
      <input type="hidden" name="contactId" value={contactId} />
      <Field label="Deal name" name="title" required defaultValue={`${name} deal`} maxLength={200} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Pipeline" name="pipelineId" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField key={pipelineId} label="Stage" name="stageId" defaultValue={stages[0]?.id}>
          {stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
      </div>
      <Field label="Value (₹)" name="value" type="number" min={0} step="0.01" inputMode="decimal" />
    </FormDialog>
  );
}

/**
 * Appointments card "+": the booking dialog, which the header's "Book", the composer's Meeting tab and the phone's
 * More sheet open too.
 */
export function BookFromRecord(props: Omit<ComponentProps<typeof BookAppointmentButton>, "open" | "onOpenChange" | "iconOnly">) {
  const [open, setOpen] = useState(false);
  useRecordEvent((a) => {
    if (a.type === "book") setOpen(true);
  });
  return <BookAppointmentButton {...props} iconOnly open={open} onOpenChange={setOpen} />;
}
