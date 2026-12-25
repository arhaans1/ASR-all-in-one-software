"use client";

import type { TemplateChoice } from "@asr/core";
import { teamPhone } from "@asr/core/phone";
import { parseNotifyPhones, type NotifyRecipient, type WorkflowStep } from "@asr/core/workflow-schema";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";
import type { TeamPhoneInfo } from "@/components/team-phone";
import { Label, Select } from "@/components/ui";
import { TemplatePicker } from "@/components/whatsapp/template-picker";

/** A WhatsApp number of the account: `up` when it can send now. The official API has one, QR up to five. */
export type WaLine = { id: string; via: "qr" | "api"; name: string; phone: string | null; isDefault: boolean; up: boolean };
export type TeamPhoneState = TeamPhoneInfo & { sameAs: string[] };
type NotifyStep = Extract<WorkflowStep, { type: "notify_team" }>;
type Via = "qr" | "api";

const VIA: Record<Via, string> = { qr: "WhatsApp linked by QR code", api: "Official WhatsApp API" };

function Warning({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** "Notify team" on WhatsApp: which WhatsApp and number it goes from, the backup, the template, and what would go wrong. */
export function NotifyWhatsApp({ step: s, who, lines, people, phones, templates, subAccountId, disabled, onChange }: { step: NotifyStep; who: NotifyRecipient[]; lines: WaLine[]; people: { id: string; name: string }[]; phones: Record<string, TeamPhoneState>; templates: TemplateChoice[]; subAccountId: string; disabled: boolean; onChange: (p: Partial<WorkflowStep>) => void }) {
  const f = (k: string) => `${s.id}-${k}`;
  const via = s.whatsappVia ?? "qr";
  const backup = s.whatsappBackup ?? "none";
  const number = s.whatsappNumber ?? "default";
  const other: Via = via === "qr" ? "api" : "qr";
  const channels = `/s/${subAccountId}/conversations/channels`;
  const qr = lines.filter((l) => l.via === "qr");
  const lineOf = (v: Via) => (v === "api" ? lines.find((l) => l.via === "api") : number === "default" ? (qr.find((l) => l.isDefault) ?? qr[0]) : qr.find((l) => l.id === number));
  const usesQr = via === "qr" || backup === "qr";
  const usesApi = via === "api" || backup === "api";
  const problem = (v: Via): string | null => {
    const line = lineOf(v);
    if (!line) return v === "qr" && number !== "default" ? "The WhatsApp number chosen here was removed. Pick another one." : v === "qr" ? "No WhatsApp number is linked by QR code yet." : "The official WhatsApp API isn't connected yet.";
    if (!line.up) return v === "qr" ? `${line.name} isn't connected right now: its QR code needs scanning again.` : `${line.name} isn't registered with WhatsApp yet.`;
    return null;
  };
  // Starting with the official API: a template is what works any time, so that's what it offers first.
  const forApi = (v: string) => (v === "api" && !s.template && !s.params.length ? { params: ["{{recipient.first_name}}"] } : {});
  const down = problem(via);
  const backupDown = backup === "none" ? null : problem(backup);

  // A message from a number to itself: the chosen numbers against everybody this step may reach.
  const sending = [lineOf(via), backup === "none" ? undefined : lineOf(backup)].filter((l): l is WaLine => !!l);
  const picked = who.includes("members") ? people.filter((p) => s.userIds.includes(p.id)) : [];
  const same = (id: string) => sending.some((l) => phones[id]?.sameAs.includes(l.id));
  const typed = who.includes("phones") ? parseNotifyPhones(s.phones ?? "").valid : [];
  const selfNow = [...picked.filter((p) => same(p.id)).map((p) => `${p.name}'s phone number`), ...typed.filter((v) => sending.some((l) => l.phone && l.phone === teamPhone(v)))];
  const roles = [who.includes("host") ? "the appointment's host" : "", who.includes("owner") ? "the contact's owner" : "", who.includes("admins") ? "an admin" : ""].filter(Boolean).join(" or ");
  const selfMaybe = roles ? people.filter((p) => same(p.id) && !picked.includes(p)).map((p) => p.name) : [];
  const noPhone = picked.filter((p) => phones[p.id] && !phones[p.id]!.hasPhone).map((p) => p.name);
  const noPhoneMaybe = roles ? people.filter((p) => phones[p.id] && !phones[p.id]!.hasPhone && !picked.includes(p)).map((p) => p.name) : [];
  const mode = s.template || s.params.length ? "template" : "text";

  return (
    <fieldset className="space-y-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium">WhatsApp</legend>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor={f("via")}>Send through</Label>
          <Select id={f("via")} value={via} disabled={disabled} className="w-60" onChange={(e) => onChange({ whatsappVia: e.target.value as Via, ...forApi(e.target.value), ...(backup === e.target.value ? { whatsappBackup: "none" } : {}) })}>
            {(["qr", "api"] as const).map((v) => (
              <option key={v} value={v}>
                {VIA[v]}
                {lines.some((l) => l.via === v) ? "" : " (not connected)"}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor={f("backup")}>If that can&apos;t send</Label>
          <Select id={f("backup")} value={backup} disabled={disabled} className="w-72" onChange={(e) => onChange({ whatsappBackup: e.target.value as "none" | Via, ...forApi(e.target.value) })}>
            <option value="none">Don&apos;t send (no backup)</option>
            <option value={other}>Use {other === "api" ? "the official WhatsApp API" : "WhatsApp linked by QR code"}</option>
          </Select>
        </div>
        {usesQr ? (
          <div className="w-full">
            <Label htmlFor={f("num")}>{via === "qr" ? "Send from" : "Backup sends from"}</Label>
            <Select id={f("num")} value={number} disabled={disabled} className="w-full max-w-md" onChange={(e) => onChange({ whatsappNumber: e.target.value })}>
              <option value="default">The default number{lineOf("qr") && number === "default" ? ` (${lineOf("qr")!.name})` : ""}</option>
              {qr.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                  {l.up ? "" : " (not connected)"}
                </option>
              ))}
              {number !== "default" && !qr.some((l) => l.id === number) ? <option value={number}>A removed number</option> : null}
            </Select>
          </div>
        ) : null}
      </div>
      {usesApi && lineOf("api") ? (
        <p className="text-xs text-muted">
          The official WhatsApp API sends from {lineOf("api")!.name}, the account&apos;s only API number.
        </p>
      ) : null}
      {down ? (
        <Warning>
          {down} {backup === "none" ? "No WhatsApp goes out from this step until it's connected, and nothing is sent another way unless you pick a backup." : "The backup is used until then."}{" "}
          <a href={channels} className="font-medium underline">
            Open Channels
          </a>
        </Warning>
      ) : null}
      {backupDown ? (
        <Warning>
          Backup: {backupDown}{" "}
          <a href={channels} className="font-medium underline">
            Open Channels
          </a>
        </Warning>
      ) : null}
      {usesApi ? (
        <div className="space-y-3">
          <div className="rounded-md bg-surface-muted px-3 py-2 text-xs text-muted">
            <p className="font-medium text-ink">When is a template needed?</p>
            <p className="mt-0.5">
              With the official API, WhatsApp only delivers a message you write yourself within 24 hours of that person&apos;s last message to your number. Team members rarely write to it, so pick an approved template: it goes out any time.
              WhatsApp linked by QR code needs no template.
            </p>
          </div>
          <div>
            <Label htmlFor={f("mode")}>Official API message</Label>
            <Select id={f("mode")} value={mode} disabled={disabled} className="w-72" onChange={(e) => onChange(e.target.value === "text" ? { template: "", params: [], header: "", urlButtons: [] } : { params: ["{{recipient.first_name}}"] })}>
              <option value="template">Approved template (any time)</option>
              <option value="text">The message below (24-hour window only)</option>
            </Select>
          </div>
          {mode === "template" ? (
            <>
              <TemplatePicker
                templates={templates}
                value={{ name: s.template, language: s.language, params: s.params, header: s.header, urlButtons: s.urlButtons }}
                onChange={(v) => onChange({ template: v.name, language: v.language, params: v.name ? v.params : ["{{recipient.first_name}}"], header: v.header, urlButtons: v.urlButtons })}
                disabled={disabled}
                merge
                manageHref={`/s/${subAccountId}/conversations/templates`}
                idPrefix={`${s.id}-wa`}
              />
              {s.template ? (
                <p className="text-xs text-muted">
                  Fill the variables with fields such as {"{{recipient.first_name}}"} (the team member), {"{{contact.name}}"}, {"{{appointment.start_time}}"} or {"{{lead.details}}"} (all the lead&apos;s details in one line). {"{{lead.link}}"} opens the contact.
                </p>
              ) : (
                <Warning>No template is picked yet, so only people who wrote to your number in the last 24 hours would get this.</Warning>
              )}
            </>
          ) : (
            <Warning>People who haven&apos;t written to your number in the last 24 hours are skipped, and the run&apos;s log says so.</Warning>
          )}
        </div>
      ) : null}
      {selfNow.length ? (
        <Warning>
          {selfNow.join(", ")} {selfNow.length === 1 ? "is" : "are"} the same as the number this sends from. A message from a number to itself may not ring: pick another number to send from.
        </Warning>
      ) : null}
      {selfMaybe.length ? (
        <Warning>
          {selfMaybe.join(", ")} {selfMaybe.length === 1 ? "has" : "have"} the same number this sends from. When they&apos;re {roles}, the message goes from that number to itself and may not ring: pick another number to send from.
        </Warning>
      ) : null}
      {noPhone.length ? <Warning>{noPhone.join(", ")}: no phone number saved, so no WhatsApp. Add it next to their name above.</Warning> : null}
      {noPhoneMaybe.length ? (
        <p className="text-xs text-muted">
          No phone number saved yet for {noPhoneMaybe.slice(0, 5).join(", ")}
          {noPhoneMaybe.length > 5 ? ` and ${noPhoneMaybe.length - 5} more` : ""}. They get no WhatsApp when they&apos;re {roles}.{" "}
          <a href={`/s/${subAccountId}/team`} className="text-brand hover:underline">
            Add numbers on Team
          </a>
        </p>
      ) : null}
      <p className="text-xs text-muted">Only your team gets these: they never appear in Conversations and never create a contact.</p>
    </fieldset>
  );
}
