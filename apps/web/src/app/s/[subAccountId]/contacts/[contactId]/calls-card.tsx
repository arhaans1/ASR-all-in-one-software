import { CALL_DIRECTIONS, CALL_OUTCOMES, callDuration, type ContactCall } from "@asr/core";
import { PhoneIncoming, PhoneOutgoing, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { toLocalInput, zoneTime } from "@/lib/zone-time";
import { deleteCallAction, logCallAction } from "./call-actions";

const OUTCOME_TONE = { connected: "success", no_answer: "neutral", voicemail: "brand", busy: "warning", wrong_number: "danger" } as const;

/**
 * The contact's call log (docs/CONTACTS.md "Call log"): calls the team made or took on their own phones, logged with
 * how they went. The person who logged a call, or an admin, can delete it.
 */
export function CallsCard({
  subAccountId,
  contactId,
  calls,
  tz,
  userId,
  isAdmin,
}: {
  subAccountId: string;
  contactId: string;
  calls: ContactCall[];
  tz: string;
  userId: string;
  isAdmin: boolean;
}) {
  return (
    <Card data-calls="">
      <CardHeader
        title="Calls"
        description="Calls made or taken on your own phones, and how they went."
        actions={
          <FormDialog
            trigger="Log a call"
            triggerVariant="secondary"
            triggerSize="sm"
            title="Log a call"
            action={logCallAction.bind(null, subAccountId, contactId)}
            submitLabel="Log call"
            successMessage="Call logged."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="call-direction">Call</Label>
                <Select id="call-direction" name="direction" defaultValue="outbound">
                  {Object.entries(CALL_DIRECTIONS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="call-outcome">How it went</Label>
                <Select id="call-outcome" name="outcome" defaultValue="connected" required>
                  {Object.entries(CALL_OUTCOMES).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="call-minutes">Minutes (optional)</Label>
                <Input id="call-minutes" name="durationMinutes" type="number" min={0} max={1440} step="0.5" inputMode="decimal" />
              </div>
              <div>
                <Label htmlFor="call-when">When</Label>
                <Input id="call-when" name="calledAt" type="datetime-local" defaultValue={toLocalInput(new Date().toISOString(), tz)} />
              </div>
            </div>
            <div>
              <Label htmlFor="call-notes">Notes</Label>
              <Textarea id="call-notes" name="notes" rows={4} maxLength={10_000} placeholder="What was said, what happens next…" />
            </div>
          </FormDialog>
        }
      />
      <CardBody>
        {calls.length === 0 ? (
          <p className="text-sm text-muted">No calls logged yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {calls.map((c) => {
              const Icon = c.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
              const duration = callDuration(c.durationSeconds);
              return (
                <li key={c.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0" data-call={c.outcome}>
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-label={CALL_DIRECTIONS[c.direction]} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={OUTCOME_TONE[c.outcome]}>{CALL_OUTCOMES[c.outcome]}</Badge>
                      {duration ? <span className="text-xs text-muted">{duration}</span> : null}
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {CALL_DIRECTIONS[c.direction]} · {zoneTime(c.calledAt, tz)}
                      {c.loggedByName ? ` · ${c.loggedByName}` : ""}
                    </p>
                    {c.notes ? <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{c.notes}</p> : null}
                  </div>
                  {isAdmin || c.loggedBy === userId ? (
                    <ConfirmDialog
                      trigger={
                        <>
                          <Trash2 className="size-4" />
                          <span className="sr-only">Delete the call from {zoneTime(c.calledAt, tz)}</span>
                        </>
                      }
                      title="Delete this call?"
                      description="It's removed from the call log."
                      action={deleteCallAction.bind(null, subAccountId, contactId, c.id)}
                      confirmLabel="Delete call"
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
