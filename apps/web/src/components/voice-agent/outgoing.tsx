"use client";

import type { VoiceClientPerson, VoiceMeetingType, VoiceSchedule } from "@asr/core/voice-agent-client";
import { CalendarClock, PhoneOutgoing, Plus } from "lucide-react";
import { useId, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Checkbox, Field, Label, Select, SelectField, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deleteVoiceMeetingTypeAction, deleteVoiceScheduleAction, saveVoiceMeetingTypeAction, saveVoiceScheduleAction, setVoiceScheduleOnAction, voiceCallClientAction } from "./actions";

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]] as const;
const dayNames = (days: string[]) => (days.length === 7 ? "Every day" : DAYS.filter(([d]) => days.includes(d)).map(([, n]) => n).join(", "));
const when = (iso: string, timeZone: string) => new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone });
const BEFORE = [[15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [1440, "1 day"]] as const;
const before = (m: number) => BEFORE.find(([n]) => n === m)?.[1] ?? `${m} minutes`;

function Days({ chosen }: { chosen: string[] }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-ink">Days</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {DAYS.map(([d, name]) => <Checkbox key={d} name="days" value={d} label={name} defaultChecked={chosen.includes(d)} />)}
      </div>
    </fieldset>
  );
}

/** Whom to call, with a warning when none of their devices would ring. */
function Person({ people, chosen = "", auto }: { people: VoiceClientPerson[]; chosen?: string; auto: string | null }) {
  const [id, setId] = useState(chosen || (auto ? "" : (people[0]?.id ?? "")));
  const field = useId();
  const person = people.find((p) => p.id === id);
  return (
    <div>
      <Label htmlFor={field}>Who to call</Label>
      <Select id={field} name="person" value={id} onChange={(e) => setId(e.target.value)}>
        {auto ? <option value="">{auto}</option> : null}
        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      {person && !person.rings ? <p className="mt-1.5 text-xs text-muted">{person.name} has no phone or computer with notifications on, so it only rings while they have the app open.</p> : null}
    </div>
  );
}
function Purpose({ value = "", example }: { value?: string; example: string }) {
  const field = useId();
  return (
    <div>
      <Label htmlFor={field} hint="What it should talk about">Brief</Label>
      <Textarea id={field} name="purpose" defaultValue={value} required maxLength={1000} rows={4} placeholder={example} />
    </div>
  );
}

