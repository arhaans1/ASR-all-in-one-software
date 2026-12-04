"use client";

import { emptyEmailDesign, renderEmailHtml, type EmailBlock, type EmailDesign } from "@asr/core/email-design";
import { ArrowDown, ArrowUp, Heading, Image as ImageIcon, Minus, MousePointerClick, MoveVertical, Plus, Trash2, Type } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { EmailTemplateBar } from "./email-template-bar";

const ADD: { type: EmailBlock["type"]; label: string; icon: typeof Type }[] = [
  { type: "heading", label: "Heading", icon: Heading },
  { type: "text", label: "Text", icon: Type },
  { type: "button", label: "Button", icon: MousePointerClick },
  { type: "image", label: "Image", icon: ImageIcon },
  { type: "divider", label: "Divider", icon: Minus },
  { type: "spacer", label: "Space", icon: MoveVertical },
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
    case "divider":
      return { id, type };
    case "spacer":
      return { id, type, height: 24 };
  }
}

const SAMPLE_FOOTER = "Your business, your address<br>Don't want these emails? <a href=\"#\" style=\"color:#8a8a93\">Unsubscribe</a>";

/** Block editor for designed (HTML) emails, with a live preview. */
export function EmailDesigner({
  value,
  onChange,
  subject,
  templates,
}: {
  value: EmailDesign;
  onChange: (d: EmailDesign) => void;
  subject?: string;
  /** Shows "Start from a template" / "Save as template" (the account's email template library). */
  templates?: { subAccountId: string; onSubject?: (subject: string) => void };
}) {
  const d = value ?? emptyEmailDesign();
  const [open, setOpen] = useState<string | null>(d.blocks[0]?.id ?? null);
  const preview = useMemo(() => {
    try {
      return renderEmailHtml(d, (s) => s, { subject, footerHtml: SAMPLE_FOOTER });
    } catch {
      return "<p style='font-family:sans-serif;padding:16px'>Fix the highlighted fields to see the preview.</p>";
    }
  }, [d, subject]);
  const set = (patch: Partial<EmailDesign>) => onChange({ ...d, ...patch });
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
            onPick={(design, tplSubject) => {
              onChange(design);
              setOpen(design.blocks[0]?.id ?? null);
              if (tplSubject && !subject?.trim()) templates.onSubject?.(tplSubject);
            }}
          />
        ) : null}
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
                <button type="button" className="min-w-0 flex-1 truncate text-left text-sm" onClick={() => setOpen(open === b.id ? null : b.id)}>
                  <span className="font-medium capitalize text-ink">{b.type === "spacer" ? "Space" : b.type}</span>
                  <span className="ml-2 text-muted">{b.type === "heading" || b.type === "text" ? b.text.slice(0, 60) : b.type === "button" ? b.label : b.type === "image" ? b.alt || b.src : ""}</span>
                </button>
                <Button type="button" size="sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button type="button" size="sm" variant="ghost" aria-label="Move down" disabled={i === d.blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button type="button" size="sm" variant="ghost" aria-label="Remove block" className="text-danger" onClick={() => set({ blocks: d.blocks.filter((x) => x.id !== b.id) })}><Trash2 /></Button>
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
            <div><Label>Link</Label><Input value={b.url} onChange={(e) => set({ url: e.target.value })} aria-label="Button link" placeholder="https://… or {{trigger_link.book}}" /></div>
          </div>
          {alignField(b.align, (align) => set({ align }))}
        </>
      );
    case "image":
      return (
        <>
          <div><Label>Image address</Label><Input value={b.src} onChange={(e) => set({ src: e.target.value })} aria-label="Image address" placeholder="https://… (a public image link)" /></div>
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
    case "spacer":
      return (
        <div className="w-32"><Label>Height (px)</Label><Input type="number" min={4} max={96} value={b.height} onChange={(e) => set({ height: Math.max(4, Math.min(96, Number(e.target.value) || 24)) })} /></div>
      );
    default:
      return <p className="text-sm text-muted">A thin line between sections.</p>;
  }
}
