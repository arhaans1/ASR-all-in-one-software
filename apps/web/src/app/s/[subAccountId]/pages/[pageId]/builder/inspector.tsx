"use client";

import { EASINGS, ENTRANCE_LABELS, ENTRANCES, LOOP_LABELS, LOOPS, type Entrance, type Loop } from "@asr/core/page-tree/animation";
import { HOVER_EFFECTS, HOVER_LABELS, HOVER_USES_COLOR, type HoverEffect } from "@asr/core/page-tree/hover";
import { nodeLabel } from "@asr/core/page-tree/catalog";
import { DEVICES, MAX_ACCORDION_ITEMS, MAX_TABS, type Device, type PageNode } from "@asr/core/page-tree/types";
import { nodeCssProblem } from "@asr/core/page-tree/custom-css";
import { isBlockType, nodeClass, resolveProps } from "@asr/core/page-tree/walk";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ChevronRight, Eye, EyeOff } from "lucide-react";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { MediaPicker } from "@/components/media-picker";
import { ClickActionField } from "@/components/page-embeds";
import { cn } from "@/components/ui/cn";
import { richPatch, richValue } from "./rich-value";
import { BoxInput, ColorInput, DEVICE_ICONS, Field, Group, NumberInput, Segmented, SelectInput, TextInput, Toggle, type Overrides } from "./fields";
import { BookingLookFields } from "./booking-look-fields";
import { IconPicker } from "./icon-picker";
import { kindColor } from "./canvas";

const RichTextBox = dynamic(() => import("./rich-text-box").then((m) => m.RichTextBox), { ssr: false, loading: () => <div className="min-h-24 rounded-md border border-line" /> });

type Props = Record<string, unknown>;
export type InspectorTab = "content" | "style" | "advanced";

const DEVICE_NAMES: Record<Device, string> = { desktop: "Computers", tablet: "Tablets", mobile: "Phones" };
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : undefined);

