"use client";

import { addDays, ymdInZone } from "@asr/core/availability";
import { applyEmailDraft, countdownLabel, SOCIAL_NETWORKS, emptyEmailDesign, emptyHtmlDesign, isHtmlDesign, linkMissing, MAX_EMAIL_HTML, renderEmailHtml, type BlockEmailDesign, type EmailBlock, type EmailDesign, type HtmlEmailDesign } from "@asr/core/email-design";
import { renderMarketingFooterHtml } from "@asr/core/email-footer";
import { ArrowDown, ArrowUp, Code, Sparkles, Columns2, Heading, Image as ImageIcon, LayoutList, Minus, MousePointerClick, MoveVertical, Plus, Share2, ShoppingBag, Ticket, Timer, Trash2, Type, Upload, Video } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { writeEmailAction } from "@/app/email-template-actions";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { EmailImageField } from "./email-image-field";
import { ProductFields } from "./email-product-fields";
import { EmailTemplateBar } from "./email-template-bar";
import { InsertFieldMenu, rememberTextField, type MergeFieldGroup } from "./insert-field";
import { LibraryLinkPicker } from "./library-link-picker";

/** "block 2 (text)": names a block for its buttons, so each row's Move and Remove say which block they act on. */
const blockName = (b: EmailBlock, i: number) => `block ${i + 1} (${b.type === "spacer" ? "space" : b.type === "countdown" ? "countdown timer" : b.type === "social" ? "social links" : b.type === "imagetext" ? "image and text" : b.type})`;

/** What each block type is called in the designer. */
const TYPE_LABEL: Partial<Record<EmailBlock["type"], string>> = { spacer: "Space", countdown: "Countdown timer", social: "Social links", imagetext: "Image + text" };

/** Time zones offered for a countdown (plus whatever one it already has). */
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Kathmandu", "Asia/Dhaka", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney", "UTC"];

const ADD: { type: EmailBlock["type"]; label: string; icon: typeof Type }[] = [
  { type: "heading", label: "Heading", icon: Heading },
  { type: "text", label: "Text", icon: Type },
  { type: "button", label: "Button", icon: MousePointerClick },
  { type: "image", label: "Image", icon: ImageIcon },
  { type: "imagetext", label: "Image + text", icon: Columns2 },
  { type: "divider", label: "Divider", icon: Minus },
  { type: "spacer", label: "Space", icon: MoveVertical },
  { type: "video", label: "Video", icon: Video },
  { type: "social", label: "Social links", icon: Share2 },
  { type: "countdown", label: "Countdown", icon: Timer },
  { type: "product", label: "Product", icon: ShoppingBag },
  { type: "coupon", label: "Coupon", icon: Ticket },
];

const newId = () => Math.random().toString(36).slice(2, 10);

function newBlock(type: EmailBlock["type"]): EmailBlock {
  const id = newId();
  switch (type) {
    case "heading":
      return { id, type, text: "A heading", size: "medium", align: "left" };
    case "text":
      return { id, type, text: "", align: "left" };
    case "button":
      return { id, type, label: "Learn more", url: "https://", align: "center" };
    case "image":
      return { id, type, src: "https://", alt: "", link: "", width: 100, align: "center" };
    case "imagetext":
      return { id, type, src: "https://", alt: "", imageSide: "left", heading: "A heading", text: "", buttonLabel: "", buttonUrl: "" };
    case "divider":
      return { id, type };
    case "spacer":
      return { id, type, height: 24 };
    case "video":
      return { id, type, url: "https://", thumbnail: "", caption: "▶ Watch the video", align: "center" };
    case "social":
      return { id, type, links: [{ network: "facebook", url: "https://" }, { network: "instagram", url: "https://" }], align: "center" };
    case "countdown":
      // Three days from today, 7 pm India time, to start with.
      return { id, type, endsAt: `${addDays(ymdInZone(new Date(), "Asia/Kolkata"), 3)}T19:00`, timeZone: "Asia/Kolkata", endedText: "This offer has ended" };
    case "product":
      return { id, type, productId: "", src: "", name: "", price: "", description: "", buttonLabel: "Buy now", url: "" };
    case "coupon":
      return { id, type, heading: "A gift for you", code: "", text: "Use this code at checkout.", buttonLabel: "", url: "" };
  }
}

