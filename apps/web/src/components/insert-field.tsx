"use client";

import { Braces } from "lucide-react";
import type { RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";

export type MergeField = { tag: string; label: string };
export type MergeFieldGroup = { label: string; fields: MergeField[] };

type Opt = { id: string; name: string };

/**
 * The merge fields an automation's messages can use, grouped for the "Insert field" menu. The tags are the ones the
 * runner fills (packages/core/src/automations.ts: mergeContext, appointmentMergeFields).
 */
export function automationMergeFields({ contactFields = [], customValues = [] }: { contactFields?: Opt[]; customValues?: Opt[] } = {}): MergeFieldGroup[] {
  return [
    {
      label: "Contact",
      fields: [
        { tag: "{{contact.first_name | there}}", label: "First name" },
        { tag: "{{contact.last_name}}", label: "Last name" },
        { tag: "{{contact.name}}", label: "Full name" },
        { tag: "{{contact.email}}", label: "Email" },
        { tag: "{{contact.phone}}", label: "Phone" },
        { tag: "{{contact.company_name}}", label: "Company" },
        ...contactFields.map((f) => ({ tag: `{{contact.${f.id}}}`, label: f.name })),
      ],
    },
    {
      label: "Booking (their next appointment)",
      fields: [
        { tag: "{{appointment.start_time}}", label: "Date and time" },
        { tag: "{{appointment.date}}", label: "Date" },
        { tag: "{{appointment.time}}", label: "Time" },
        { tag: "{{appointment.meeting_link}}", label: "Meet / Zoom link" },
        { tag: "{{appointment.meeting_location}}", label: "Meeting link or location" },
        { tag: "{{appointment.calendar_name}}", label: "Calendar name" },
        { tag: "{{appointment.host_name}}", label: "Who they're meeting" },
        { tag: "{{appointment.cancel_reason}}", label: "Cancel reason" },
      ],
    },
    {
      label: "Form",
      fields: [
        { tag: "{{form.name}}", label: "Form name" },
        { tag: "{{form.answers}}", label: "Their answers" },
        { tag: "{{form.ai_result}}", label: "AI answer check result" },
        { tag: "{{form.ai_reasons}}", label: "Why the AI turned them down" },
      ],
    },
    {
      label: "Business",
      fields: [
        { tag: "{{location.name}}", label: "Business name" },
        ...customValues.map((v) => ({ tag: `{{custom_values.${v.id}}}`, label: v.name })),
      ],
    },
    {
      label: "Today",
      fields: [
        { tag: "{{right_now.date}}", label: "Today's date" },
        { tag: "{{right_now.day_of_week}}", label: "Day of the week" },
      ],
    },
  ];
}

/** What only "Notify team" fills: the team member it goes to, and the lead in one go. */
export const notifyTeamMergeFields: MergeFieldGroup[] = [
  {
    label: "Team member it goes to",
    fields: [
      { tag: "{{recipient.first_name | there}}", label: "Their first name" },
      { tag: "{{recipient.name}}", label: "Their full name" },
    ],
  },
  {
    label: "The lead",
    fields: [
      { tag: "{{lead.details}}", label: "All their details" },
      { tag: "{{lead.link}}", label: "Link to open the contact" },
      { tag: "{{form.answers}}", label: "Their latest form answers" },
    ],
  },
];

type TextField = HTMLInputElement | HTMLTextAreaElement;

/**
 * Puts `text` where the cursor is in a text box (replacing a selection), the way typing would: React sees an input
 * event, so a controlled box's onChange runs as usual.
 */
export function insertAtCursor(el: TextField, text: string) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const next = el.value.slice(0, start) + text + el.value.slice(end);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  const at = start + text.length;
  requestAnimationFrame(() => el.setSelectionRange(at, at));
}

const isTextField = (el: Element | null): el is TextField =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ["text", "url", "search", ""].includes(el.type));

/** Remembers the last text box focused inside a container (for menus that insert into "where you were typing"). */
export function rememberTextField(ref: RefObject<TextField | null>) {
  return (e: React.FocusEvent) => {
    // Not the boxes of a window opened from here (React passes their events up too).
    if (isTextField(e.target) && e.currentTarget.contains(e.target)) ref.current = e.target;
  };
}

/**
 * "Insert field": a menu of merge fields that inserts the chosen one at the cursor of `target()` (a text box). With no
 * text box to put it in, the tag is copied instead.
 */
export function InsertFieldMenu({ groups, target, disabled, label = "Insert field" }: { groups: MergeFieldGroup[]; target: () => TextField | null | undefined; disabled?: boolean; label?: string }) {
  const pick = async (tag: string) => {
    const el = target();
    if (el && el.isConnected && !el.disabled) {
      // Let the menu close and hand focus back before typing into the box.
      requestAnimationFrame(() => insertAtCursor(el, tag));
      return;
    }
    try {
      await navigator.clipboard.writeText(tag);
      toast.success(`Copied ${tag}. Click in a text box and paste it.`);
    } catch {
      toast.error(`Click in a text box first, then pick the field (${tag}).`);
    }
  };
  return (
    <DropdownMenu
      align="start"
      className="max-w-80"
      trigger={
        <Button type="button" size="sm" variant="secondary" disabled={disabled}>
          <Braces /> {label}
        </Button>
      }
    >
      {groups
        .filter((g) => g.fields.length)
        .map((g, i) => (
          <div key={g.label}>
            {i > 0 ? <DropdownSeparator /> : null}
            <DropdownLabel>{g.label}</DropdownLabel>
            {g.fields.map((f) => (
              <DropdownItem key={f.tag} onSelect={() => void pick(f.tag)}>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                  <span className="truncate">{f.label}</span>
                  <code className="truncate text-[11px] text-muted">{f.tag.replace(/ \|.*\}\}$/, "}}")}</code>
                </span>
              </DropdownItem>
            ))}
          </div>
        ))}
    </DropdownMenu>
  );
}