export function Inspector({
  node,
  path,
  device,
  tab,
  onTab,
  swatches,
  onSelect,
  onProps,
  onClearOverride,
  onHidden,
  onGate,
  onRename,
  onCss,
  saved,
  blockContent,
  onAddPanel,
  parts = [],
}: {
  node: PageNode;
  path: PageNode[];
  device: Device;
  tab: InspectorTab;
  onTab: (t: InspectorTab) => void;
  swatches: string[];
  onSelect: (id: string) => void;
  /** Changes props; `device` for a change on one screen size only; `key` merges typing into one undo step; `group` for a Style
   * tab setting kept outside `style` (a block's background preset, a background video), which goes to every selected part that has it. */
  onProps: (patch: Props, opts: { device?: Device; key: string; group?: boolean }) => void;
  onClearOverride: (key: string) => void;
  onHidden: (device: Device, hidden: boolean) => void;
  /** "Hide until video unlocks" on or off (docs/FUNNELS.md "Hide until the video unlocks"). */
  onGate?: (on: boolean) => void;
  onRename: (name: string) => void;
  /** Sets the part's own CSS (Advanced tab; docs/FUNNELS.md "Element CSS"): only CSS that can be used; "" removes it. */
  onCss: (css: string) => void;
  /** Saving this part for later (Advanced tab): as a template, or a block as a global section; detaching a global copy. */
  saved: SaveFor;
  /** A block's (ready-made section's) settings: the section settings form. */
  blockContent: ReactNode;
  /** Tabs and Accordion: adds a tab or item at the end (and selects it). */
  onAddPanel?: () => void;
  /** The page's parts in order, for a button's "Show or hide parts". */
  parts?: PagePart[];
}) {
  const block = isBlockType(node.type);
  return (
    <div className="flex h-full flex-col" data-inspector>
      <nav aria-label="Selected part" className="flex flex-wrap items-center gap-0.5 border-b border-line px-3 py-2 text-xs">
        {path.map((n, i) => (
          <span key={n.id} className="inline-flex items-center gap-0.5">
            {i > 0 ? <ChevronRight className="size-3 text-muted" /> : null}
            <button type="button" onClick={() => onSelect(n.id)} className={cn("rounded px-1 py-0.5 hover:bg-surface-muted", i === path.length - 1 ? "font-semibold" : "text-muted")} style={i === path.length - 1 ? { color: kindColor(n.type) } : undefined}>
              {nodeLabel(n)}
            </button>
          </span>
        ))}
      </nav>
      <div role="tablist" className="flex border-b border-line text-sm">
        {(["content", "style", "advanced"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => onTab(t)} className={cn("flex-1 border-b-2 border-transparent py-2 font-medium text-muted capitalize hover:text-ink", tab === t && "border-brand text-ink")}>
            {t}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "content" ? (
          block ? (
            <div className="p-3">{blockContent}</div>
          ) : (
            <ContentFields node={node} onProps={onProps} onAddPanel={onAddPanel} parts={parts} swatches={swatches} />
          )
        ) : tab === "style" ? (
          <StyleFields node={node} device={device} swatches={swatches} onProps={onProps} onClearOverride={onClearOverride} />
        ) : (
          <AdvancedFields node={node} onProps={onProps} onHidden={onHidden} onGate={onGate} onRename={onRename} onCss={onCss} saved={saved} />
        )}
      </div>
    </div>
  );
}

function ContentFields({ node, onProps, onAddPanel, parts, swatches }: { node: PageNode; onProps: (patch: Props, opts: { key: string }) => void; onAddPanel?: () => void; parts: PagePart[]; swatches: string[] }) {
  const p = node.props;
  const set = (k: string) => (v: unknown) => onProps({ [k]: v === "" ? null : v }, { key: k });
  const id = (k: string) => `f-${node.id}-${k}`;
  const href = (
    <Field label="Link" htmlFor={id("href")} hint='https://…, #popup for the pop-up form, #section, /page, tel:… or mailto:…'>
      <TextInput id={id("href")} value={str(p.href)} onChange={set("href")} placeholder="https://…" />
      <LibraryLinkPicker onLink={(url) => set("href")(url)} label="Link to a Library file" />
    </Field>
  );
  switch (node.type) {
    case "section":
      return (
        <Group title="Section">
          <Field label="Width" htmlFor={id("layout")}>
            <SelectInput id={id("layout")} value={p.layout as "boxed" | "full" | undefined} onChange={set("layout")} options={[["boxed", "Boxed (content in the middle)"], ["full", "Full width"]]} empty="Boxed (default)" />
          </Field>
          <Field label="Content width" htmlFor={id("cw")} hint="When boxed. Default 1152 px.">
            <NumberInput id={id("cw")} value={num(p.contentWidth)} onChange={set("contentWidth")} min={320} max={2400} step={8} unit="px" placeholder="1152" />
          </Field>
          <Field label="Background preset" htmlFor={id("tone")}>
            <SelectInput id={id("tone")} value={p.tone as "soft" | undefined} onChange={set("tone")} options={[["soft", "Soft brand tint"], ["brand", "Brand colour"], ["dark", "Dark"], ["light", "Light"]]} empty="None" />
          </Field>
          <Toggle id={id("sticky")} label="Stick to the top while scrolling" checked={p.sticky === true} onChange={(v) => set("sticky")(v || null)} />
        </Group>
      );
    case "row":
      return (
        <Group title="Row">
          <Field label="Columns go under each other" htmlFor={id("stack")}>
            <SelectInput id={id("stack")} value={p.stackOn as "mobile" | undefined} onChange={set("stackOn")} options={[["mobile", "On phones"], ["tablet", "On tablets and phones"], ["never", "Never"]]} empty="On phones (default)" />
          </Field>
          <Field label="Line up columns" htmlFor={id("va")}>
            <SelectInput id={id("va")} value={p.verticalAlign as "top" | undefined} onChange={set("verticalAlign")} options={[["top", "Top"], ["center", "Middle"], ["bottom", "Bottom"], ["stretch", "Same height"]]} empty="Top (default)" />
          </Field>
          <Toggle id={id("rev")} label="Last column first when stacked" checked={p.reverseOnStack === true} onChange={(v) => set("reverseOnStack")(v || null)} />
        </Group>
      );
    case "column":
      return (
        <Group title="Column">
          <Field label="Width" htmlFor={id("w")} hint="Share of the row. Empty: columns share what's left equally.">
            <NumberInput id={id("w")} value={num(p.width)} onChange={set("width")} min={5} max={100} unit="%" placeholder="auto" />
          </Field>
          <Field label="Line up content" htmlFor={id("va")}>
            <SelectInput id={id("va")} value={p.verticalAlign as "top" | undefined} onChange={set("verticalAlign")} options={[["top", "Top"], ["center", "Middle"], ["bottom", "Bottom"]]} empty="Top (default)" />
          </Field>
        </Group>
      );
    case "tab_group":
      return (
        <Group title="Tabs">
          <Field label="Look" htmlFor={id("variant")}>
            <SelectInput id={id("variant")} value={p.variant as "underline" | undefined} onChange={set("variant")} options={[["underline", "Line under the open tab"], ["pills", "Pills"]]} empty="Line under the open tab (default)" />
          </Field>
          <Field label="Tab names" htmlFor={id("align")}>
            <SelectInput id={id("align")} value={p.align as "left" | undefined} onChange={set("align")} options={[["left", "Left"], ["center", "Centre"], ["right", "Right"], ["stretch", "Full width"]]} empty="Left (default)" />
          </Field>
          <p className="text-xs text-muted">
            {node.children?.length ?? 0} of {MAX_TABS} tabs. Click a tab&apos;s name on the page to open it and edit the name; drop any element into its panel.
          </p>
          {onAddPanel && (node.children?.length ?? 0) < MAX_TABS ? (
            <button type="button" onClick={onAddPanel} className="w-full rounded-md border border-control-border px-3 py-1.5 text-sm font-medium hover:bg-surface-muted">
              Add tab
            </button>
          ) : null}
        </Group>
      );
    case "tab":
      return (
        <Group title="Tab">
          <Field label="Name" htmlFor={id("label")}>
            <TextInput id={id("label")} value={str(p.label)} onChange={set("label")} placeholder="Tab" />
          </Field>
        </Group>
      );
    case "accordion":
      return (
        <Group title="Accordion">
          <Field label="Look" htmlFor={id("variant")}>
            <SelectInput id={id("variant")} value={p.variant as "boxed" | undefined} onChange={set("variant")} options={[["boxed", "Each item in a box"], ["lines", "Lines between items"]]} empty="Each item in a box (default)" />
          </Field>
          <Toggle id={id("excl")} label="Opening one item closes the others" checked={p.exclusive === true} onChange={(v) => set("exclusive")(v || null)} />
          <p className="text-xs text-muted">
            {node.children?.length ?? 0} of {MAX_ACCORDION_ITEMS} items. Click an item on the page to open it and edit its title; drop any element into it.
          </p>
          {onAddPanel && (node.children?.length ?? 0) < MAX_ACCORDION_ITEMS ? (
            <button type="button" onClick={onAddPanel} className="w-full rounded-md border border-control-border px-3 py-1.5 text-sm font-medium hover:bg-surface-muted">
              Add item
            </button>
          ) : null}
        </Group>
      );
    case "accordion_item":
      return (
        <Group title="Item">
          <Field label="Title" htmlFor={id("title")}>
            <TextInput id={id("title")} value={str(p.title)} onChange={set("title")} placeholder="Title" />
          </Field>
          <Toggle id={id("open")} label="Open when the page loads" checked={p.open === true} onChange={(v) => set("open")(v || null)} />
        </Group>
      );
    case "heading":
      return (
        <Group title="Headline">
          <RichTextBox
            inline
            label="Headline text"
            swatches={swatches}
            value={richValue(node)}
            onChange={(html) => {
              const { patch, key } = richPatch(node, html);
              onProps(patch, { key });
            }}
          />
          <Field label="Heading level" htmlFor={id("level")} hint="H1 is the page's main heading (one per page is best for Google).">
            <SelectInput id={id("level")} value={p.level === undefined ? undefined : (String(p.level) as "2")} onChange={(v) => set("level")(v ? Number(v) : null)} options={[1, 2, 3, 4, 5, 6].map((l) => [String(l), `H${l}`] as const)} empty="H2 (default)" />
          </Field>
          {href}
        </Group>
      );
    case "paragraph":
      return (
        <Group title="Paragraph">
          <RichTextBox value={str(p.html)} onChange={(html) => onProps({ html }, { key: "html" })} label="Paragraph text" swatches={swatches} />
        </Group>
      );
    case "button":
      return (
        <Group title="Button">
          <Field label="Text" htmlFor={id("label")}>
            <TextInput id={id("label")} value={str(p.label)} onChange={set("label")} />
          </Field>
          <Field label="Second line" htmlFor={id("sub")}>
            <TextInput id={id("sub")} value={str(p.sublabel)} onChange={set("sublabel")} placeholder="optional" />
          </Field>
          {/* Go to a link, open one of the page's pop-ups, scroll to a section or go to the next funnel step. */}
          <ClickActionField value={str(p.href)} onChange={(v) => onProps({ href: v || null }, { key: "href" })} sectionId={node.id} path="href" />
          <ToggleParts node={node} parts={parts} onProps={onProps} />
          <Toggle id={id("nt")} label="Open in a new tab" checked={p.newTab === true} onChange={(v) => set("newTab")(v || null)} />
          <Field label="Look" htmlFor={id("variant")}>
            <SelectInput id={id("variant")} value={p.variant as "primary" | undefined} onChange={set("variant")} options={[["primary", "Filled"], ["outline", "Outline"], ["ghost", "Soft"], ["link", "Text link"]]} empty="Filled (default)" />
          </Field>
          <Field label="Size" htmlFor={id("size")}>
            <SelectInput id={id("size")} value={p.size as "md" | undefined} onChange={set("size")} options={[["sm", "Small"], ["md", "Medium"], ["lg", "Large"], ["xl", "Extra large"]]} empty="Medium (default)" />
          </Field>
          <Toggle id={id("fw")} label="Full width" checked={p.fullWidth === true} onChange={(v) => set("fullWidth")(v || null)} />
          <Field label="Icon" htmlFor={id("icon")}>
            <IconPicker id={id("icon")} value={typeof p.icon === "string" && p.icon !== "none" ? p.icon : undefined} onChange={(v) => onProps({ icon: v }, { key: "icon" })} extra={[["", "None"]]} empty="None" />
          </Field>
          <Field label="Track click as Meta event" htmlFor={id("meta")} hint="e.g. Lead, InitiateCheckout, Schedule. Needs the page's Meta pixel.">
            <TextInput id={id("meta")} value={typeof p.metaEvent === "string" ? p.metaEvent : str((p.metaEvent as { name?: string } | undefined)?.name)} onChange={set("metaEvent")} placeholder="none" />
          </Field>
        </Group>
      );
    case "picture":
      return (
        <Group title="Image">
          <Field label="Image" htmlFor={id("src")}>
            <div className="flex items-center gap-1">
              <TextInput id={id("src")} value={str(p.src)} onChange={set("src")} placeholder="https://…" />
              <MediaPicker onPick={(url) => onProps({ src: url }, { key: "src" })} />
            </div>
          </Field>
          <Field label="Description (alt text)" htmlFor={id("alt")} hint="For screen readers and Google.">
            <TextInput id={id("alt")} value={str(p.alt)} onChange={set("alt")} />
          </Field>
          <Field label="Shape" htmlFor={id("aspect")}>
            <SelectInput id={id("aspect")} value={p.aspect as "auto" | undefined} onChange={set("aspect")} options={[["auto", "As uploaded"], ["1/1", "Square"], ["4/3", "4:3"], ["3/2", "3:2"], ["16/9", "16:9 wide"], ["3/4", "3:4 tall"], ["9/16", "9:16 story"]]} empty="As uploaded" />
          </Field>
          <Field label="Fit" htmlFor={id("fit")}>
            <SelectInput id={id("fit")} value={p.fit as "cover" | undefined} onChange={set("fit")} options={[["cover", "Fill (crop)"], ["contain", "Show all"]]} empty="Fill (default)" />
          </Field>
          <Field label="Caption" htmlFor={id("cap")}>
            <TextInput id={id("cap")} value={str(p.caption)} onChange={set("caption")} placeholder="optional" />
          </Field>
          <Toggle id={id("zoom")} label="Click to enlarge (full screen)" checked={p.zoom === true} onChange={(v) => set("zoom")(v || null)} />
          {p.zoom === true && p.href ? <p className="text-xs text-amber-700 dark:text-amber-400">The link below wins: clear it to enlarge on click.</p> : null}
          {href}
        </Group>
      );
    case "video_embed":
      return (
        <Group title="Video">
          <Field label="Video link" htmlFor={id("url")} hint="YouTube, Vimeo, Loom or an .mp4 from your Library.">
            <div className="flex items-center gap-1">
              <TextInput id={id("url")} value={str(p.url)} onChange={set("url")} placeholder="https://youtube.com/watch?v=…" />
              <MediaPicker kind="video" onPick={(url) => onProps({ url }, { key: "url" })} />
            </div>
          </Field>
          <Field label="Shape" htmlFor={id("aspect")}>
            <SelectInput id={id("aspect")} value={p.aspect as "16/9" | undefined} onChange={set("aspect")} options={[["16/9", "16:9 wide"], ["9/16", "9:16 vertical"], ["4/3", "4:3"], ["1/1", "Square"]]} empty="16:9 (default)" />
          </Field>
          {/* Options (docs/FUNNELS.md "Video options"); a default is stored as nothing. */}
          <Toggle id={id("autoplay")} label="Autoplay (muted)" checked={p.autoplay === true} onChange={(v) => onProps({ autoplay: v || null }, { key: "autoplay" })} />
          <Toggle id={id("loop")} label="Loop" checked={p.loop === true} onChange={(v) => onProps({ loop: v || null }, { key: "loop" })} />
          <Toggle id={id("controls")} label="Show controls" checked={p.controls !== false} onChange={(v) => onProps({ controls: v ? null : false }, { key: "controls" })} />
          <Toggle id={id("sticky")} label="Keep playing in a corner when scrolled past" checked={p.sticky === true} onChange={(v) => onProps({ sticky: v || null }, { key: "sticky" })} />
          {/* Border and glow (docs/FUNNELS.md "Video border and glow"): in the brand colour unless one is picked. */}
          <Toggle id={id("border")} label="Border" checked={p.border === true} onChange={(v) => onProps({ border: v || null }, { key: "border" })} />
          <Toggle id={id("glow")} label="Glow" checked={p.glow === true} onChange={(v) => onProps({ glow: v || null }, { key: "glow" })} />
          {p.border === true || p.glow === true ? (
            <>
              <Field label="Border and glow colour" htmlFor={id("borderColor")} hint={typeof p.borderColor === "string" && p.borderColor !== "brand" ? undefined : "The page's brand colour (follows it when it changes)."}>
                <div className="flex items-center gap-2">
                  <ColorInput id={id("borderColor")} value={typeof p.borderColor === "string" && p.borderColor !== "brand" ? p.borderColor : undefined} onChange={(v) => onProps({ borderColor: v }, { key: "borderColor" })} />
                  {typeof p.borderColor === "string" && p.borderColor !== "brand" ? (
                    <button type="button" className="shrink-0 text-xs text-brand underline" onClick={() => onProps({ borderColor: null }, { key: "borderColor" })}>
                      Brand colour
                    </button>
                  ) : null}
                </div>
              </Field>
              {p.border === true ? (
                <Field label="Border thickness" htmlFor={id("borderWidth")}>
                  <NumberInput id={id("borderWidth")} value={num(p.borderWidth)} onChange={set("borderWidth")} min={1} max={12} unit="px" placeholder="2" />
                </Field>
              ) : null}
            </>
          ) : null}
          {p.autoplay === true ? null : (
            <Field label="Cover image" htmlFor={id("cover")} hint="Shown until the visitor clicks play; the player loads only then, so the page opens faster.">
              <div className="flex items-center gap-1">
                <TextInput id={id("cover")} value={str(p.cover)} onChange={(v) => onProps({ cover: /^https:\/\/\S+$/.test(v.trim()) ? v.trim() : v.trim() ? undefined : null }, { key: "cover" })} placeholder="https://…" />
                <MediaPicker onPick={(url) => onProps({ cover: url }, { key: "cover" })} />
              </div>
            </Field>
          )}
        </Group>
      );
    case "list":
      return (
        <Group title="Bullet list">
          <Field label="Points" htmlFor={id("items")} hint="One per line.">
            <textarea
              id={id("items")}
              rows={5}
              value={Array.isArray(p.items) ? (p.items as string[]).join("\n") : ""}
              onChange={(e) => onProps({ items: e.target.value.split("\n").slice(0, 40) }, { key: "items" })}
              className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink outline-none focus:border-brand"
            />
          </Field>
          <Field label="Marker" htmlFor={id("marker")}>
            <IconPicker id={id("marker")} value={typeof p.marker === "string" ? p.marker : "check"} onChange={(v) => onProps({ marker: v }, { key: "marker" })} extra={[["dot", "Dot"], ["number", "Numbers"], ["none", "None"]]} />
          </Field>
        </Group>
      );
    case "icon":
      return (
        <Group title="Icon">
          <Field label="Icon" htmlFor={id("icon")}>
            <IconPicker id={id("icon")} value={typeof p.icon === "string" ? p.icon : "star"} onChange={(v) => onProps({ icon: v ?? "star" }, { key: "icon" })} />
          </Field>
          <Field label="Size" htmlFor={id("size")}>
            <NumberInput id={id("size")} value={num(p.size)} onChange={set("size")} min={8} max={400} unit="px" placeholder="40" />
          </Field>
          {href}
        </Group>
      );
    case "spacer":
      return (
        <Group title="Spacer">
          <Field label="Height" htmlFor={id("h")}>
            <NumberInput id={id("h")} value={num(p.height)} onChange={set("height")} min={0} max={1000} step={4} unit="px" placeholder="40" />
          </Field>
        </Group>
      );
    default:
      return <p className="p-3 text-sm text-muted">Nothing to set here.</p>;
  }
}

const STYLE_FOR: Record<string, { text: boolean; box: boolean; layout: boolean }> = {
  section: { text: true, box: true, layout: true },
  row: { text: false, box: true, layout: true },
  column: { text: true, box: true, layout: true },
  tab_group: { text: true, box: true, layout: false },
  tab: { text: true, box: true, layout: true },
  accordion: { text: true, box: true, layout: false },
  accordion_item: { text: true, box: true, layout: false },
  heading: { text: true, box: true, layout: false },
  paragraph: { text: true, box: true, layout: false },
  button: { text: true, box: true, layout: false },
  picture: { text: false, box: true, layout: false },
  video_embed: { text: false, box: true, layout: false },
  list: { text: true, box: true, layout: false },
  icon: { text: true, box: true, layout: false },
  spacer: { text: false, box: false, layout: false },
};

function StyleFields({
  node,
  device,
  swatches,
  onProps,
  onClearOverride,
}: {
  node: PageNode;
  device: Device;
  swatches: string[];
  onProps: (patch: Props, opts: { device?: Device; key: string; group?: boolean }) => void;
  onClearOverride: (key: string) => void;
}) {
  if (isBlockType(node.type)) {
    return (
      <>
        <Group title="Background">
          <Field label="Background preset" htmlFor={`f-${node.id}-tone`}>
            <SelectInput id={`f-${node.id}-tone`} value={node.props.tone as "soft" | undefined} onChange={(v) => onProps({ tone: v }, { key: "tone", group: true })} options={[["soft", "Soft brand tint"], ["brand", "Brand colour"], ["dark", "Dark"], ["light", "Light"]]} empty="None" />
          </Field>
          <p className="text-xs text-muted">
            Ready-made sections take their look from the page theme{node.type === "booking" ? ", changed below" : ""}. Hide them per device, or give them CSS of their own, under Advanced.
          </p>
        </Group>
        {node.type === "booking" ? <BookingLookFields node={node} device={device} swatches={swatches} onProps={onProps} onClearOverride={onClearOverride} /> : null}
      </>
    );
  }
  const style = (resolveProps(node, device).style ?? {}) as Record<string, unknown>;
  const over = (k: string): Overrides => ({
    tablet: (node.responsive?.tablet?.style as Record<string, unknown> | undefined)?.[k] !== undefined,
    mobile: (node.responsive?.mobile?.style as Record<string, unknown> | undefined)?.[k] !== undefined,
  });
  const reset = (k: string) => (device !== "desktop" && over(k)[device] ? () => onClearOverride(`style.${k}`) : undefined);
  const set = (k: string) => (v: unknown) => onProps({ style: { [k]: v } }, { device, key: `style.${k}` });
  const f = (k: string, label: string, input: ReactNode, hint?: string) => (
    <Field label={label} htmlFor={`s-${node.id}-${k}`} overrides={over(k)} onReset={reset(k)} hint={hint}>
      {input}
    </Field>
  );
  const kinds = STYLE_FOR[node.type] ?? { text: true, box: true, layout: false };
  const Icon = DEVICE_ICONS[device];
  return (
    <div>
      <p className="flex items-center gap-1.5 border-b border-line bg-surface-muted px-3 py-2 text-xs text-muted">
        <Icon className="size-3.5" /> {device === "desktop" ? "Changes apply to every screen size unless a smaller one changes them." : `Changes apply to ${DEVICE_NAMES[device].toLowerCase()}${device === "tablet" ? " and phones" : ""} only.`}
      </p>
      {kinds.text ? (
        <Group title="Text">
          {f("color", "Text colour", <ColorInput id={`s-${node.id}-color`} value={str(style.color) || undefined} onChange={set("color")} swatches={swatches} />)}
          <div className="grid grid-cols-2 gap-2">
            {f("fontSize", "Size", <NumberInput id={`s-${node.id}-fontSize`} value={num(style.fontSize)} onChange={set("fontSize")} min={6} max={200} unit="px" />)}
            {f("fontWeight", "Weight", <SelectInput id={`s-${node.id}-fontWeight`} value={style.fontWeight === undefined ? undefined : (String(style.fontWeight) as "400")} onChange={(v) => set("fontWeight")(v ? Number(v) : null)} options={[["300", "Light"], ["400", "Regular"], ["500", "Medium"], ["600", "Semibold"], ["700", "Bold"], ["800", "Extra bold"], ["900", "Black"]]} empty="Default" />)}
            {f("lineHeight", "Line height", <NumberInput id={`s-${node.id}-lineHeight`} value={num(style.lineHeight)} onChange={set("lineHeight")} min={0.6} max={4} step={0.05} />)}
            {f("letterSpacing", "Letter spacing", <NumberInput id={`s-${node.id}-letterSpacing`} value={num(style.letterSpacing)} onChange={set("letterSpacing")} min={-10} max={40} step={0.5} unit="px" />)}
          </div>
          {f(
            "textAlign",
            "Align",
            <Segmented
              label="Align"
              value={style.textAlign as "left" | undefined}
              onChange={set("textAlign")}
              options={[["left", <AlignLeft key="l" />, "Left"], ["center", <AlignCenter key="c" />, "Centre"], ["right", <AlignRight key="r" />, "Right"], ["justify", <AlignJustify key="j" />, "Justify"]]}
            />,
          )}
          {f("textTransform", "Letters", <SelectInput id={`s-${node.id}-textTransform`} value={style.textTransform as "none" | undefined} onChange={set("textTransform")} options={[["none", "As typed"], ["uppercase", "UPPERCASE"], ["lowercase", "lowercase"], ["capitalize", "Capitalised"]]} empty="Default" />)}
          {f("textShadow", "Text shadow", <SelectInput id={`s-${node.id}-textShadow`} value={style.textShadow as "none" | undefined} onChange={set("textShadow")} options={[["none", "None"], ["soft", "Soft"], ["strong", "Strong"], ["glow", "Glow (brand colour)"]]} empty="Default" />)}
          {f("fontFamily", "Google font", <TextInput id={`s-${node.id}-fontFamily`} value={str(style.fontFamily)} onChange={(v) => set("fontFamily")(v.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 40) || null)} placeholder="page font" />, "Any font from fonts.google.com, e.g. Poppins.")}
        </Group>
      ) : null}
      {kinds.box ? (
        <Group title="Background and border">
          {f("background", node.type === "button" ? "Button colour" : "Background colour", <ColorInput id={`s-${node.id}-background`} value={str(style.background) || undefined} onChange={set("background")} swatches={swatches} />)}
          {node.type !== "button" && node.type !== "picture" ? (
            <>
              {f(
                "backgroundImage",
                "Background image",
                <div className="flex items-center gap-1">
                  <TextInput id={`s-${node.id}-backgroundImage`} value={str(style.backgroundImage)} onChange={(v) => set("backgroundImage")(v || null)} placeholder="https://…" />
                  <MediaPicker onPick={(url) => set("backgroundImage")(url)} />
                </div>,
              )}
              {node.type === "section" || node.type === "row" || node.type === "column" ? (
                <Field label="Background video" htmlFor={`s-${node.id}-bgVideo`} hint="An .mp4 or .webm link: plays muted and looped, on every device. The image shows while it loads.">
                  <div className="flex items-center gap-1">
                    <TextInput id={`s-${node.id}-bgVideo`} value={str(node.props.backgroundVideo)} onChange={(v) => onProps({ backgroundVideo: /^https:\/\/\S+\.(mp4|webm)(\?\S*)?$/i.test(v.trim()) ? v.trim() : v.trim() ? undefined : null }, { key: "backgroundVideo", group: true })} placeholder="https://….mp4" />
                    <MediaPicker kind="video" onPick={(url) => /^https:\/\/\S+\.(mp4|webm)(\?\S*)?$/i.test(url) && onProps({ backgroundVideo: url }, { key: "backgroundVideo", group: true })} />
                  </div>
                </Field>
              ) : null}
              {style.backgroundImage ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    {f("backgroundSize", "Image size", <SelectInput id={`s-${node.id}-backgroundSize`} value={style.backgroundSize as "cover" | undefined} onChange={set("backgroundSize")} options={[["cover", "Fill (crop)"], ["contain", "Show all"], ["auto", "Actual size"]]} empty="Fill (default)" />)}
                    {f("backgroundPosition", "Image position", <SelectInput id={`s-${node.id}-backgroundPosition`} value={style.backgroundPosition as "center" | undefined} onChange={set("backgroundPosition")} options={[["center", "Centre"], ["top", "Top"], ["bottom", "Bottom"], ["left", "Left"], ["right", "Right"]]} empty="Centre (default)" />)}
                  </div>
                  {f("backgroundFixed", "Scrolling", <Toggle id={`s-${node.id}-backgroundFixed`} label="Fixed while scrolling (parallax)" checked={style.backgroundFixed === true} onChange={(v) => set("backgroundFixed")(v || null)} />, "Phones scroll it normally.")}
                </>
              ) : null}
              {style.backgroundImage || node.props.backgroundVideo ? f("overlay", node.props.backgroundVideo ? "Overlay on the video" : "Overlay on the image", <ColorInput id={`s-${node.id}-overlay`} value={str(style.overlay) || undefined} onChange={set("overlay")} />, "Use a see-through colour like #00000080.") : null}
            </>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            {f("radius", "Corners", <NumberInput id={`s-${node.id}-radius`} value={num(style.radius)} onChange={set("radius")} min={0} max={999} unit="px" />)}
            {f("borderWidth", "Border", <NumberInput id={`s-${node.id}-borderWidth`} value={num(style.borderWidth)} onChange={set("borderWidth")} min={0} max={40} unit="px" />)}
          </div>
          {num(style.borderWidth) ? f("borderColor", "Border colour", <ColorInput id={`s-${node.id}-borderColor`} value={str(style.borderColor) || undefined} onChange={set("borderColor")} swatches={swatches} />) : null}
          {f("shadow", "Shadow", <SelectInput id={`s-${node.id}-shadow`} value={style.shadow as "none" | undefined} onChange={set("shadow")} options={[["none", "None"], ["sm", "Small"], ["md", "Medium"], ["lg", "Large"], ["xl", "Extra large"]]} empty="Default" />)}
          {f("opacity", "Opacity", <NumberInput id={`s-${node.id}-opacity`} value={num(style.opacity)} onChange={set("opacity")} min={0} max={1} step={0.05} placeholder="1" />)}
        </Group>
      ) : null}
      <Group title="Spacing and size">
        {node.type !== "spacer" ? f("padding", "Padding (inside)", <BoxInput label="Padding" value={style.padding as number[] | undefined} onChange={set("padding")} />) : null}
        {f("margin", "Margin (outside)", <BoxInput label="Margin" value={style.margin as number[] | undefined} onChange={set("margin")} min={-600} />)}
        <div className="grid grid-cols-2 gap-2">
          {f("width", "Width", <TextInput id={`s-${node.id}-width`} value={str(style.width)} onChange={(v) => set("width")(/^(auto|\d{1,4}(\.\d+)?(px|%|vw|vh|rem|em))$/.test(v) ? v : v ? undefined : null)} placeholder="auto" />, '"100%", "320px"')}
          {f("maxWidth", "Max width", <NumberInput id={`s-${node.id}-maxWidth`} value={num(style.maxWidth)} onChange={set("maxWidth")} min={0} max={4000} unit="px" />)}
          {f("minHeight", "Min height", <NumberInput id={`s-${node.id}-minHeight`} value={num(style.minHeight)} onChange={set("minHeight")} min={0} max={3000} unit="px" />)}
          {isBlockType(node.type) || node.type === "section" ? null : (
            <>
              {f("rotate", "Rotate", <NumberInput id={`s-${node.id}-rotate`} value={num(style.rotate)} onChange={set("rotate")} min={-180} max={180} unit="°" placeholder="0" />)}
              {f("skewX", "Slant sideways", <NumberInput id={`s-${node.id}-skewX`} value={num(style.skewX)} onChange={set("skewX")} min={-45} max={45} unit="°" placeholder="0" />)}
              {f("skewY", "Slant up / down", <NumberInput id={`s-${node.id}-skewY`} value={num(style.skewY)} onChange={set("skewY")} min={-45} max={45} unit="°" placeholder="0" />)}
            </>
          )}
          {kinds.layout ? f("gap", "Gap", <NumberInput id={`s-${node.id}-gap`} value={num(style.gap)} onChange={set("gap")} min={0} max={400} unit="px" />) : null}
        </div>
      </Group>
    </div>
  );
}

export type SaveFor = {
  onTemplate: (name: string) => Promise<boolean>;
  onGlobal: (name: string) => Promise<boolean>;
  onDetach: () => void;
  /** The global section this part sits in (a copy of the builder's own parts), if any. */
  inGlobal?: string | null;
};

function SaveForLater({ node, saved }: { node: PageNode; saved: SaveFor }) {
  const [name, setName] = useState(() => node.name ?? nodeLabel(node));
  const [busy, setBusy] = useState(false);
  const run = async (fn: (name: string) => Promise<boolean>) => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await fn(name.trim());
    } finally {
      setBusy(false);
    }
  };
  if (saved.inGlobal)
    return (
      <Group title="Saved section">
        <p className="text-xs text-muted">This is part of the global section &ldquo;{saved.inGlobal}&rdquo;: changes here change it on every page that uses it.</p>
      </Group>
    );
  if (node.globalId)
    return (
      <Group title="Saved section">
        <p className="text-xs text-muted">This is a global section: changes here change it on every page that uses it.</p>
        <button type="button" onClick={saved.onDetach} className="mt-2 rounded-md border border-control-border px-2 py-1 text-xs font-medium hover:bg-surface-muted">
          Detach (make this copy this page&apos;s own)
        </button>
      </Group>
    );
  return (
    <Group title="Save for later">
      <Field label="Name" htmlFor={`a-${node.id}-saved-name`}>
        <TextInput id={`a-${node.id}-saved-name`} value={name} onChange={setName} />
      </Field>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => run(saved.onTemplate)} className="rounded-md border border-control-border px-2 py-1 text-xs font-medium hover:bg-surface-muted disabled:opacity-50">
          Save as template
        </button>
        <button type="button" disabled={busy} onClick={() => run(saved.onGlobal)} className="rounded-md border border-control-border px-2 py-1 text-xs font-medium hover:bg-surface-muted disabled:opacity-50">
          Make global
        </button>
      </div>
      <p className="mt-1.5 text-xs text-muted">Templates are copied onto pages from Saved. A global section stays the same on every page that uses it.</p>
    </Group>
  );
}

