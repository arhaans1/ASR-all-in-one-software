import type { ContactAutomationRun } from "@asr/core";
import { Workflow } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Badge, SelectField } from "@/components/ui";
import { zoneTime } from "@/lib/zone-time";
import { addToAutomationAction } from "./automation-actions";
import { StopRunButton } from "./automation-buttons";
import { LinkedCard } from "./record-shell";

const STATUS = {
  active: { label: "Running", tone: "brand" },
  completed: { label: "Finished", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Stopped", tone: "neutral" },
} as const;
const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
const DAY: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

/**
 * Automations (docs/CONTACTS.md "Automations"): the automations this contact is in, each with its next step and when it
 * runs, then the last ones that ended; "Add" starts a switched-on automation for them, Stop (admins) ends a run.
 */
export function AutomationsCard({
  subAccountId,
  contactId,
  userId,
  runs,
  choices,
  canAdd,
  canStop,
  timeZone,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  runs: ContactAutomationRun[];
  choices: { id: string; name: string }[];
  canAdd: boolean;
  canStop: boolean;
  timeZone: string;
}) {
  const active = runs.filter((r) => r.status === "active");
  const ended = runs.filter((r) => r.status !== "active");
  const now = Date.now();
  const add =
    canAdd && choices.length ? (
      <FormDialog
        trigger="Add"
        triggerVariant="ghost"
        triggerSize="sm"
        title="Add to an automation"
        action={addToAutomationAction.bind(null, subAccountId, contactId)}
        submitLabel="Add to automation"
      >
        <SelectField label="Automation" name="workflowId" required defaultValue="">
          <option value="" disabled>
            Pick an automation
          </option>
          {choices.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
        <p className="text-sm text-muted">They start at the first step now. Its messages go out as set in the automation. Only automations that are switched on are listed.</p>
      </FormDialog>
    ) : null;
  return (
    <LinkedCard
      id="automations"
      userId={userId}
      title="Automations"
      icon={<Workflow />}
      meta={active.length ? `${active.length} running` : ended.length ? String(ended.length) : undefined}
      actions={add}
      testId="automations-card"
    >
      {runs.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">Not in any automation yet.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Automation runs">
          {[...active, ...ended].map((r) => {
            const s = STATUS[r.status];
            const paused = r.status === "active" && r.workflowStatus !== "active";
            return (
              <li data-click-row="" key={r.id} className="px-4 py-2.5 text-sm" data-run={r.status}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <RowLink href={`/s/${subAccountId}/automations/${r.workflowId}`} className="block truncate font-medium text-ink hover:text-brand hover:underline">
                      {r.name}
                    </RowLink>
                    {r.status === "active" && r.next ? (
                      <p className="text-xs text-muted">
                        {r.stepOf ? `Step ${r.stepOf.step} of ${r.stepOf.total}: ` : "Next: "}
                        <span className="text-ink">{r.next.label}</span>
                        {paused
                          ? " · automation paused"
                          : r.next.at.getTime() > now + 60_000
                            ? ` · ${zoneTime(r.next.at, timeZone, WHEN)}`
                            : " · now"}
                      </p>
                    ) : (
                      <p className="text-xs text-muted">
                        Added {zoneTime(r.enrolledAt, timeZone, DAY)}
                        {r.endedAt ? ` · ${s.label.toLowerCase()} ${zoneTime(r.endedAt, timeZone, DAY)}` : ""}
                      </p>
                    )}
                    {r.status === "failed" && r.error ? <p className="mt-0.5 text-xs text-danger">{r.error}</p> : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge tone={paused ? "warning" : s.tone}>{paused ? "Paused" : s.label}</Badge>
                    {canStop && r.status === "active" ? <StopRunButton subAccountId={subAccountId} contactId={contactId} enrollmentId={r.id} name={r.name} /> : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </LinkedCard>
  );
}
