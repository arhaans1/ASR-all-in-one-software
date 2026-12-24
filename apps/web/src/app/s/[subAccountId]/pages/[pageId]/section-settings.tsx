"use client";

import { ymdInZone, zonedTimeToUtc } from "@asr/core/availability";
import { buttonEventOf, CODE_SECTION_MAX, VSL_BUTTON_HTML_MAX, VSL_UNLOCK_NOTE, EVERGREEN_MAX_MINUTES, evergreenMinutes, ICONS, POPUP_HREF, SOCIAL_NETWORK_KEYS, SOCIAL_NETWORKS, type ButtonEvent, type SectionTone, type SocialNetwork, type StoredSection } from "@asr/core/page-schema";
import { Plus, Trash2 } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatWatchDelay, parseWatchDelay, watchDelayInput } from "@asr/core/funnel-settings";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { MediaPicker } from "@/components/media-picker";
import { ClickActionField, CreateInPlace } from "@/components/page-embeds";
import { MetaEventPicker } from "@/components/tracking/meta-event-picker";
import { VideoLinkCheck } from "@/components/video/video-link-check";
import { VSL_VIDEO_SOURCES, VslVideoHint } from "@/components/video/vsl-video-hint";

type Obj = Record<string, unknown>;

const LABELS: Record<string, string> = {
  ctaHref: "Button link",
  secondaryCtaHref: "Second button link",
  secondaryCtaLabel: "Second button text",
  imageUrl: "Image link (https://…)",
  align: "Layout",
  icon: "Icon",
  highlighted: "Highlight this plan",
  alt: "Image description (for accessibility)",
  eyebrow: "Small line above heading",
  subheading: "Subheading",
  heading: "Heading",
  role: "Role / company",
  period: "Period",
  caption: "Caption",
  href: "Link",
  sticky: "Stay at the top while scrolling",
  bio: "Short bio",
  network: "Network",
  autoplay: "Move to the next picture every 5 seconds",
};

/** Fields that are easier to edit in a form than by clicking on the page. */
const FORM_ONLY = new Set(["ctaHref", "secondaryCtaHref", "imageUrl", "align", "icon", "highlighted", "alt", "href", "network"]);
/** Optional texts that can be switched on/off here. */
const OPTIONAL_TEXT = new Set(["eyebrow", "subheading", "secondaryCtaLabel", "role", "period", "caption", "heading", "bio"]);

/** Which section, and which list item in it, the fields being edited belong to (a button's "When clicked" needs it). */
const FieldPlace = createContext<{ sectionId: string; prefix: string }>({ sectionId: "", prefix: "" });

function PlaceIn({ prefix, children }: { prefix: string; children: ReactNode }) {
  const place = useContext(FieldPlace);
  return <FieldPlace.Provider value={{ ...place, prefix: place.prefix + prefix }}>{children}</FieldPlace.Provider>;
}

