"use client";

import type { TemplateChoice } from "@asr/core";
import { BOOKING_MERGE_FIELDS, reminderLabel, type CalendarNotifications, type NotificationTemplate } from "@asr/core/calendar-notifications";
import { Check, Loader2, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { emptyTemplateValue, TemplatePicker, type TemplateValue } from "@/components/whatsapp/template-picker";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { saveNotificationsAction } from "../actions";

const OFFSETS = [10080, 4320, 2880, 1440, 720, 240, 120, 60, 30, 15];

const toPicker = (t: NotificationTemplate | null): TemplateValue => (t ? { ...emptyTemplateValue, ...t } : emptyTemplateValue);
const fromPicker = (v: TemplateValue): NotificationTemplate | null => (v.name ? { name: v.name, language: v.language, params: v.params, header: v.header, urlButtons: v.urlButtons } : null);

/** Confirmation and reminder messages for bookings, and what the visitor's manage link allows. */
export function NotificationsCard({
  subAccountId,
  calendarId,
  initial,
  channels,
  templates,
}: {
  subAccountId: string;
  calendarId: string;
  initial: CalendarNotifications;
  channels: { email: boolean; whatsappQr: boolean; whatsappApi: boolean };
  templates: TemplateChoice[];
}) {
  const [n, setN] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [pending, start] = useTransition();
  const set = <K extends keyof CalendarNotifications>(k: K, v: CalendarNotifications[K]) => {
    setN((x) => ({ ...x, [k]: v }));
    setDirty(true);
  };
  const on = n.email || n.whatsapp !== "off";
  const save = () =>
    start(async () => {
      const r = await saveNotificationsAction(subAccountId, calendarId, n);
      if (!r.ok) return void toast.error(r.error);
      setDirty(false);
      toast.success("Booking messages saved.");
    });
  const unused = OFFSETS.filter((m) => !n.reminders.includes(m));
  const tplHref = `/s/${subAccountId}/conversations/templates`;

  return (
    <Card className="mt-6">
      <CardHeader
        title="Booking messages"
        description="Confirm bookings and remind people before they start. Sent from your own email and WhatsApp, with a link to cancel or reschedule."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {on ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
            <Button size="sm" onClick={save} disabled={pending || !dirty}>
              {pending ? <Loader2 className="animate-spin" /> : <Check />} {dirty ? "Save" : "Saved"}
            </Button>
          </div>
        }
      />
      <CardBody className="space-y-6 text-sm">
        <section className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Send by email</Label>
            <label className="flex items-center gap-2 text-ink">
              <input type="checkbox" className="size-4 accent-brand" checked={n.email} onChange={(e) => set("email", e.target.checked)} />
              From your connected email account
            </label>
            {!channels.email ? <p className="mt-1 text-xs text-warning">Email isn't set up yet: turn on built-in email or connect an email account under Conversations → Channels.</p> : null}
          </div>
          <div>
            <Label htmlFor="n-wa">Send by WhatsApp</Label>
            <Select id="n-wa" value={n.whatsapp} onChange={(e) => set("whatsapp", e.target.value as CalendarNotifications["whatsapp"])}>
              <option value="off">Don&apos;t send</option>
              <option value="qr">WhatsApp (QR-linked number)</option>
              <option value="api">WhatsApp API (approved templates)</option>
            </Select>
            {n.whatsapp === "qr" && !channels.whatsappQr ? <p className="mt-1 text-xs text-warning">Link a WhatsApp number under Conversations → Channels first.</p> : null}
            {n.whatsapp === "api" && !channels.whatsappApi ? <p className="mt-1 text-xs text-warning">Connect the WhatsApp API under Conversations → Channels first.</p> : null}
            <p className="mt-1 text-xs text-muted">Sent to the phone number the visitor enters.</p>
          </div>
        </section>

        <section className="space-y-3">
          <label className="flex items-center gap-2 font-medium text-ink">
            <input type="checkbox" className="size-4 accent-brand" checked={n.confirmation} onChange={(e) => set("confirmation", e.target.checked)} />
            Confirmation right after booking (and after a reschedule)
          </label>
          <div>
            <Label>Reminders before the start</Label>
            <div className="flex flex-wrap items-center gap-2">
              {n.reminders.map((m) => (
                <span key={m} className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2.5 py-1 text-xs text-ink">
                  {reminderLabel(m)} before
                  <button type="button" aria-label={`Remove the ${reminderLabel(m)} reminder`} onClick={() => set("reminders", n.reminders.filter((x) => x !== m))}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {n.reminders.length < 3 && unused.length ? (
                <Select
                  aria-label="Add a reminder"
                  value=""
                  className="h-8 w-auto text-xs"
                  onChange={(e) => e.target.value && set("reminders", [...n.reminders, Number(e.target.value)].sort((a, b) => b - a))}
                >
                  <option value="">+ Add reminder</option>
                  {unused.map((m) => (
                    <option key={m} value={m}>{reminderLabel(m)} before</option>
                  ))}
                </Select>
              ) : null}
              {n.reminders.length === 0 ? <span className="text-xs text-muted">No reminders</span> : null}
            </div>
          </div>
        </section>

        {n.email || n.whatsapp === "qr" ? (
          <section className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <p className="font-medium text-ink">Confirmation</p>
              {n.email ? (
                <div>
                  <Label htmlFor="n-cs">Email subject</Label>
                  <Input id="n-cs" value={n.confirmSubject} onChange={(e) => set("confirmSubject", e.target.value)} />
                </div>
              ) : null}
              <div>
                <Label htmlFor="n-cb">Message</Label>
                <Textarea id="n-cb" rows={7} value={n.confirmBody} onChange={(e) => set("confirmBody", e.target.value)} />
              </div>
            </div>
            <div className="space-y-2">
              <p className="font-medium text-ink">Reminder</p>
              {n.email ? (
                <div>
                  <Label htmlFor="n-rs">Email subject</Label>
                  <Input id="n-rs" value={n.reminderSubject} onChange={(e) => set("reminderSubject", e.target.value)} />
                </div>
              ) : null}
              <div>
                <Label htmlFor="n-rb">Message</Label>
                <Textarea id="n-rb" rows={7} value={n.reminderBody} onChange={(e) => set("reminderBody", e.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted lg:col-span-2">
              Fields: {BOOKING_MERGE_FIELDS.map((f) => (
                <code key={f.tag} className="mr-2 rounded bg-surface-muted px-1" title={f.label}>{f.tag}</code>
              ))}
            </p>
          </section>
        ) : null}

        {n.whatsapp === "api" ? (
          <section className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <p className="font-medium text-ink">WhatsApp confirmation template</p>
              <TemplatePicker idPrefix="n-ct" templates={templates} value={toPicker(n.confirmTemplate)} onChange={(v) => set("confirmTemplate", fromPicker(v))} manageHref={tplHref} merge />
            </div>
            <div className="space-y-2">
              <p className="font-medium text-ink">WhatsApp reminder template</p>
              <TemplatePicker idPrefix="n-rt" templates={templates} value={toPicker(n.reminderTemplate)} onChange={(v) => set("reminderTemplate", fromPicker(v))} manageHref={tplHref} merge />
            </div>
            <p className="text-xs text-muted lg:col-span-2">
              Fill the variables with text or {BOOKING_MERGE_FIELDS.map((f) => f.tag).join(", ")}. Meta only allows approved templates for messages you start.
            </p>
          </section>
        ) : null}

        <section className="grid gap-4 border-t border-line pt-5 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" className="size-4 accent-brand" checked={n.allowReschedule} onChange={(e) => set("allowReschedule", e.target.checked)} />
            Visitors can reschedule
          </label>
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" className="size-4 accent-brand" checked={n.allowCancel} onChange={(e) => set("allowCancel", e.target.checked)} />
            Visitors can cancel
          </label>
          <div>
            <Label htmlFor="n-cut" hint="hours before the start">No changes within</Label>
            <Input id="n-cut" type="number" min={0} max={168} value={n.manageCutoffHours} onChange={(e) => set("manageCutoffHours", Number(e.target.value))} />
          </div>
          <p className="text-xs text-muted sm:col-span-3">
            The link is in {"{{manage_link}}"} and on the page people see after booking. Cancellations and new times appear here and in the contact&apos;s notes.
          </p>
        </section>
      </CardBody>
    </Card>
  );
}
