"use client";

import { CUSTOM_EVENT_NAME, isStandardMetaEvent, standardLookalike, STANDARD_META_EVENTS } from "@asr/core/meta-event-schema";
import { useState } from "react";
import { Input, Label, Select } from "@/components/ui";

/**
 * One Meta event: any of Meta's standard events, or a custom name (sent the same way, to the Pixel and
 * the Conversions API). Used by the "Send Meta event" step, a form's Meta event and button clicks, so
 * every picker offers the same list. `noneLabel` adds an empty choice ("Not tracked").
 */
export function MetaEventPicker({
  id,
  label = "Event",
  value,
  onChange,
  disabled = false,
  noneLabel,
  className = "w-56",
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (name: string) => void;
  disabled?: boolean;
  noneLabel?: string;
  className?: string;
}) {
  const [custom, setCustom] = useState(value !== "" && !isStandardMetaEvent(value));
  const lookalike = custom ? standardLookalike(value) : null;
  const choice = custom ? "__custom" : value;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor={id}>{label}</Label>
          <Select
            id={id}
            value={choice}
            disabled={disabled}
            className={className}
            onChange={(e) => {
              const v = e.target.value;
              setCustom(v === "__custom");
              onChange(v === "__custom" ? "" : v);
            }}
          >
            {noneLabel !== undefined ? <option value="">{noneLabel}</option> : null}
            {STANDARD_META_EVENTS.map((ev) => (
              <option key={ev} value={ev}>
                {ev}
              </option>
            ))}
            <option value="__custom">Custom event…</option>
          </Select>
        </div>
        {custom ? (
          <div className={className}>
            <Label htmlFor={`${id}-name`} hint="letters, digits, _">
              Custom event name
            </Label>
            <Input id={`${id}-name`} value={value} maxLength={40} disabled={disabled} placeholder="Webinar_Attended" onChange={(e) => onChange(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} />
          </div>
        ) : null}
      </div>
      {custom && value && !CUSTOM_EVENT_NAME.test(value) ? <p className="text-xs text-red-600">Start with a letter; letters, numbers and _ only (up to 40).</p> : null}
      {lookalike ? (
        <p className="text-xs text-amber-700">
          “{value}” looks like the standard event <strong>{lookalike}</strong>. Meta treats custom names as separate events, so pick {lookalike} from the list to have it count for ads
          optimised for it.{" "}
          <button type="button" className="font-medium underline" disabled={disabled} onClick={() => (setCustom(false), onChange(lookalike))}>
            Use {lookalike}
          </button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The name an automatic event is sent with (Tracking tab, per switch), for a plain form: the choice
 * goes in a hidden `autoName.<default>` input. The default itself is saved as no rename.
 */
export function AutoEventNameField({ defaultName, initial, disabled = false }: { defaultName: string; initial?: string; disabled?: boolean }) {
  const [value, setValue] = useState(initial || defaultName);
  return (
    <div className="ml-6">
      <input type="hidden" name={`autoName.${defaultName}`} value={value === defaultName ? "" : value} />
      <MetaEventPicker id={`autoName-${defaultName}`} label={`Send ${defaultName} as`} value={value} onChange={setValue} disabled={disabled} className="w-52" />
    </div>
  );
}
