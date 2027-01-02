import { contactActivity, listAppointments, listNotes } from "@asr/core";
import { X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { AppointmentList } from "@/components/appointment-list";
import { asUser } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { FormItem } from "./timeline";

const YEAR = 365 * 86_400_000;
const FORM_NOTE = 'Submitted the form "';

/**
 * What a tapped alert is about (docs/PUSH.md "Appointments and forms"), at the top of the contact: the booking, then
 * everything they answered in forms, newest first. Read as the person (RLS). Someone without Funnels can't read the
 * submissions themselves, but sees the note each one leaves on the contact.
 */
export async function FromAlert({ subAccountId, contactId, appointmentId, submissionId, viewerId, tz }: { subAccountId: string; contactId: string; appointmentId?: string; submissionId?: string; viewerId: string; tz: string }) {
  const now = Date.now();
  const { appointment, forms, notes } = await asUser(async (tx) => {
    const appts = appointmentId ? await listAppointments(tx, subAccountId, { contactId, from: new Date(now - 5 * YEAR), to: new Date(now + 5 * YEAR) }) : [];
    const forms = await contactActivity(tx, subAccountId, contactId, { kinds: ["form"], limit: 20 });
    const notes = forms.length ? [] : (await listNotes(tx, subAccountId, contactId)).filter((n) => n.body.startsWith(FORM_NOTE));
    return { appointment: appts.find((a) => a.id === appointmentId), forms, notes };
  });
  if (!appointment && !submissionId) return null;
  const list = [...forms].sort((a, b) => Number(b.id === submissionId) - Number(a.id === submissionId));
  return (
    <section aria-label="From your notification" data-testid="from-alert" className="mb-4 overflow-hidden rounded-xl border border-brand/40 bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-line py-1 pr-1.5 pl-4">
        <h2 className="text-sm font-semibold text-ink">{appointment ? "Appointment" : "Form submission"}</h2>
        <Link href={`/s/${subAccountId}/contacts/${contactId}`} scroll={false} replace aria-label="Close" className="grid size-9 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink">
          <X className="size-4" aria-hidden />
        </Link>
      </div>
      {appointment ? <AppointmentList rows={[appointment]} subAccountId={subAccountId} showContact={false} viewerId={viewerId} compact answersOpen /> : null}
      {list.length ? (
        <div className={appointment ? "border-t border-line px-4 pt-3" : "px-4"}>
          {appointment ? <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Their form answers</h3> : null}
          <ul className="divide-y divide-line">
            {list.map((it, i) => (
              <FormItem key={it.id} it={it} subAccountId={subAccountId} time={zoneTime(it.at, tz, SHORT_TIME)} defaultOpen={i === 0} />
            ))}
          </ul>
        </div>
      ) : null}
      {notes.length ? (
        <ul className={`divide-y divide-line ${appointment ? "border-t border-line" : ""}`}>
          {notes.map((n) => (
            <li key={n.id} className="px-4 py-3 text-sm break-words whitespace-pre-wrap text-ink">
              {n.body}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