function AdvancedFields({ node, onProps, onHidden, onGate, onRename, onCss, saved }: { node: PageNode; onProps: (patch: Props, opts: { key: string }) => void; onHidden: (device: Device, hidden: boolean) => void; onGate?: (on: boolean) => void; onRename: (name: string) => void; onCss: (css: string) => void; saved: SaveFor }) {
  const [attrText, setAttrText] = useState(() => Object.entries((node.props.attrs as Record<string, string> | undefined) ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"));
  const block = isBlockType(node.type);
  return (
    <div>
      <Group title="Show on">
        <div className="grid grid-cols-3 gap-1">
          {DEVICES.map((d) => {
            const Icon = DEVICE_ICONS[d];
            const hidden = node.hidden?.[d] === true;
            return (
              <button
                key={d}
                type="button"
                aria-pressed={!hidden}
                onClick={() => onHidden(d, !hidden)}
                className={cn("flex flex-col items-center gap-1 rounded-md border px-2 py-2 text-xs", hidden ? "border-line text-muted line-through" : "border-brand bg-brand-soft text-brand")}
              >
                <Icon className="size-4" />
                {DEVICE_NAMES[d]}
                {hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              </button>
            );
          })}
        </div>
      </Group>
      {onGate && node.type !== "vsl_watch" ? (
        <Group title="Locked video">
          <Toggle id={`a-${node.id}-gate`} label="Hide until video unlocks" checked={node.hideUntilVideoUnlocks === true} onChange={onGate} />
          <p className="mt-1.5 text-xs text-muted">
            On a page with a locked video (paid VSL), this part isn&apos;t sent to the visitor until they&apos;ve watched enough to unlock the video&apos;s button; then it appears here, without a reload. Returning buyers see it straight away. The editor marks it with a dashed outline.
          </p>
        </Group>
      ) : null}
      {node.type === "button" ? <HoverFields node={node} onProps={onProps} /> : null}
      {block ? null : <AnimationFields node={node} onProps={onProps} />}
      <Group title="Name in Layers">
        <TextInput value={node.name ?? ""} onChange={onRename} placeholder={nodeLabel({ type: node.type })} />
      </Group>
      {block ? null : (
        <Group title="Code">
          <Field label="Anchor id" htmlFor={`a-${node.id}-anchor`} hint='Links to "#this-id" scroll here.'>
            <TextInput id={`a-${node.id}-anchor`} value={str(node.props.anchor)} onChange={(v) => onProps({ anchor: v.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || null }, { key: "anchor" })} placeholder="e.g. pricing" />
          </Field>
          <Field label="CSS classes" htmlFor={`a-${node.id}-class`} hint={`Its own class, for the page's Custom CSS (Theme): .${nodeClass(node.id)}`}>
            <TextInput id={`a-${node.id}-class`} value={str(node.props.className)} onChange={(v) => onProps({ className: v.replace(/[^A-Za-z0-9_\- ]/g, "").slice(0, 200) || null }, { key: "className" })} />
          </Field>
          <Field label="Attributes" htmlFor={`a-${node.id}-attrs`} hint="One per line: data-… or aria-… = value">
            <textarea
              id={`a-${node.id}-attrs`}
              rows={3}
              value={attrText}
              onChange={(e) => {
                setAttrText(e.target.value);
                const attrs: Record<string, string> = {};
                for (const line of e.target.value.split("\n")) {
                  const m = /^\s*((?:data|aria)-[a-z0-9-]{1,40})\s*=\s*(.*)$/.exec(line);
                  if (m) attrs[m[1]!] = m[2]!.slice(0, 500);
                }
                onProps({ attrs: Object.keys(attrs).length ? attrs : null }, { key: "attrs" });
              }}
              className="w-full rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-brand"
            />
          </Field>
        </Group>
      )}
      <Group title="Custom CSS">
        <NodeCssField node={node} onCss={onCss} />
      </Group>
      <SaveForLater node={node} saved={saved} />
    </div>
  );
}

/**
 * The part's own CSS (docs/FUNNELS.md "Element CSS"), drawn inside its class's rule wherever the page is drawn (canvas,
 * previews, live): declarations style the part, nested rules what's inside it. Saved while it can be used
 * (nodeCssProblem), else the field says why and the part keeps the last CSS that could.
 */
function NodeCssField({ node, onCss }: { node: PageNode; onCss: (css: string) => void }) {
  const [draft, setDraft] = useState(node.css ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const id = `a-${node.id}-css`;
  const example =
    node.type === "booking"
      ? "& .asr-bk-times::-webkit-scrollbar { width: 6px }\n& .asr-bk-times::-webkit-scrollbar-thumb { background: #b2f64d; border-radius: 99px }\n& .asr-bk-slot:hover { background: #b2f64d22 }"
      : "border-radius: 24px;\n&:hover { transform: translateY(-2px) }\n& h2 { letter-spacing: .02em }\n@media (max-width: 767px) { padding: 16px }";
  return (
    <div className="space-y-1">
      <textarea
        id={id}
        rows={6}
        spellCheck={false}
        value={draft}
        placeholder={example}
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-note`}
        aria-label="This part's CSS"
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          const p = v.trim() ? nodeCssProblem(v.trim()) : null;
          setProblem(p);
          if (!p) onCss(v.trim());
        }}
        className="w-full rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-brand"
      />
      <p id={`${id}-note`} className={cn("text-[11px]", problem ? "text-red-600" : "text-muted")}>
        {problem ??
          `For .${nodeClass(node.id)} only: declarations style this part, nested rules (& .x {…}, &:hover {…}, @media … {…}) what's inside it.${node.type === "booking" ? " The calendar's parts: .asr-bk-card, .asr-bk-day, .asr-bk-times, .asr-bk-slot, .asr-bk-btn, .asr-bk-steps…" : ""} Loads nothing: no url(), @import or <.`}
      </p>
    </div>
  );
}

const EASING_LABELS: Record<(typeof EASINGS)[number], string> = { linear: "Linear", "ease-in": "Ease in", "ease-out": "Ease out", "ease-in-out": "Ease in and out" };

/** Entrance and loop animations (docs/FUNNELS.md "Animations"). */
function AnimationFields({ node, onProps }: { node: PageNode; onProps: (patch: Props, opts: { key: string }) => void }) {
  const a = (node.props.animation && typeof node.props.animation === "object" ? node.props.animation : {}) as Record<string, unknown>;
  // Props merge key by key (null removes one); with neither an entrance nor a loop left the animation goes.
  const set = (key: string) => (v: unknown) => {
    const next = { ...a, [key]: v ?? undefined };
    onProps({ animation: next.entrance || next.loop ? { [key]: v ?? null } : null }, { key: "animation" });
  };
  const id = (k: string) => `an-${node.id}-${k}`;
  const entrance = typeof a.entrance === "string" ? (a.entrance as Entrance) : undefined;
  return (
    <Group title="Animation">
      <Field label="Entrance" htmlFor={id("in")} hint="Plays once when it scrolls into view.">
        <SelectInput id={id("in")} value={entrance} onChange={set("entrance")} options={ENTRANCES.map((e) => [e, ENTRANCE_LABELS[e]] as const)} empty="None" />
      </Field>
      {entrance ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Duration" htmlFor={id("dur")}>
              <NumberInput id={id("dur")} value={typeof a.duration === "number" ? a.duration : undefined} onChange={set("duration")} min={0.1} max={3} step={0.1} unit="s" placeholder="0.8" />
            </Field>
            <Field label="Delay" htmlFor={id("delay")}>
              <NumberInput id={id("delay")} value={typeof a.delay === "number" ? a.delay : undefined} onChange={set("delay")} min={0} max={5} step={0.1} unit="s" placeholder="0" />
            </Field>
          </div>
          <Field label="Easing" htmlFor={id("ease")}>
            <SelectInput id={id("ease")} value={a.easing as (typeof EASINGS)[number] | undefined} onChange={set("easing")} options={EASINGS.map((e) => [e, EASING_LABELS[e]] as const)} empty="Ease out (default)" />
          </Field>
          {entrance === "zoom-in" ? (
            <Field label="Starts at size" htmlFor={id("scale")}>
              <NumberInput id={id("scale")} value={typeof a.scale === "number" ? a.scale : undefined} onChange={set("scale")} min={0.5} max={2} step={0.1} unit="×" placeholder="0.6" />
            </Field>
          ) : null}
        </>
      ) : null}
      <Field label="Loop" htmlFor={id("loop")} hint="Repeats while it's on the page.">
        <SelectInput id={id("loop")} value={a.loop as Loop | undefined} onChange={set("loop")} options={LOOPS.map((l) => [l, LOOP_LABELS[l]] as const)} empty="None" />
      </Field>
    </Group>
  );
}

/** A button's hover effect on computers (docs/FUNNELS.md "Animations"). */
function HoverFields({ node, onProps }: { node: PageNode; onProps: (patch: Props, opts: { key: string }) => void }) {
  const h = (node.props.hover && typeof node.props.hover === "object" ? node.props.hover : {}) as Record<string, unknown>;
  const effect = typeof h.effect === "string" ? (h.effect as HoverEffect) : undefined;
  const set = (key: string) => (v: unknown) => onProps({ hover: key === "effect" && !v ? null : { [key]: v ?? null } }, { key: "hover" });
  const id = (k: string) => `hv-${node.id}-${k}`;
  return (
    <Group title="Hover">
      <Field label="Effect" htmlFor={id("effect")} hint="On computers; phones don't hover.">
        <SelectInput id={id("effect")} value={effect} onChange={set("effect")} options={HOVER_EFFECTS.map((e) => [e, HOVER_LABELS[e]] as const)} empty="Lift a little (default)" />
      </Field>
      {effect && effect !== "none" ? (
        <Field label="Duration" htmlFor={id("dur")}>
          <NumberInput id={id("dur")} value={typeof h.duration === "number" ? h.duration : undefined} onChange={set("duration")} min={0.1} max={3} step={0.1} unit="s" placeholder="0.3" />
        </Field>
      ) : null}
      {effect && HOVER_USES_COLOR.has(effect) ? (
        <Field label="Colour" htmlFor={id("color")} hint="Empty: the brand colour.">
          <ColorInput id={id("color")} value={typeof h.color === "string" && h.color !== "brand" ? h.color : undefined} onChange={set("color")} />
        </Field>
      ) : null}
    </Group>
  );
}

export type PagePart = { id: string; label: string; depth: number; hidden: boolean };

/** A part's name in pickers: its Layers name, or its type and a bit of its text. */
export function partLabel(n: PageNode): string {
  const text = n.type === "heading" ? str(n.props.text) : n.type === "button" ? str(n.props.label) : n.type === "paragraph" ? str(n.props.html).replace(/<[^>]*>/g, " ") : "";
  const snippet = text.replace(/\s+/g, " ").trim().slice(0, 32);
  return n.name || (snippet ? `${nodeLabel(n)}: ${snippet}` : nodeLabel(n));
}

/**
 * "Show or hide parts" (docs/FUNNELS.md "Show and hide on click"): on click the button hides some parts and shows
 * others instead of following its link. A part to show must start hidden (Advanced → Show on).
 */
function ToggleParts({ node, parts, onProps }: { node: PageNode; parts: PagePart[]; onProps: (patch: Props, opts: { key: string }) => void }) {
  const t = (node.props.toggle && typeof node.props.toggle === "object" ? node.props.toggle : {}) as { show?: string[]; hide?: string[] };
  const lists = { show: (t.show ?? []).filter((x) => typeof x === "string"), hide: (t.hide ?? []).filter((x) => typeof x === "string") };
  const save = (next: { show: string[]; hide: string[] }) =>
    onProps({ toggle: next.show.length || next.hide.length ? { show: next.show.length ? next.show : null, hide: next.hide.length ? next.hide : null } : null }, { key: "toggle" });
  const byId = new Map(parts.map((p) => [p.id, p]));
  const [open, setOpen] = useState(lists.show.length > 0 || lists.hide.length > 0);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="self-start text-xs font-medium text-brand hover:underline">
        Show or hide parts on click…
      </button>
    );
  const picker = (kind: "show" | "hide", label: string, hint: string) => (
    <Field label={label} htmlFor={`tg-${node.id}-${kind}`} hint={hint}>
      <div className="flex flex-col gap-1">
        {lists[kind].map((pid) => (
          <span key={pid} className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2 py-1 text-xs">
            <span className="truncate">{byId.get(pid)?.label ?? "A part no longer on the page"}</span>
            <button type="button" aria-label={`Remove ${byId.get(pid)?.label ?? pid}`} onClick={() => save({ ...lists, [kind]: lists[kind].filter((x) => x !== pid) })} className="text-muted hover:text-ink">
              ×
            </button>
          </span>
        ))}
        <select
          id={`tg-${node.id}-${kind}`}
          value=""
          onChange={(e) => e.target.value && save({ ...lists, [kind]: [...lists[kind], e.target.value].slice(0, 30) })}
          className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink outline-none focus:border-brand"
        >
          <option value="">Add a part…</option>
          {parts
            .filter((p) => p.id !== node.id && !lists[kind].includes(p.id) && (kind === "hide" || p.hidden))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {"\u00a0\u00a0".repeat(p.depth)}
                {p.label}
              </option>
            ))}
        </select>
      </div>
    </Field>
  );
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line p-2">
      <p className="text-xs font-medium text-ink">On click, instead of the link:</p>
      {picker("hide", "Hide", "Any part of the page.")}
      {picker("show", "Show", "Parts hidden under Advanced → Show on.")}
    </div>
  );
}