/** "Have the Account Manager call", and the calls it makes by itself (docs/VOICE-AGENT.md "Outgoing calls"). */
export function VoiceOutgoing({ agencyId, subAccountId, name, people, schedules, timeZone }: { agencyId: string; subAccountId: string; name: string; people: VoiceClientPerson[]; schedules: VoiceSchedule[]; timeZone: string }) {
  const [calling, setCalling] = useState(false);
  const [editing, setEditing] = useState<VoiceSchedule | "new" | null>(null);
  return (
    <section className="rounded-xl border border-line bg-surface p-3 sm:p-4" data-voice-outgoing>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">{name} can call this client</h3>
          <p className="text-sm text-muted">{people.length ? "It rings in the app, like a call from your team." : "Nobody from this client can sign in yet, so there's nobody to call."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!people.length} onClick={() => setEditing("new")}><CalendarClock /> Schedule calls</Button>
          <Button type="button" size="sm" disabled={!people.length} onClick={() => setCalling(true)} data-voice-call-client><PhoneOutgoing /> Have it call now</Button>
        </div>
      </div>
      {schedules.length ? (
        <ul className="mt-3 divide-y divide-line border-t border-line" data-voice-schedules>
          {schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-medium text-ink">
                  {s.kind === "weekly" ? `${dayNames(s.days)} at ${s.atTime}` : s.kind === "before_meeting" ? `${before(s.minutesBefore!)} before each meeting` : s.nextRunAt ? when(s.nextRunAt, s.timezone) : "Once"}{" "}
                  {s.enabled ? null : <Badge>{s.kind === "once" && s.lastRunAt ? "Done" : "Off"}</Badge>}
                </p>
                <p className="break-words text-muted">{s.purpose}</p>
                <p className="text-xs text-muted">{[s.person ?? (s.kind === "before_meeting" ? "Whoever is invited" : "Whoever you talk to most"), s.enabled && s.kind === "weekly" && s.nextRunAt ? `Next: ${when(s.nextRunAt, s.timezone)}` : null].filter(Boolean).join(" · ")}</p>
                {s.lastError ? <p className="text-xs text-danger">Last time it couldn&apos;t call: {s.lastError}</p> : null}
              </div>
              <div className="flex items-center gap-1">
                {s.kind === "once" ? null : (
                  <ActionForm action={setVoiceScheduleOnAction.bind(null, agencyId, subAccountId, s.id, !s.enabled)}>
                    <SubmitButton variant="ghost" size="sm">{s.enabled ? "Turn off" : "Turn on"}</SubmitButton>
                  </ActionForm>
                )}
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(s)}>Edit</Button>
                <ActionForm action={deleteVoiceScheduleAction.bind(null, agencyId, subAccountId, s.id)}>
                  <SubmitButton variant="ghost" size="sm">Remove</SubmitButton>
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <Dialog open={calling} onOpenChange={setCalling} title={`Have ${name} call`} description="It calls right away. Afterwards you get the recording, a summary and what was agreed.">
        <ActionForm action={voiceCallClientAction.bind(null, agencyId, subAccountId)} onSuccess={() => setCalling(false)} className="space-y-4">
          <Person people={people} auto={null} />
          <Purpose example="e.g. Ask how the first week of leads went, and book the monthly review." />
          <SubmitButton>Call now</SubmitButton>
        </ActionForm>
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing === "new" ? "Schedule calls" : "Edit scheduled call"} description="If they don't pick up, it doesn't try again until the next one.">
        {editing ? <ScheduleForm key={editing === "new" ? "new" : editing.id} agencyId={agencyId} subAccountId={subAccountId} people={people} timeZone={timeZone} schedule={editing === "new" ? null : editing} onSaved={() => setEditing(null)} /> : null}
      </Dialog>
    </section>
  );
}

function ScheduleForm({ agencyId, subAccountId, people, schedule: s, timeZone, onSaved }: { agencyId: string; subAccountId: string; people: VoiceClientPerson[]; schedule: VoiceSchedule | null; timeZone: string; onSaved: () => void }) {
  const [kind, setKind] = useState<VoiceSchedule["kind"]>(s?.kind ?? "weekly");
  const zone = s?.timezone ?? timeZone;
  const local = s?.kind === "once" && s.nextRunAt ? new Date(s.nextRunAt).toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T").slice(0, 16) : "";
  return (
    <ActionForm action={saveVoiceScheduleAction.bind(null, agencyId, subAccountId, s?.id ?? null)} onSuccess={onSaved} className="space-y-4">
      <input type="hidden" name="timezone" value={zone} />
      <SelectField label="When" name="kind" value={kind} onChange={(e) => setKind(e.target.value as VoiceSchedule["kind"])}>
        <option value="weekly">Every week</option>
        <option value="before_meeting">Before each meeting in their chat</option>
        <option value="once">Once</option>
      </SelectField>
      {kind === "weekly" ? (
        <>
          <Days chosen={s?.days ?? ["mon"]} />
          <Field label="Time" name="atTime" type="time" defaultValue={s?.atTime ?? "11:00"} required hint={zone} />
        </>
      ) : kind === "before_meeting" ? (
        <SelectField label="How long before" name="minutesBefore" defaultValue={s?.minutesBefore ?? 60}>
          {s?.minutesBefore && !BEFORE.some(([n]) => n === s.minutesBefore) ? <option value={s.minutesBefore}>{before(s.minutesBefore)}</option> : null}
          {BEFORE.map(([n, label]) => <option key={n} value={n}>{label}</option>)}
        </SelectField>
      ) : (
        <Field label="Date and time" name="at" type="datetime-local" defaultValue={local} required hint={zone} />
      )}
      <Person key={kind} people={people} chosen={s?.userId ?? ""} auto={kind === "before_meeting" ? "Whoever is invited" : "Whoever you talk to most"} />
      <Purpose value={s?.purpose} example={kind === "before_meeting" ? "e.g. Remind them of the meeting and ask what they want to cover." : "e.g. Weekly check-in: how are the leads, and is anything stuck?"} />
      <SubmitButton>Save</SubmitButton>
    </ActionForm>
  );
}

/** Which meetings it may put in the team's calendars, and with whom. */
export function MeetingTypesCard({ agencyId, types, team }: { agencyId: string; types: VoiceMeetingType[]; team: { id: string; name: string }[] }) {
  const [editing, setEditing] = useState<VoiceMeetingType | "new" | null>(null);
  const t = editing === "new" ? null : editing;
  const name = (id: string) => team.find((p) => p.id === id)?.name ?? "Someone who left";
  return (
    <Card id="meetings">
      <CardHeader
        title="Meetings it can book"
        description="It books these on calls without asking your team first, when the person is free in the app and in their connected calendar. The link goes into the client's chat."
        actions={<Button type="button" size="sm" variant="secondary" onClick={() => setEditing("new")}><Plus /> Add meeting</Button>}
      />
      <CardBody>
        {types.length ? (
          <ul className="divide-y divide-line" data-voice-meeting-types>
            {types.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 text-sm first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="font-medium break-words text-ink">{m.name} <span className="font-normal text-muted">· {m.minutes} min</span></p>
                  {m.whenToUse ? <p className="break-words text-muted">{m.whenToUse}</p> : null}
                  <p className="text-xs text-muted">{m.memberIds.length ? m.memberIds.map(name).join(", ") : "The client's Account Manager"} · {dayNames(m.days)}, {m.fromTime} to {m.toTime}</p>
                </div>
                <div className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(m)}>Edit</Button>
                  <ActionForm action={deleteVoiceMeetingTypeAction.bind(null, agencyId, m.id)}><SubmitButton variant="ghost" size="sm">Remove</SubmitButton></ActionForm>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nothing set up yet: it can book a 30-minute call with the client&apos;s Account Manager, Monday to Friday, 10:00 to 18:00 (India time).</p>
        )}
      </CardBody>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={t ? "Edit meeting" : "Add meeting"}>
        {editing ? (
          <ActionForm key={t?.id ?? "new"} action={saveVoiceMeetingTypeAction.bind(null, agencyId, t?.id ?? null)} onSuccess={() => setEditing(null)} className="space-y-4">
            <input type="hidden" name="timezone" value={t?.timezone ?? "Asia/Kolkata"} />
            <Field label="Name" name="name" defaultValue={t?.name} required maxLength={80} placeholder="e.g. Ads review with the media buyer" />
            <Field label="When to offer it" name="whenToUse" defaultValue={t?.whenToUse} maxLength={500} placeholder="e.g. Questions about ad results or budget" />
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Minutes" name="minutes" type="number" min={10} max={240} defaultValue={t?.minutes ?? 30} required />
              <Field label="From" name="fromTime" type="time" defaultValue={t?.fromTime ?? "10:00"} required />
              <Field label="To" name="toTime" type="time" defaultValue={t?.toTime ?? "18:00"} required />
            </div>
            <Days chosen={t?.days ?? ["mon", "tue", "wed", "thu", "fri"]} />
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-ink">With</legend>
              <div className="flex max-h-44 flex-col gap-2 overflow-auto rounded-lg border border-line p-3">
                {team.map((p) => <Checkbox key={p.id} name="members" value={p.id} label={p.name} defaultChecked={t?.memberIds.includes(p.id)} />)}
              </div>
              <p className="mt-1.5 text-xs text-muted">Pick several and it books whoever is free and works with that client. Pick nobody: the client&apos;s Account Manager.</p>
            </fieldset>
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        ) : null}
      </Dialog>
    </Card>
  );
}