function FieldEditor({ name, value, onChange, nullable }: { name: string; value: unknown; onChange: (v: unknown) => void; nullable: boolean }) {
  const label = LABELS[name] ?? name;
  const place = useContext(FieldPlace);
  if (name === "align") {
    return (
      <div>
        <Label>{label}</Label>
        <Select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="center">Centred</option>
          <option value="left">Text left, image right</option>
        </Select>
      </div>
    );
  }
  if (name === "icon") {
    return (
      <div>
        <Label>{label}</Label>
        <Select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {ICONS.map((i) => (
            <option key={i} value={i}>
              {i}
            </option>
          ))}
        </Select>
      </div>
    );
  }
  if (name === "network") {
    return (
      <div>
        <Label>{label}</Label>
        <Select aria-label={label} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {SOCIAL_NETWORK_KEYS.map((n) => (
            <option key={n} value={n}>
              {SOCIAL_NETWORKS[n].label}
            </option>
          ))}
        </Select>
      </div>
    );
  }
  if (typeof value === "boolean") {
    return (
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-brand" />
        {label}
      </label>
    );
  }
  if (nullable && value === null) {
    return (
      <button type="button" onClick={() => onChange("")} className="text-left text-sm font-medium text-brand hover:underline">
        + Add {label.toLowerCase()}
      </button>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        {nullable ? (
          <button type="button" onClick={() => onChange(null)} className="text-xs text-muted hover:text-danger">
            Remove
          </button>
        ) : null}
      </div>
      {name === "imageUrl" ? (
        <div className="flex items-center gap-1">
          <Input aria-label={label} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
          <MediaPicker onPick={(url) => onChange(url)} />
        </div>
      ) : name.endsWith("Href") && place.sectionId ? (
        <ClickActionField bare label={label} value={String(value ?? "")} onChange={(v) => onChange(v)} sectionId={place.sectionId} path={place.prefix + name} />
      ) : (
        <Input aria-label={label} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
      )}
      {name === "href" || (name.endsWith("Href") && !place.sectionId) ? <LibraryLinkPicker className="mt-1.5" onLink={(url) => onChange(url)} label="Link to a Library file" /> : null}
      {name.endsWith("Href") && !place.sectionId ? <p className="mt-1 text-xs text-muted">Use {POPUP_HREF} to open the page&apos;s popup form.</p> : null}
    </div>
  );
}

const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

/** "YYYY-MM-DDTHH:mm" of an instant in a time zone (for a datetime-local input). */
function localInZone(iso: string, tz: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${ymdInZone(d, tz)}T${time}`;
}

function DateTimeInZone({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  const [tz, setTz] = useState("Asia/Kolkata");
  const id = useId();
  return (
    <div>
      <Label htmlFor={id}>Ends at</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          type="datetime-local"
          value={localInZone(value, tz)}
          onChange={(e) => {
            const [ymd, hhmm] = e.target.value.split("T");
            if (ymd && hhmm) onChange(zonedTimeToUtc(ymd, hhmm, tz).toISOString());
          }}
        />
        <Select aria-label="Time zone" value={tz} onChange={(e) => setTz(e.target.value)} className="w-auto">
          {ZONES.map((z) => (
            <option key={z} value={z}>
              {z.replace("_", " ")}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

/** A countdown's end: a date and time, or a set time from each visitor's first visit (evergreen). */
function CountdownEnd({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  const minutes = evergreenMinutes(value);
  const evergreen = minutes !== null || value.startsWith("evergreen:");
  const total = minutes ?? 0;
  const setLength = (h: number, m: number) => {
    const n = Math.min(EVERGREEN_MAX_MINUTES, Math.max(1, Math.round(h) * 60 + Math.round(m)));
    onChange(`evergreen:${Number.isFinite(n) ? n : 60}`);
  };
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={`${id}-mode`}>Counts down to</Label>
        <Select
          id={`${id}-mode`}
          value={evergreen ? "evergreen" : "date"}
          onChange={(e) => onChange(e.target.value === "evergreen" ? "evergreen:1440" : new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000).toISOString())}
        >
          <option value="date">A date and time</option>
          <option value="evergreen">A set time from each visitor&apos;s first visit</option>
        </Select>
      </div>
      {evergreen ? (
        <div className="flex gap-3" data-evergreen>
          <div className="flex-1">
            <Label htmlFor={`${id}-h`}>Hours</Label>
            <Input id={`${id}-h`} type="number" min={0} max={720} value={Math.floor(total / 60)} onChange={(e) => setLength(Number(e.target.value) || 0, total % 60)} />
          </div>
          <div className="flex-1">
            <Label htmlFor={`${id}-m`}>Minutes</Label>
            <Input id={`${id}-m`} type="number" min={0} max={59} value={total % 60} onChange={(e) => setLength(Math.floor(total / 60), Number(e.target.value) || 0)} />
          </div>
        </div>
      ) : (
        <DateTimeInZone value={value} onChange={onChange} />
      )}
      {evergreen ? <p className="text-xs text-muted">Each visitor gets their own timer, starting the first time they open the page (kept in their browser, up to 30 days).</p> : null}
    </div>
  );
}

function OptionalButton({ label, href, onLabel, onHref }: { label: string | null; href: string; onLabel: (v: string | null) => void; onHref: (v: string) => void }) {
  if (label === null) {
    return (
      <button type="button" onClick={() => onLabel("Continue")} className="text-left text-sm font-medium text-brand hover:underline">
        + Add a button
      </button>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <div className="flex items-center justify-between">
        <Label>Button text</Label>
        <button type="button" onClick={() => onLabel(null)} className="text-xs text-muted hover:text-danger">
          Remove button
        </button>
      </div>
      <Input value={label} onChange={(e) => onLabel(e.target.value)} />
      <FieldEditor name="ctaHref" value={href} nullable={false} onChange={(v) => onHref(String(v))} />
    </div>
  );
}

function fieldsOf(obj: Obj, onChange: (key: string, v: unknown) => void) {
  return Object.entries(obj)
    .filter(([k, v]) => k !== "id" && k !== "type" && !Array.isArray(v) && (FORM_ONLY.has(k) || OPTIONAL_TEXT.has(k) || typeof v === "boolean"))
    .map(([k, v]) => <FieldEditor key={k} name={k} value={v} nullable={OPTIONAL_TEXT.has(k) || k === "imageUrl" || k === "secondaryCtaHref"} onChange={(nv) => onChange(k, nv)} />);
}

/** The button link is edited with its button (video, countdown). */
const withoutLink = ({ ctaHref: _, ...rest }: Obj) => rest;
/** The border and glow have their own fields (VideoFrameSettings). */
const withoutFrame = ({ border: _b, glow: _g, borderColor: _c, borderWidth: _w, ...rest }: Obj) => rest;

const FRAME_HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * A video's border and glow (docs/FUNNELS.md "Video border and glow"): off unless turned on; the colour is the page's
 * brand colour (and follows it) until one is picked; the border is 2 px unless set.
 */
function VideoFrameSettings({ section, set }: { section: { border?: boolean; glow?: boolean; borderColor?: string | null; borderWidth?: number }; set: (key: string, value: unknown) => void }) {
  const own = typeof section.borderColor === "string" && FRAME_HEX.test(section.borderColor) ? section.borderColor : null;
  const id = useId();
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={section.border === true} onChange={(e) => set("border", e.target.checked || undefined)} className="size-4 accent-brand" />
        Border around the video
      </label>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={section.glow === true} onChange={(e) => set("glow", e.target.checked || undefined)} className="size-4 accent-brand" />
        Glow around the video
      </label>
      {section.border === true || section.glow === true ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-c`}>Colour</Label>
            <div className="flex items-center gap-2">
              <input id={`${id}-c`} type="color" aria-label="Border and glow colour" value={own ?? "#2563eb"} onChange={(e) => set("borderColor", e.target.value)} className="h-9 w-10 shrink-0 cursor-pointer rounded border border-line bg-transparent" />
              {own ? (
                <button type="button" className="text-xs text-brand underline" onClick={() => set("borderColor", undefined)}>
                  Use the brand colour
                </button>
              ) : (
                <span className="text-xs text-muted">The page&apos;s brand colour</span>
              )}
            </div>
          </div>
          {section.border === true ? (
            <div>
              <Label htmlFor={`${id}-w`}>Border thickness (px)</Label>
              <Input id={`${id}-w`} type="number" min={1} max={12} value={section.borderWidth ?? ""} placeholder="2" onChange={(e) => set("borderWidth", e.target.value === "" ? undefined : Math.max(1, Math.min(12, Math.round(Number(e.target.value)) || 2)))} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The section's buttons that can carry a Meta event: key (as the renderer names it) → what the person sees. */
export function sectionButtons(section: StoredSection): { key: string; label: string }[] {
  const s = section as unknown as Obj;
  const out: { key: string; label: string }[] = [];
  const add = (key: string, label: unknown) => {
    if (typeof label === "string" && label.trim()) out.push({ key, label: label.trim() });
  };
  add("ctaLabel", s.ctaLabel);
  add("secondaryCtaLabel", s.secondaryCtaLabel);
  if (section.type === "pricing") section.plans.forEach((p, i) => add(`plans.${i}.ctaLabel`, p.ctaLabel ? `${p.name}: ${p.ctaLabel}` : null));
  return out;
}

function ButtonEvents({ section, onChange }: { section: StoredSection; onChange: (s: StoredSection) => void }) {
  const buttons = sectionButtons(section);
  if (!buttons.length) return null;
  const events = section.events ?? {};
  const set = (key: string, patch: { name?: string; value?: string; currency?: string }) => {
    const cur = buttonEventOf(events[key]) ?? { name: "" };
    const name = patch.name ?? cur.name;
    const value = patch.value !== undefined ? patch.value : cur.value !== undefined ? String(cur.value) : "";
    const currency = patch.currency ?? cur.currency ?? "INR";
    const next: Record<string, ButtonEvent> = { ...events };
    // Kept as typed while it's being edited; the save drops anything invalid.
    if (!name) delete next[key];
    else next[key] = value.trim() ? ({ name, value: value as unknown as number, currency } as ButtonEvent) : name;
    onChange({ ...section, events: Object.keys(next).length ? next : undefined });
  };
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <div>
        <p className="text-sm font-semibold text-ink">Track click as Meta event</p>
        <p className="mt-0.5 text-xs text-muted">
          Optional. A click sends this event to the Meta Pixel and the Conversions API with the same event id (published pages with a Meta dataset): any standard event such as
          Contact or AddToCart, or a custom name like BookCallClick. Add a value for events that are worth money.
        </p>
      </div>
      {buttons.map((b) => {
        const stored = events[b.key];
        const e = buttonEventOf(stored);
        const name = typeof stored === "string" ? stored : (stored?.name ?? "");
        const rawValue = stored && typeof stored === "object" && stored.value !== undefined ? String(stored.value) : "";
        return (
          <div key={b.key} className="space-y-2">
            <MetaEventPicker id={`btn-ev-${section.id}-${b.key}`} label={b.label} value={name} noneLabel="Not tracked" onChange={(n) => set(b.key, { name: n })} className="w-48" />
            {name ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-32">
                  <Label htmlFor={`btn-val-${section.id}-${b.key}`} hint="optional">
                    Value
                  </Label>
                  <Input id={`btn-val-${section.id}-${b.key}`} inputMode="decimal" value={rawValue} placeholder="1999" onChange={(ev) => set(b.key, { value: ev.target.value })} />
                </div>
                <div className="w-20">
                  <Label htmlFor={`btn-cur-${section.id}-${b.key}`}>Currency</Label>
                  <Input id={`btn-cur-${section.id}-${b.key}`} maxLength={3} value={(stored && typeof stored === "object" ? stored.currency : undefined) ?? "INR"} onChange={(ev) => set(b.key, { currency: ev.target.value.toUpperCase() })} />
                </div>
                {rawValue && e?.value === undefined ? <p className="text-xs text-danger">Use a number, like 1999.</p> : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Links, images, layout, list items and button events for one section. Text itself is edited on the page. */
/** A funnel's watch page: the funnel's "Book your call" delay, edited here and saved to the funnel. Save returns an error. */
type BookDelayProp = { funnelName: string; minutes: number; save: (minutes: number) => Promise<string | null> } | null;

export function SectionSettings(props: {
  section: StoredSection;
  onChange: (s: StoredSection) => void;
  formOptions: { id: string; name: string }[];
  calendarOptions: { id: string; name: string }[];
  productOptions?: { id: string; name: string }[];
  bookDelay?: BookDelayProp;
}) {
  const { section, onChange } = props;
  return (
    <div className="space-y-5">
      <FieldPlace.Provider value={{ sectionId: section.id, prefix: "" }}>
        <SectionFields {...props} />
      </FieldPlace.Provider>
      <ButtonEvents section={section} onChange={onChange} />
      <div>
        <Label htmlFor={`tone-${section.id}`}>Background</Label>
        <Select
          id={`tone-${section.id}`}
          value={section.tone ?? "none"}
          onChange={(e) => {
            const { tone: _t, ...rest } = section;
            const v = e.target.value as SectionTone | "none";
            onChange((v === "none" ? rest : { ...rest, tone: v }) as StoredSection);
          }}
        >
          <option value="none">The page&apos;s</option>
          <option value="soft">Light tint of the brand colour</option>
          <option value="brand">Brand colour</option>
          <option value="dark">Dark</option>
          <option value="light">White</option>
        </Select>
      </div>
      <div>
        <Label htmlFor={`show-on-${section.id}`}>Show on</Label>
        <Select
          id={`show-on-${section.id}`}
          value={section.hideOn ?? "all"}
          onChange={(e) => {
            const { hideOn: _h, ...rest } = section;
            const v = e.target.value;
            onChange((v === "mobile" || v === "desktop" ? { ...rest, hideOn: v } : rest) as StoredSection);
          }}
        >
          <option value="all">Phones and computers</option>
          <option value="desktop">Phones only</option>
          <option value="mobile">Computers only</option>
        </Select>
      </div>
      {section.type === "vsl_watch" ? null : (
        <div>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={section.hideUntilVideoUnlocks === true}
              onChange={(e) => {
                const { hideUntilVideoUnlocks: _g, ...rest } = section;
                onChange((e.target.checked ? { ...rest, hideUntilVideoUnlocks: true } : rest) as StoredSection);
              }}
              className="size-4 accent-brand"
            />
            Hide until video unlocks
          </label>
          <p className="mt-1 text-xs text-muted">
            On a page with a locked video (paid VSL), this section isn&apos;t sent to the visitor until they&apos;ve watched enough to unlock the video&apos;s button; then it appears in place, without a reload. Returning buyers see it straight away.
          </p>
        </div>
      )}
    </div>
  );
}

function SectionFields({
  section,
  onChange,
  formOptions,
  calendarOptions,
  productOptions = [],
  bookDelay = null,
}: {
  section: StoredSection;
  onChange: (s: StoredSection) => void;
  formOptions: { id: string; name: string }[];
  calendarOptions: { id: string; name: string }[];
  productOptions?: { id: string; name: string }[];
  bookDelay?: BookDelayProp;
}) {
  const s = section as unknown as Obj;
  const set = (key: string, value: unknown) => onChange({ ...s, [key]: value } as unknown as StoredSection);
  if (section.type === "booking") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Calendar</Label>
          <Select value={section.calendarId ?? ""} onChange={(e) => set("calendarId", e.target.value || null)}>
            <option value="">Choose a calendar…</option>
            {calendarOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-muted">Visitors see open times from this calendar and can book right on the page.</p>
          <CreateInPlace kind="calendar" sectionId={section.id} currentId={section.calendarId} />
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  if (section.type === "checkout") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor="checkout-product">Product</Label>
          <Select id="checkout-product" value={section.productId ?? ""} onChange={(e) => set("productId", e.target.value || null)}>
            <option value="">Choose a product…</option>
            {productOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-muted">
            Visitors fill in their details and pay right on the page, with the product&apos;s order bump, coupons and GST; its upsells follow
            the payment. If a product you just created doesn&apos;t show in the editor yet, reload the page.
          </p>
          <CreateInPlace kind="order" sectionId={section.id} productId={section.productId} />
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  if (section.type === "form") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Form</Label>
          <Select value={section.formId ?? ""} onChange={(e) => set("formId", e.target.value || null)}>
            <option value="">Choose a form…</option>
            {formOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-muted">Create and edit forms under Forms. Changes to a form show on every page that uses it.</p>
          <CreateInPlace kind="form" sectionId={section.id} currentId={section.formId} />
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  if (section.type === "code") {
    return (
      <div className="space-y-3">
        <div>
          <Label>HTML, CSS and JavaScript</Label>
          <Textarea value={section.html} onChange={(e) => set("html", e.target.value.slice(0, CODE_SECTION_MAX))} rows={18} spellCheck={false} className="font-mono text-xs" />
        </div>
        <p className="text-xs text-muted">
          Runs in its own sandboxed frame, as tall as its content. Custom forms (<code>data-asr-form</code>) and pop-up buttons (<code>data-asr-popup</code>) work here with the page&apos;s tracking: see Custom pages in the docs.
          {formOptions.length ? ` Your form ids: ${formOptions.slice(0, 5).map((f) => `${f.name} = ${f.id}`).join("; ")}.` : ""}
        </p>
      </div>
    );
  }
  if (section.type === "video") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Video link</Label>
          <div className="flex items-center gap-1">
            <Input aria-label="Video link" value={section.videoUrl} onChange={(e) => set("videoUrl", e.target.value)} placeholder="https://youtu.be/…" />
            <MediaPicker kind="video" onPick={(url) => set("videoUrl", url)} />
          </div>
          <p className="mt-1 text-xs text-muted">YouTube (unlisted works and stays private to people with the page), Vimeo, Loom, Google Drive, an .mp4 link or a video from the Library.</p>
          <VideoLinkCheck url={section.videoUrl} />
        </div>
        <OptionalButton label={section.ctaLabel} href={section.ctaHref} onLabel={(v) => set("ctaLabel", v)} onHref={(v) => set("ctaHref", v)} />
        {section.ctaLabel !== null ? (
          <div>
            <Label>Show the button after (seconds of video)</Label>
            <Input type="number" min={0} max={36000} value={section.ctaDelaySeconds} onChange={(e) => set("ctaDelaySeconds", Math.max(0, Math.min(36000, Number(e.target.value) || 0)))} />
            <p className="mt-1 text-xs text-muted">0 shows it straight away. For YouTube this counts video time; for other players, time on the page.</p>
          </div>
        ) : null}
        <VideoFrameSettings section={section} set={set} />
        {fieldsOf(withoutFrame(withoutLink(s)), set)}
      </div>
    );
  }
  if (section.type === "vsl_watch") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Video link</Label>
          <div className="flex items-center gap-1">
            <Input aria-label="Video link" value={section.videoUrl} onChange={(e) => set("videoUrl", e.target.value)} placeholder="{{funnel.video_url}} or https://youtu.be/…" />
            <MediaPicker kind="video" onPick={(url) => set("videoUrl", url)} />
          </div>
          <p className="mt-1 text-xs text-muted">{VSL_VIDEO_SOURCES} {"{{funnel.video_url}}"} uses the funnel settings. Only buyers can play it: no seeking or speed change, and it pauses when they leave the tab.</p>
          <VslVideoHint url={section.videoUrl} />
        </div>
        {bookDelay ? (
          <FunnelBookDelay delay={bookDelay} />
        ) : (
        <div>
          <Label>Show the button after (minutes watched)</Label>
          <Input
            type="number"
            min={0}
            max={600}
            value={section.unlockMinutes ?? ""}
            placeholder="Funnel setting"
            step="any"
            onChange={(e) => set("unlockMinutes", e.target.value === "" ? null : Math.round(Math.max(0, Math.min(600, Number(e.target.value) || 0)) * 60) / 60)}
          />
          <p className="mt-1 text-xs text-muted">0.5 is 30 seconds.  Counts time actually watched, and remembers where they got to.</p>
        </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>Button text</Label>
            <Input value={section.ctaLabel} maxLength={80} onChange={(e) => set("ctaLabel", e.target.value)} />
          </div>
          <div>
            <Label>Button link</Label>
            <Input value={section.ctaHref} onChange={(e) => set("ctaHref", e.target.value)} placeholder="/p/…/book" />
            <LibraryLinkPicker className="mt-1.5" onLink={(url) => set("ctaHref", url)} label="Link to a Library file" />
          </div>
        </div>
        <div>
          <Label htmlFor={`vsl-own-${section.id}`} hint="optional">
            Your own button (HTML and CSS)
          </Label>
          <textarea
            id={`vsl-own-${section.id}`}
            rows={5}
            maxLength={VSL_BUTTON_HTML_MAX}
            value={section.unlockButtonHtml ?? ""}
            onChange={(e) => set("unlockButtonHtml", e.target.value.trim() ? e.target.value : undefined)}
            placeholder={'<a href="{href}" class="book">Book my free call</a>\n<style>.book{display:inline-block;padding:16px 32px;border-radius:999px;background:#16a34a;color:#fff;font:700 18px system-ui;text-decoration:none}</style>'}
            className="w-full rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-brand"
          />
          <p className="mt-1 text-xs text-muted">
            Shown instead of the button above once the video unlocks. Put <code>{"{href}"}</code> where the link goes (<code>{'<a href="{href}">'}</code>): it becomes the buyer&apos;s booking link, on the funnel&apos;s own domain, with their details filled in, opening in the same tab. Its CSS stays inside the button and the page&apos;s can&apos;t change it. Scripts don&apos;t run. Leave it empty (or without {"{href}"}) for the default button.
          </p>
        </div>
        <div>
          <Label>Tag added when the button unlocks</Label>
          <Input value={section.unlockTag ?? ""} maxLength={50} onChange={(e) => set("unlockTag", e.target.value.trim() ? e.target.value : null)} placeholder="e.g. fn-pvsl-watched" />
          <p className="mt-1 text-xs text-muted">Starts &ldquo;Tag added&rdquo; automations, e.g. the funnel&apos;s &ldquo;Book your call&rdquo; reminders.</p>
        </div>
        <div>
          <Label>Message for people without access</Label>
          <Input value={section.lockedText ?? ""} maxLength={300} onChange={(e) => set("lockedText", e.target.value || null)} />
        </div>
        <div>
          <Label>Line under the video until the button appears</Label>
          {section.unlockNote === "" ? null : (
            <Input value={section.unlockNote ?? ""} maxLength={200} placeholder={VSL_UNLOCK_NOTE} onChange={(e) => set("unlockNote", e.target.value.trim() ? e.target.value : undefined)} />
          )}
          <label className="mt-2 flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={section.unlockNote === ""} onChange={(e) => set("unlockNote", e.target.checked ? "" : undefined)} className="size-4 accent-brand" />
            Hide this line
          </label>
          <p className="mt-1 text-xs text-muted">{"{time}"} is the time left. Empty shows the default. Custom CSS can style it as .asr-vsl-countdown.</p>
        </div>
        <VideoFrameSettings section={section} set={set} />
        {fieldsOf({ heading: section.heading, subheading: section.subheading }, set)}
      </div>
    );
  }
  if (section.type === "map") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`map-address-${section.id}`}>Address</Label>
          <Input id={`map-address-${section.id}`} value={section.address} maxLength={300} onChange={(e) => set("address", e.target.value)} placeholder="12 MG Road, Bengaluru 560001" />
          <p className="mt-1 text-xs text-muted">As you&apos;d type it into Google Maps: a street address or your business&apos;s name and city.</p>
        </div>
        <div>
          <Label htmlFor={`map-zoom-${section.id}`}>Zoom</Label>
          <Select id={`map-zoom-${section.id}`} value={String(section.zoom)} onChange={(e) => set("zoom", Number(e.target.value))}>
            <option value="12">City</option>
            <option value="15">Area</option>
            <option value="17">Street</option>
            {[12, 15, 17].includes(section.zoom) ? null : <option value={String(section.zoom)}>Custom ({section.zoom})</option>}
          </Select>
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  if (section.type === "reviews") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`reviews-limit-${section.id}`}>How many reviews</Label>
          <Input
            id={`reviews-limit-${section.id}`}
            type="number"
            min={1}
            max={24}
            value={section.limit}
            onChange={(e) => set("limit", Math.min(24, Math.max(1, Math.round(Number(e.target.value) || 1))))}
          />
        </div>
        <p className="text-sm text-muted">
          The newest reviews your team chose to show in Reputation (Show on website), each one allowed by the customer. The section stays hidden on the live page until there&apos;s one to show.
        </p>
      </div>
    );
  }
  if (section.type === "orderConfirmation") {
    return (
      <p className="text-sm text-muted">
        Put this on the thank-you page your checkout sends buyers to. After a payment it shows what they bought: the product, order bump, upsells, discount, GST and total.
        Type <code>{"{{first_name}}"}</code> in the heading for the buyer&apos;s first name. The editor shows a sample order; anyone who opens the page without paying sees nothing here.
      </p>
    );
  }
  if (section.type === "divider") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`divider-style-${section.id}`}>Show</Label>
          <Select id={`divider-style-${section.id}`} value={section.style} onChange={(e) => set("style", e.target.value)}>
            <option value="line">A line</option>
            <option value="dots">Three dots</option>
            <option value="space">Just space</option>
          </Select>
        </div>
        <div>
          <Label htmlFor={`divider-size-${section.id}`}>Space</Label>
          <Select id={`divider-size-${section.id}`} value={section.size} onChange={(e) => set("size", e.target.value)}>
            <option value="sm">Small</option>
            <option value="md">Medium</option>
            <option value="lg">Large</option>
          </Select>
        </div>
      </div>
    );
  }
  if (section.type === "progress") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`progress-label-${section.id}`}>Text</Label>
          <Input id={`progress-label-${section.id}`} value={section.label} maxLength={120} onChange={(e) => set("label", e.target.value)} />
        </div>
        <div>
          <Label htmlFor={`progress-pct-${section.id}`}>Filled (%)</Label>
          <Input
            id={`progress-pct-${section.id}`}
            type="number"
            min={0}
            max={100}
            value={section.percent}
            onChange={(e) => set("percent", Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))))}
          />
        </div>
      </div>
    );
  }
  if (section.type === "audio") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`audio-url-${section.id}`}>Audio file link (https://…)</Label>
          <Input id={`audio-url-${section.id}`} type="url" value={section.audioUrl} placeholder="https://…/episode.mp3" onChange={(e) => set("audioUrl", e.target.value.trim())} />
          <p className="mt-1 text-xs text-muted">An .mp3, .m4a, .ogg or .wav file anyone can open. Visitors play it on the page.</p>
        </div>
        {fieldsOf({ heading: section.heading }, set)}
      </div>
    );
  }
  if (section.type === "split") {
    const bullets = section.bullets;
    return (
      <div className="space-y-5">
        {fieldsOf({ heading: section.heading, imageUrl: section.imageUrl }, set)}
        <div>
          <Label htmlFor={`split-side-${section.id}`}>Picture on the</Label>
          <Select id={`split-side-${section.id}`} value={section.imageSide} onChange={(e) => set("imageSide", e.target.value)}>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </Select>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-ink">Ticked lines</p>
          {bullets.map((b, i) => (
            <div key={i} className="flex gap-2">
              <Input aria-label={`Line ${i + 1}`} value={b.text} maxLength={160} onChange={(e) => set("bullets", bullets.map((x, k) => (k === i ? { text: e.target.value } : x)))} />
              <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => set("bullets", bullets.filter((_, k) => k !== i))} className="rounded p-1 text-muted hover:text-danger">
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          {bullets.length < 8 ? (
            <button type="button" onClick={() => set("bullets", [...bullets, { text: "Another benefit" }])} className="text-sm font-medium text-brand hover:underline">
              + Add a line
            </button>
          ) : null}
        </div>
        <OptionalButton label={section.ctaLabel} href={section.ctaHref} onLabel={(v) => set("ctaLabel", v)} onHref={(v) => set("ctaHref", v)} />
      </div>
    );
  }
  if (section.type === "bar") {
    return (
      <div className="space-y-5">
        <div>
          <Label htmlFor={`bar-text-${section.id}`}>Text</Label>
          <Input id={`bar-text-${section.id}`} value={section.text} maxLength={200} onChange={(e) => set("text", e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input
            type="checkbox"
            checked={section.endsAt !== ""}
            onChange={(e) => set("endsAt", e.target.checked ? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000).toISOString() : "")}
            className="size-4 accent-brand"
          />
          Show a countdown
        </label>
        {section.endsAt !== "" ? <CountdownEnd value={section.endsAt} onChange={(v) => set("endsAt", v)} /> : null}
        <OptionalButton label={section.ctaLabel} href={section.ctaHref} onLabel={(v) => set("ctaLabel", v)} onHref={(v) => set("ctaHref", v)} />
        {fieldsOf(withoutLink(s), set)}
      </div>
    );
  }
  if (section.type === "countdown") {
    return (
      <div className="space-y-5">
        <CountdownEnd value={section.endsAt} onChange={(v) => set("endsAt", v)} />
        <div>
          <Label htmlFor={`expire-action-${section.id}`}>When time is up</Label>
          <Select id={`expire-action-${section.id}`} value={section.onExpire ?? "text"} onChange={(e) => set("onExpire", e.target.value)}>
            <option value="text">Show a message</option>
            <option value="hide">Hide this section</option>
            <option value="redirect">Go to another page</option>
          </Select>
        </div>
        {(section.onExpire ?? "text") === "redirect" ? (
          <div>
            <Label htmlFor={`expire-href-${section.id}`}>Page to go to</Label>
            <Input id={`expire-href-${section.id}`} placeholder="/offer-closed or https://…" value={section.expireHref ?? ""} onChange={(e) => set("expireHref", e.target.value)} />
            <p className="mt-1 text-xs text-muted">A page of this site (like /offer-closed) or a full https:// link. Visitors who open the page after the time is up go straight there.</p>
          </div>
        ) : (
          <div>
            <Label htmlFor={`expired-${section.id}`}>{section.onExpire === "hide" ? "Message in the editor" : "When time is up, show"}</Label>
            <Input id={`expired-${section.id}`} value={section.expiredText} onChange={(e) => set("expiredText", e.target.value)} />
          </div>
        )}
        <OptionalButton label={section.ctaLabel} href={section.ctaHref} onLabel={(v) => set("ctaLabel", v)} onHref={(v) => set("ctaHref", v)} />
        {fieldsOf(withoutLink(s), set)}
      </div>
    );
  }
  const lists = Object.entries(s).filter(([, v]) => Array.isArray(v)) as [string, Obj[]][];

  return (
    <div className="space-y-5">
      {fieldsOf(s, set)}
      {lists.map(([key, items]) => (
        <div key={key} className="space-y-3">
          <p className="text-sm font-semibold text-ink capitalize">{key}</p>
          {items.map((item, i) => (
            <div key={i} className="space-y-3 rounded-lg border border-line p-3">
              <div className="flex items-center justify-between text-xs font-medium text-muted">
                <span>
                  {(item.title ?? item.name ?? item.question ?? item.label ?? (item.network ? SOCIAL_NETWORKS[item.network as SocialNetwork]?.label : null) ?? (item.alt || `Item ${i + 1}`)) as string}
                </span>
                <button
                  type="button"
                  aria-label="Remove item"
                  disabled={items.length <= 1}
                  onClick={() => set(key, items.filter((_, k) => k !== i))}
                  className="rounded p-1 hover:bg-danger/10 hover:text-danger disabled:opacity-30"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              <PlaceIn prefix={`${key}.${i}.`}>{fieldsOf(item, (k, v) => set(key, items.map((it, n) => (n === i ? { ...it, [k]: v } : it))))}</PlaceIn>
              {Array.isArray(item.features) ? (
                <div className="space-y-2">
                  <Label>Plan features</Label>
                  {(item.features as string[]).map((f, k) => (
                    <div key={k} className="flex gap-2">
                      <Input
                        value={f}
                        onChange={(e) => set(key, items.map((it, n) => (n === i ? { ...it, features: (it.features as string[]).map((x, m) => (m === k ? e.target.value : x)) } : it)))}
                      />
                      <button
                        type="button"
                        aria-label="Remove feature"
                        onClick={() => set(key, items.map((it, n) => (n === i ? { ...it, features: (it.features as string[]).filter((_, m) => m !== k) } : it)))}
                        className="rounded p-1 text-muted hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => set(key, items.map((it, n) => (n === i ? { ...it, features: [...(it.features as string[]), "New feature"] } : it)))}
                    className="text-sm font-medium text-brand hover:underline"
                  >
                    + Add feature
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" onClick={() => set(key, [...items, structuredClone(items[items.length - 1] ?? {})])}>
            <Plus /> Add item
          </Button>
        </div>
      ))}
      <p className="text-xs text-muted">Tip: click any text on the page to change it.</p>
    </div>
  );
}

/**
 * The "Book your call" delay on a funnel's watch page (docs/FUNNELS.md "Paid VSL call booking"): one stored value, the
 * funnel's book_after_minutes, the same one MCP get/update_paid_vsl_funnel read and write. Saved to the funnel shortly
 * after typing (not with the page draft) and used by the live watch page straight away.
 */
function FunnelBookDelay({ delay }: { delay: NonNullable<BookDelayProp> }) {
  const id = useId();
  const [text, setText] = useState(() => watchDelayInput(delay.minutes));
  const [state, setState] = useState<"saved" | "editing" | "saving" | { error: string }>("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(delay);
  latest.current = delay;
  const saveNow = async (value: string) => {
    const minutes = parseWatchDelay(value);
    if (minutes === null) return setState({ error: "Use minutes (10 or 0.5) or m:ss (1:30), up to 600 minutes." });
    if (minutes === latest.current.minutes) return setState("saved");
    setState("saving");
    const error = await latest.current.save(minutes);
    setState(error ? { error } : "saved");
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const invalid = parseWatchDelay(text) === null;
  return (
    <div>
      <Label htmlFor={id}>Show the button after (time watched)</Label>
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        placeholder="10 or 0:30"
        aria-invalid={invalid}
        aria-describedby={`${id}-help`}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          setState("editing");
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void saveNow(v), 700);
        }}
        onBlur={() => {
          if (timer.current) clearTimeout(timer.current);
          timer.current = null;
          void saveNow(text);
        }}
      />
      <p id={`${id}-help`} className="mt-1 text-xs text-muted">
        Minutes (10, or 0.5 for 30 seconds) or m:ss (1:30). This is the &ldquo;{delay.funnelName}&rdquo; funnel&apos;s one setting: it&apos;s saved to the funnel and the live watch page uses it straight away. Counts time actually watched, and remembers where they got to.
      </p>
      <p role="status" className={`mt-1 text-xs ${typeof state === "object" ? "text-red-600" : "text-muted"}`} data-book-delay-state>
        {typeof state === "object" ? state.error : state === "saving" ? "Saving…" : state === "editing" ? "" : `Saved: ${formatWatchDelay(delay.minutes)}`}
      </p>
    </div>
  );
}