const SAMPLE_FOOTER = renderMarketingFooterHtml({ businessName: "Your business", address: "Your address", unsubscribeUrl: "#" });

type DesignerProps<D> = {
  value: D;
  onChange: (d: EmailDesign) => void;
  subject?: string;
  /** Shows "Start from a template" / "Save as template" (the account's email template library). */
  templates?: { subAccountId: string; onSubject?: (subject: string) => void; /** The saved email template it was started from (null: a starter design). */ onTemplate?: (templateId: string | null) => void };
  /** Shows "Write with AI" (block emails): a draft from the account's own AI key; `onSubject` takes the AI's subject line. */
  ai?: { subAccountId: string; onSubject?: (subject: string) => void };
  /** Shows "Insert field": these merge fields go in where you were last typing (a block's text, a link, the HTML). */
  fields?: MergeFieldGroup[];
};

/** True when there's nothing to save yet (no blocks, or no HTML). */
export const designIsEmpty = (d: EmailDesign) => (isHtmlDesign(d) ? !d.html.trim() : !d.blocks.length);

/**
 * Designed emails, with a live preview: the block editor, or "Custom HTML" (paste or upload your own HTML;
 * it's cleaned when saved and merge tags are filled when it's sent).
 */
export function EmailDesigner(props: DesignerProps<EmailDesign>) {
  const d = props.value ?? emptyEmailDesign();
  const lastText = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const html = isHtmlDesign(d);
  const toHtml = () => {
    // Start from the current blocks so nothing written so far is lost.
    const fromBlocks = !designIsEmpty(d) && !html ? renderEmailHtml(d, (s) => s) : null;
    props.onChange(fromBlocks ? { version: 1, kind: "html", preheader: d.preheader, html: fromBlocks } : { ...emptyHtmlDesign(), preheader: d.preheader });
  };
  const toBlocks = () => {
    if (!window.confirm("Switch to the block editor? Your custom HTML will be replaced with a simple starting design.")) return;
    props.onChange({ ...emptyEmailDesign(), preheader: d.preheader });
  };
  return (
    <div className="space-y-3" onFocusCapture={rememberTextField(lastText)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="inline-flex rounded-lg border border-line p-0.5 text-sm" role="group" aria-label="Email editor">
        <button type="button" aria-pressed={!html} className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1", !html ? "bg-brand/10 font-medium text-brand" : "text-muted")} onClick={() => html && toBlocks()}>
          <LayoutList className="size-4" /> Blocks
        </button>
        <button type="button" aria-pressed={html} className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1", html ? "bg-brand/10 font-medium text-brand" : "text-muted")} onClick={() => !html && toHtml()}>
          <Code className="size-4" /> Custom HTML
        </button>
      </div>
        <div className="flex flex-wrap gap-2">
          <LibraryLinkPicker target={() => lastText.current} ariaLabel="Insert a link to a Library file" />
          {props.fields ? <InsertFieldMenu groups={props.fields} target={() => lastText.current} /> : null}
        </div>
      </div>
      {html ? <HtmlDesigner {...props} value={d} /> : <BlockDesigner {...props} value={d} />}
    </div>
  );
}

/** Your own HTML: paste it or upload an .html file. Previewed in a sandbox (no scripts run). */
function HtmlDesigner({ value: d, onChange, subject, templates }: DesignerProps<HtmlEmailDesign>) {
  const file = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => renderEmailHtml(d, (s) => s, { subject, footerHtml: SAMPLE_FOOTER }), [d, subject]);
  const set = (patch: Partial<HtmlEmailDesign>) => onChange({ ...d, ...patch });
  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_EMAIL_HTML) return void toast.error("That file is too big. Keep it under 100 KB (Gmail cuts off longer emails).");
    set({ html: await f.text() });
    toast.success(`Loaded ${f.name}.`);
  };
  const size = new Blob([d.html]).size;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-3">
        {templates ? (
          <EmailTemplateBar
            subAccountId={templates.subAccountId}
            design={d}
            subject={subject}
            onPick={(design, tplSubject, templateId) => {
              onChange(design);
              if (tplSubject && !subject?.trim()) templates.onSubject?.(tplSubject);
              templates.onTemplate?.(templateId);
            }}
          />
        ) : null}
        <div>
          <Label htmlFor="ed-pre-html" hint="optional">Preview text</Label>
          <Input id="ed-pre-html" value={d.preheader} maxLength={200} onChange={(e) => set({ preheader: e.target.value })} placeholder="Shown next to the subject in the inbox" />
        </div>
        <div>
          <div className="flex items-end justify-between gap-2">
            <Label htmlFor="ed-html">HTML</Label>
            <div className="flex items-center gap-2">
              <span className={cn("text-xs", size > MAX_EMAIL_HTML ? "text-danger" : "text-muted")}>{Math.ceil(size / 1024)} / 100 KB</span>
              <input ref={file} type="file" accept=".html,.htm,text/html" className="hidden" onChange={(e) => void upload(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
              <Button type="button" size="sm" variant="secondary" onClick={() => file.current?.click()}><Upload /> Upload .html</Button>
            </div>
          </div>
          <Textarea id="ed-html" rows={22} spellCheck={false} value={d.html} onChange={(e) => set({ html: e.target.value })} className="font-mono text-xs leading-5" placeholder="<!doctype html>…" />
        </div>
        <p className="text-xs text-muted">
          Use tables and inline styles for the best results in every inbox. Merge tags work anywhere, also in links ({"{{contact.first_name | there}}"}, {"{{location.name}}"}, {"{{trigger_link.…}}"}).
          When you save, scripts, forms, embeds and event handlers (onclick and the like) are removed. The unsubscribe footer is added at the bottom, and a plain-text version is made for you.
        </p>
      </div>
      <div>
        <Label>Preview</Label>
        <iframe title="Email preview" srcDoc={preview} sandbox="" referrerPolicy="no-referrer" className="h-[640px] w-full rounded-lg border border-line bg-white" />
      </div>
    </div>
  );
}

