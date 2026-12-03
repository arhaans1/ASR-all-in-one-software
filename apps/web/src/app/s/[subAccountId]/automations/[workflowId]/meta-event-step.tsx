"use client";

import { AUTO_META_EVENTS, autoMetaEventForTrigger, defaultActionSource, isStandardMetaEvent, META_ACTION_SOURCES, META_IDENTITY_KEYS, standardLookalike, STANDARD_META_EVENTS, type MetaActionSource, type MetaIdentityKey } from "@asr/core/meta-event-schema";
import type { WorkflowStep } from "@asr/core/workflow-schema";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Input, Label, Select } from "@/components/ui";

type MetaStep = Extract<WorkflowStep, { type: "meta_event" }>;
export type DatasetOpt = { id: string; name: string; test: boolean; enabled: boolean; hasToken: boolean };
export type FunnelDataset = { funnelName: string; datasetId: string | null } | null;

const MAPPING_PLACEHOLDER: Record<MetaIdentityKey, string> = {
  em: "{{contact.email}}",
  ph: "{{contact.phone}}",
  fn: "{{contact.first_name}}",
  ln: "{{contact.last_name}}",
  ct: "{{contact.city}}",
  st: "{{contact.state}}",
  zp: "{{contact.pincode}}",
  country: "{{contact.country}}",
  external_id: "{{contact.id}}",
  fbc: "{{contact.fbc}}",
  fbp: "{{contact.fbp}}",
  fbclid: "{{contact.fbclid}}",
};

/** The "Send Meta event" step's settings. */
export function MetaEventEditor({ step: s, datasets, funnel, triggerType, disabled, onChange }: { step: MetaStep; datasets: DatasetOpt[]; funnel: FunnelDataset; triggerType: string; disabled: boolean; onChange: (p: Partial<MetaStep>) => void }) {
  const f = (id: string) => `${s.id}-${id}`;
  const [custom, setCustom] = useState(!isStandardMetaEvent(s.event));
  const funnelDs = funnel?.datasetId ? datasets.find((d) => d.id === funnel.datasetId) : undefined;
  const chosen = s.datasetId ? datasets.find((d) => d.id === s.datasetId) : funnelDs;
  const lookalike = custom ? standardLookalike(s.event) : null;
  const auto = defaultActionSource(triggerType);
  const mapped = (k: MetaIdentityKey) => Boolean(s.mapping[k]?.trim());
  const noBrowserIds = s.identity === "custom" && !mapped("fbc") && !mapped("fbp") && !mapped("fbclid");
  const overlap = autoMetaEventForTrigger(triggerType);
  const setRow = (i: number, patch: Partial<{ key: string; value: string }>) => onChange({ customData: s.customData.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  return (
    <div className="space-y-4 border-t border-line bg-surface-muted/50 px-5 py-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-60">
          <Label htmlFor={f("ds")}>Dataset</Label>
          <Select id={f("ds")} value={s.datasetId} disabled={disabled} onChange={(e) => onChange({ datasetId: e.target.value })}>
            {funnel ? <option value="">The funnel&apos;s dataset{funnelDs ? ` (${funnelDs.name})` : " (none chosen yet)"}</option> : <option value="">Choose…</option>}
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {!d.enabled ? " (off)" : !d.hasToken ? " (no token)" : ""}
              </option>
            ))}
          </Select>
        </div>
        {chosen?.test ? <Badge tone="warning">Test mode</Badge> : null}
      </div>
      {!s.datasetId && !funnel ? <p className="text-xs text-red-600">Choose a dataset: this automation isn&apos;t part of a funnel.</p> : null}
      {!s.datasetId && funnel && !funnelDs ? <p className="text-xs text-red-600">The funnel “{funnel.funnelName}” has no dataset yet. Pick one on its Tracking tab, or choose one here.</p> : null}
      {chosen?.test ? <p className="text-xs text-muted">This dataset has a test event code, so events go to Events Manager → Test events. Remove the code on the Tracking page when you&apos;re done testing.</p> : null}
      {overlap ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          Heads up: the app already sends &ldquo;{AUTO_META_EVENTS[overlap].label}&rdquo; automatically ({AUTO_META_EVENTS[overlap].events}) when the funnel or site has a dataset and that
          switch is on (funnel Tracking tab, or Pages → Tracking). With &ldquo;Event id from the trigger&rdquo; both use the same id: Meta counts one, and whichever comes second is skipped and
          shows as skipped in the Events log. Turn one of them off if you want only this step.
        </p>
      ) : null}
      {datasets.length === 0 ? <p className="text-xs text-muted">Add a dataset (pixel id and Conversions API token) under Pages → Tracking.</p> : null}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor={f("ev")}>Event</Label>
          <Select
            id={f("ev")}
            value={custom ? "__custom" : s.event}
            disabled={disabled}
            className="w-56"
            onChange={(e) => {
              if (e.target.value === "__custom") {
                setCustom(true);
                onChange({ event: "" });
              } else {
                setCustom(false);
                onChange({ event: e.target.value });
              }
            }}
          >
            {STANDARD_META_EVENTS.map((ev) => (
              <option key={ev} value={ev}>{ev}</option>
            ))}
            <option value="__custom">Custom event…</option>
          </Select>
        </div>
        {custom ? (
          <div className="w-56">
            <Label htmlFor={f("evn")} hint="letters, digits, _">Custom event name</Label>
            <Input id={f("evn")} value={s.event} maxLength={40} disabled={disabled} placeholder="Webinar_Attended" onChange={(e) => onChange({ event: e.target.value.trim() })} />
          </div>
        ) : null}
        <div>
          <Label htmlFor={f("src")}>Action source</Label>
          <Select id={f("src")} value={s.actionSource} disabled={disabled} className="w-60" onChange={(e) => onChange({ actionSource: e.target.value as MetaActionSource | "auto" })}>
            <option value="auto">Automatic ({META_ACTION_SOURCES[auto]} for this trigger)</option>
            {Object.entries(META_ACTION_SOURCES).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </Select>
        </div>
      </div>
      {lookalike ? (
        <p className="text-xs text-amber-700">
          “{s.event}” looks like the standard event <strong>{lookalike}</strong>. Meta treats custom names as separate events, so pick {lookalike} from the list to have it count for ads optimised for it.{" "}
          <button type="button" className="font-medium underline" disabled={disabled} onClick={() => (setCustom(false), onChange({ event: lookalike }))}>
            Use {lookalike}
          </button>
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-56">
          <Label htmlFor={f("val")} hint={s.event === "Purchase" ? "required" : "optional"}>Value</Label>
          <Input id={f("val")} value={s.value} disabled={disabled} placeholder={triggerType === "order_paid" ? "empty = the order amount" : "1999 or {{custom_values.price}}"} onChange={(e) => onChange({ value: e.target.value })} />
        </div>
        <div className="w-24">
          <Label htmlFor={f("cur")}>Currency</Label>
          <Input id={f("cur")} value={s.currency} maxLength={3} disabled={disabled} onChange={(e) => onChange({ currency: e.target.value.trim().toUpperCase() })} />
        </div>
      </div>
      {triggerType === "order_paid" ? <p className="text-xs text-muted">The order id is added as order_id automatically. Leave Value empty to send the amount paid in the order&apos;s currency.</p> : null}

      <div>
        <Label hint="optional; merge fields work in the values">Extra event details (custom_data)</Label>
        <div className="space-y-2">
          {s.customData.map((r, i) => (
            <div key={i} className="flex gap-2">
              <Input aria-label="Key" value={r.key} disabled={disabled} placeholder="content_name" className="w-48" onChange={(e) => setRow(i, { key: e.target.value.trim() })} />
              <Input aria-label="Value" value={r.value} disabled={disabled} placeholder="{{funnel.name}}" onChange={(e) => setRow(i, { value: e.target.value })} />
              <Button type="button" variant="ghost" size="sm" aria-label="Remove" disabled={disabled} onClick={() => onChange({ customData: s.customData.filter((_, j) => j !== i) })}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {s.customData.length < 20 ? (
            <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => onChange({ customData: [...s.customData, { key: "", value: "" }] })}>
              <Plus className="size-4" /> Add a detail
            </Button>
          ) : null}
        </div>
      </div>

      <div className="max-w-md">
        <Label htmlFor={f("eid")}>Event id (for deduplication)</Label>
        <Select id={f("eid")} value={s.eventIdFrom} disabled={disabled} onChange={(e) => onChange({ eventIdFrom: e.target.value as "trigger" | "workflow" })}>
          <option value="trigger">From the trigger (form submission or order), else unique to this run</option>
          <option value="workflow">Unique to this run</option>
        </Select>
        <p className="mt-1 text-xs text-muted">
          {s.eventIdFrom === "trigger"
            ? "Form submissions use the same event id as the browser, and payments the order id, so Meta counts the event once if the Pixel sends it too."
            : "The same run of this step always sends the same id (a retry is never counted twice)."}
        </p>
      </div>

      <div>
        <Label htmlFor={f("id")}>Customer information</Label>
        <Select id={f("id")} value={s.identity} disabled={disabled} className="max-w-md" onChange={(e) => onChange({ identity: e.target.value as "auto" | "custom" })}>
          <option value="auto">Automatic (recommended)</option>
          <option value="custom">Custom mapping</option>
        </Select>
        {s.identity === "auto" ? (
          <p className="mt-1 text-xs text-muted">
            Email, phone, name, city, state, PIN code and country from the contact; the contact id as external id; fbc, fbp, IP and browser from the tracking fields. Everything except IP, browser, fbc and fbp is hashed (SHA-256) before it leaves.
          </p>
        ) : (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {(Object.keys(META_IDENTITY_KEYS) as MetaIdentityKey[]).map((k) => (
              <div key={k}>
                <Label htmlFor={f(`m-${k}`)}>{META_IDENTITY_KEYS[k]}</Label>
                <Input id={f(`m-${k}`)} value={s.mapping[k] ?? ""} disabled={disabled} placeholder={MAPPING_PLACEHOLDER[k]} onChange={(e) => onChange({ mapping: { ...s.mapping, [k]: e.target.value } })} />
              </div>
            ))}
            <p className="text-xs text-muted sm:col-span-2">Empty fields are left out. IP and browser always come from the tracking fields.</p>
          </div>
        )}
        {noBrowserIds ? <p className="mt-1 text-xs text-amber-700">No fbc, fbp or fbclid is mapped, so Meta can&apos;t tie this event to an ad click. Map {"{{contact.fbc}}"} and {"{{contact.fbp}}"} if you can.</p> : null}
        {s.identity === "auto" && auto === "system_generated" ? (
          <p className="mt-1 text-xs text-amber-700">This trigger doesn&apos;t come from a page visit: fbc and fbp are only there if the contact visited a tracked page before. Events without an email, a phone, or IP and browser are skipped.</p>
        ) : null}
      </div>
    </div>
  );
}