function BlockDesigner({ value, onChange: change, subject, templates, ai }: DesignerProps<BlockEmailDesign>) {
  const d = value;
  const onChange = change as (d: BlockEmailDesign) => void;
  const [open, setOpen] = useState<string | null>(d.blocks[0]?.id ?? null);
  const preview = useMemo(() => {
    try {
      return renderEmailHtml(d, (s) => s, { subject, footerHtml: SAMPLE_FOOTER });
    } catch {
      return "<p style='font-family:sans-serif;padding:16px'>Fix the highlighted fields to see the preview.</p>";
    }
  }, [d, subject]);
  const set = (patch: Partial<BlockEmailDesign>) => onChange({ ...d, ...patch });
  const setBlock = (id: string, patch: Partial<EmailBlock>) => set({ blocks: d.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as EmailBlock) : b)) });
  const move = (i: number, by: number) => {
    const blocks = [...d.blocks];
    const [b] = blocks.splice(i, 1);
    blocks.splice(Math.max(0, Math.min(blocks.length, i + by)), 0, b!);
    set({ blocks });
  };
  const add = (type: EmailBlock["type"]) => {
    const b = newBlock(type);
    set({ blocks: [...d.blocks, b] });
    setOpen(b.id);
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-3">
        {templates ? (
          <EmailTemplateBar
            subAccountId={templates.subAccountId}
            design={d}
            subject={subject}
            onPick={(design, tplSubject, templateId) => {
              change(design);
              setOpen(isHtmlDesign(design) ? null : (design.blocks[0]?.id ?? null));
              if (tplSubject && !subject?.trim()) templates.onSubject?.(tplSubject);
              templates.onTemplate?.(templateId);
            }}
          />
        ) : null}
        {ai ? <EmailAiWriter ai={ai} design={d} subject={subject} onDraft={(next) => { onChange(next); setOpen(null); }} /> : null}
        <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-end gap-3">
          <div>
            <Label htmlFor="ed-brand">Button colour</Label>
            <input id="ed-brand" type="color" value={d.brandColor} onChange={(e) => set({ brandColor: e.target.value })} className="h-9 w-14 cursor-pointer rounded-md border border-line bg-surface" />
          </div>
          <div>
            <Label htmlFor="ed-bg">Background</Label>
            <input id="ed-bg" type="color" value={d.background} onChange={(e) => set({ background: e.target.value })} className="h-9 w-14 cursor-pointer rounded-md border border-line bg-surface" />
          </div>
          <div>
            <Label htmlFor="ed-pre" hint="optional">Preview text</Label>
            <Input id="ed-pre" value={d.preheader} maxLength={200} onChange={(e) => set({ preheader: e.target.value })} placeholder="Shown next to the subject in the inbox" />
          </div>
        </div>
        <ol className="space-y-2">
          {d.blocks.map((b, i) => (
            <li key={b.id} className={cn("rounded-lg border border-line bg-surface", open === b.id && "ring-2 ring-brand/30")}>
              <div className="flex items-center gap-2 px-3 py-2">
                <button type="button" className="min-w-0 flex-1 truncate text-left text-sm" aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}>
                  <span className="font-medium capitalize text-ink">{TYPE_LABEL[b.type] ?? b.type}</span>
                  <span className="ml-2 text-muted">{b.type === "heading" || b.type === "text" ? b.text.slice(0, 60) : b.type === "button" ? b.label : b.type === "image" ? b.alt || b.src : b.type === "countdown" ? countdownLabel(b) : b.type === "video" ? b.url : b.type === "social" ? b.links.map((l) => SOCIAL_NETWORKS[l.network].label).join(", ") : b.type === "imagetext" ? b.heading || b.text.slice(0, 60) : b.type === "product" ? [b.name, b.price].filter(Boolean).join(" · ") : b.type === "coupon" ? b.code : ""}</span>
                </button>
                <Button type="button" size="sm" variant="ghost" aria-label={`Move ${blockName(b, i)} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button type="button" size="sm" variant="ghost" aria-label={`Move ${blockName(b, i)} down`} disabled={i === d.blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${blockName(b, i)}`} className="text-danger" onClick={() => set({ blocks: d.blocks.filter((x) => x.id !== b.id) })}><Trash2 /></Button>
              </div>
              {open === b.id ? <div className="space-y-3 border-t border-line px-3 py-3">{blockFields(b, (p) => setBlock(b.id, p))}</div> : null}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-1.5">
          {ADD.map((a) => (
            <Button key={a.type} type="button" size="sm" variant="secondary" onClick={() => add(a.type)}>
              <Plus /> <a.icon /> {a.label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted">
          Merge tags work everywhere ({"{{contact.first_name | there}}"}, {"{{location.name}}"}, {"{{trigger_link.…}}"}). In text: **bold**, *italic*, [link text](https://…).
        </p>
      </div>
      <div>
        <Label>Preview</Label>
        <iframe title="Email preview" srcDoc={preview} sandbox="" className="h-[640px] w-full rounded-lg border border-line bg-white" />
      </div>
    </div>
  );
}

function alignField(value: string, onChange: (v: "left" | "center" | "right") => void) {
  return (
    <div className="w-32">
      <Label>Align</Label>
      <Select value={value} onChange={(e) => onChange(e.target.value as "left")}>
        <option value="left">Left</option>
        <option value="center">Centre</option>
        <option value="right">Right</option>
      </Select>
    </div>
  );
}

function blockFields(b: EmailBlock, set: (p: Partial<EmailBlock>) => void) {
  switch (b.type) {
    case "heading":
      return (
        <>
          <Input value={b.text} onChange={(e) => set({ text: e.target.value })} aria-label="Heading text" />
          <div className="flex gap-3">
            <div className="w-32">
              <Label>Size</Label>
              <Select value={b.size} onChange={(e) => set({ size: e.target.value as "large" })}>
                <option value="large">Large</option>
                <option value="medium">Medium</option>
                <option value="small">Small</option>
              </Select>
            </div>
            {alignField(b.align, (align) => set({ align }))}
          </div>
        </>
      );
    case "text":
      return (
        <>
          <Textarea rows={5} value={b.text} onChange={(e) => set({ text: e.target.value })} aria-label="Text" />
          {alignField(b.align, (align) => set({ align }))}
        </>
      );
    case "button":
      return (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Label</Label><Input value={b.label} onChange={(e) => set({ label: e.target.value })} aria-label="Button label" /></div>
            <div><Label>Link</Label><Input value={b.url} onChange={(e) => set({ url: e.target.value })} aria-label="Button link" aria-invalid={linkMissing(b.url) || undefined} placeholder="https://… or {{trigger_link.book}}" /></div>
          </div>
          <LibraryLinkPicker onLink={(url) => set({ url })} label="Link to a Library file" />
          {linkMissing(b.url) ? <p className="text-xs text-warning">Add the button&apos;s link. Until it has one, the button isn&apos;t in the email.</p> : null}
          {alignField(b.align, (align) => set({ align }))}
        </>
      );
    case "image":
      return (
        <>
          <EmailImageField value={b.src} onChange={(src) => set({ src })} />
          {linkMissing(b.src) ? <p className="text-xs text-warning">Add the image. Until it has one, it isn&apos;t in the email.</p> : null}
          <div className="grid grid-cols-2 gap-3">
            <div><Label hint="for screen readers">Description</Label><Input value={b.alt} onChange={(e) => set({ alt: e.target.value })} aria-label="Image description" /></div>
            <div><Label hint="optional">Opens</Label><Input value={b.link} onChange={(e) => set({ link: e.target.value })} aria-label="Image link" placeholder="https://…" /></div>
          </div>
          <div className="flex gap-3">
            <div className="w-32"><Label>Width %</Label><Input type="number" min={10} max={100} value={b.width} onChange={(e) => set({ width: Math.max(10, Math.min(100, Number(e.target.value) || 100)) })} /></div>
            {alignField(b.align, (align) => set({ align }))}
          </div>
        </>
      );
    case "imagetext":
      return (
        <>
          <EmailImageField value={b.src} onChange={(src) => set({ src })} />
          <div className="grid grid-cols-2 gap-3">
            <div><Label hint="for screen readers">Description</Label><Input value={b.alt} onChange={(e) => set({ alt: e.target.value })} aria-label="Image description" /></div>
            <div>
              <Label>Picture on the</Label>
              <Select value={b.imageSide} onChange={(e) => set({ imageSide: e.target.value as "left" | "right" })} aria-label="Picture side">
                <option value="left">Left</option>
                <option value="right">Right</option>
              </Select>
            </div>
          </div>
          <Input value={b.heading} maxLength={200} onChange={(e) => set({ heading: e.target.value })} aria-label="Image and text heading" placeholder="Heading (optional)" />
          <Textarea rows={4} value={b.text} maxLength={2000} onChange={(e) => set({ text: e.target.value })} aria-label="Image and text text" placeholder="Text (**bold**, *italic*, [label](https://…))" />
          <div className="grid grid-cols-2 gap-3">
            <div><Label hint="optional">Button label</Label><Input value={b.buttonLabel} maxLength={80} onChange={(e) => set({ buttonLabel: e.target.value })} aria-label="Image and text button label" /></div>
            <div><Label hint="optional">Button link</Label><Input value={b.buttonUrl} onChange={(e) => set({ buttonUrl: e.target.value })} aria-label="Image and text button link" placeholder="https://…" /></div>
          </div>
          <p className="text-xs text-muted">Side by side on computers; on phones the picture goes above the text.</p>
        </>
      );
    case "spacer":
      return (
        <div className="w-32"><Label>Height (px)</Label><Input type="number" min={4} max={96} value={b.height} onChange={(e) => set({ height: Math.max(4, Math.min(96, Number(e.target.value) || 24)) })} /></div>
      );
    case "video":
      return (
        <>
          <div>
            <Label>Video link</Label>
            <Input value={b.url} onChange={(e) => set({ url: e.target.value })} aria-label="Video link" aria-invalid={linkMissing(b.url) || undefined} placeholder="https://youtube.com/watch?v=… or any video page" />
          </div>
          {linkMissing(b.url) ? <p className="text-xs text-warning">Add the video&apos;s link. Until it has one, the video isn&apos;t in the email.</p> : null}
          <div>
            <Label hint="optional; a YouTube video's own picture is used when empty">Picture</Label>
            <EmailImageField value={b.thumbnail} onChange={(thumbnail) => set({ thumbnail })} />
          </div>
          <div className="flex gap-3">
            <div className="flex-1"><Label>Link text</Label><Input value={b.caption} maxLength={80} onChange={(e) => set({ caption: e.target.value })} aria-label="Video link text" /></div>
            {alignField(b.align, (align) => set({ align }))}
          </div>
          <p className="text-xs text-muted">Emails can&apos;t play videos, so the picture and the link open it.</p>
        </>
      );
    case "social":
      return (
        <>
          {b.links.map((l, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="w-36">
                <Label>Network</Label>
                <Select value={l.network} onChange={(e) => set({ links: b.links.map((x, j) => (j === i ? { ...x, network: e.target.value as typeof l.network } : x)) })} aria-label={`Social link ${i + 1} network`}>
                  {Object.entries(SOCIAL_NETWORKS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </Select>
              </div>
              <div className="flex-1">
                <Label>Link</Label>
                <Input value={l.url} onChange={(e) => set({ links: b.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} aria-label={`Social link ${i + 1}`} aria-invalid={linkMissing(l.url) || undefined} placeholder="https://…" />
              </div>
              <Button type="button" size="sm" variant="ghost" className="text-danger" aria-label={`Remove social link ${i + 1}`} onClick={() => set({ links: b.links.filter((_, j) => j !== i) })}><Trash2 /></Button>
            </div>
          ))}
          {b.links.some((l) => linkMissing(l.url)) ? <p className="text-xs text-warning">Links without an address aren&apos;t in the email.</p> : null}
          <div className="flex items-end gap-3">
            <Button type="button" size="sm" variant="secondary" disabled={b.links.length >= 8} onClick={() => set({ links: [...b.links, { network: "youtube", url: "https://" }] })}><Plus /> Add link</Button>
            {alignField(b.align, (align) => set({ align }))}
          </div>
        </>
      );
    case "countdown":
      return (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Counts down to</Label>
              <Input type="datetime-local" value={b.endsAt} onChange={(e) => set({ endsAt: e.target.value })} aria-label="Counts down to" aria-invalid={!b.endsAt || undefined} />
            </div>
            <div>
              <Label>Time zone</Label>
              <Select value={b.timeZone} onChange={(e) => set({ timeZone: e.target.value })} aria-label="Countdown time zone">
                {(ZONES.includes(b.timeZone) ? ZONES : [b.timeZone, ...ZONES]).map((z) => <option key={z} value={z}>{z === "Asia/Kolkata" ? "India (Asia/Kolkata)" : z}</option>)}
              </Select>
            </div>
          </div>
          {!b.endsAt ? <p className="text-xs text-warning">Pick the date and time. Until then, the timer isn&apos;t in the email.</p> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label hint="shown once it's over">Ended message</Label>
              <Input value={b.endedText} maxLength={40} onChange={(e) => set({ endedText: e.target.value })} aria-label="Ended message" />
            </div>
            <div>
              <Label hint="optional">Colour</Label>
              <Input type="color" value={b.color ?? "#4f46e5"} onChange={(e) => set({ color: e.target.value })} aria-label="Countdown colour" className="h-9 w-20 p-1" />
            </div>
          </div>
          <p className="text-xs text-muted">Days, hours, minutes and seconds left, worked out each time the email is opened. Some inboxes keep the first picture they load, so it can show the time from when it was first opened.</p>
        </>
      );
    case "product":
      return <ProductFields b={b} set={set} />;
    case "coupon":
      return (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Code</Label><Input value={b.code} maxLength={40} onChange={(e) => set({ code: e.target.value })} aria-label="Coupon code" aria-invalid={!b.code.trim() || undefined} placeholder="DIWALI20" /></div>
            <div><Label hint="optional">Heading</Label><Input value={b.heading} maxLength={120} onChange={(e) => set({ heading: e.target.value })} aria-label="Coupon heading" /></div>
          </div>
          {!b.code.trim() ? <p className="text-xs text-warning">Add the code. Until it has one, the coupon isn&apos;t in the email.</p> : null}
          <Input value={b.text} maxLength={500} onChange={(e) => set({ text: e.target.value })} aria-label="Coupon text" placeholder="20% off till Sunday. Use it at checkout." />
          <div className="grid grid-cols-2 gap-3">
            <div><Label hint="optional">Button label</Label><Input value={b.buttonLabel} maxLength={80} onChange={(e) => set({ buttonLabel: e.target.value })} aria-label="Coupon button label" /></div>
            <div><Label hint="optional">Button link</Label><Input value={b.url} onChange={(e) => set({ url: e.target.value })} aria-label="Coupon button link" placeholder="https://…" /></div>
          </div>
          <LibraryLinkPicker onLink={(url) => set({ url })} label="Link to a Library file" />
          <div className="w-24"><Label hint="optional">Colour</Label><Input type="color" value={b.color ?? "#4f46e5"} onChange={(e) => set({ color: e.target.value })} aria-label="Coupon colour" className="h-9 w-20 p-1" /></div>
          <p className="text-xs text-muted">Coupons are set up per product under Payments; this shows the code to the reader.</p>
        </>
      );
    default:
      return <p className="text-sm text-muted">A thin line between sections.</p>;
  }
}

const PLACEHOLDER_WORDS = new Set(["", "A heading", "Write your message here.", "Hi {{contact.first_name | there}}"]);

/** The words already in a block email (heading, text, buttons), for "Improve with AI". */
function designWords(d: BlockEmailDesign) {
  return d.blocks
    .map((b) => (b.type === "heading" ? `# ${b.text}` : b.type === "text" ? b.text : b.type === "button" ? `[Button: ${b.label}]` : b.type === "imagetext" ? [b.heading, b.text].filter(Boolean).join("\n") : ""))
    .filter((t) => t.trim())
    .join("\n\n")
    .slice(0, 8000);
}

/**
 * "Write with AI": describe the email (or leave the description empty to improve what's there); the AI's subject,
 * preview text, heading, paragraphs and button replace the email's words. Pictures and other blocks stay.
 */
function EmailAiWriter({ ai, design, subject, onDraft }: { ai: NonNullable<DesignerProps<BlockEmailDesign>["ai"]>; design: BlockEmailDesign; subject?: string; onDraft: (d: BlockEmailDesign) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const words = designWords(design);
  // A new email (the blank design's or a new block's placeholder words) is written from scratch, not "improved".
  const isDraft = design.blocks.every((b) => (b.type === "heading" || b.type === "text" ? PLACEHOLDER_WORDS.has(b.text.trim()) : b.type !== "imagetext" || !(b.heading + b.text).trim() || b.heading === "A heading"));
  const improving = !!words && !isDraft;
  const run = async () => {
    if (busy || (!note.trim() && !improving)) return;
    if (improving && !window.confirm("Replace the subject, preview text and the email's words with the AI's version? Pictures and other blocks stay.")) return;
    setBusy(true);
    try {
      const res = await writeEmailAction(ai.subAccountId, { instruction: note.trim(), subject: subject ?? "", current: improving ? words : "" });
      if (!res.ok) return void toast.error(res.error);
      onDraft(applyEmailDraft(design, res.data, newId));
      if (res.data.subject) ai.onSubject?.(res.data.subject);
      setNote("");
      toast.success("Drafted. Read it through, add any links and details in [brackets], then save.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line bg-surface p-2" data-testid="email-ai">
      <Sparkles className="ml-1 size-4 shrink-0 text-brand" aria-hidden />
      <Input
        aria-label="Write with AI"
        className="min-w-0 flex-1"
        value={note}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void run();
          }
        }}
        placeholder={improving ? "How to change it (optional), e.g. shorter, more urgent" : "What's the email about? e.g. Invite past students to the March batch, 20% off till Friday"}
      />
      <Button type="button" size="sm" variant="secondary" disabled={busy || (!note.trim() && !improving)} onClick={() => void run()}>
        {busy ? "Writing…" : improving ? "Improve with AI" : "Write with AI"}
      </Button>
    </div>
  );
}
