"use client";

import { BOOKING_LOOK_SIZES } from "@asr/core/page-tree/booking-look";
import type { Device, PageNode } from "@asr/core/page-tree/types";
import { resolveProps } from "@asr/core/page-tree/walk";
import type { ReactNode } from "react";
import { ColorInput, Field, Group, NumberInput, SelectInput, TextInput, Toggle, type Overrides } from "./fields";

type Props = Record<string, unknown>;
type Size = keyof typeof BOOKING_LOOK_SIZES;

/**
 * A booking calendar block's own look (docs/FUNNELS.md "Booking calendar look"), per screen size like the other Style
 * settings: its scrollbar, time buttons, days, card, lines and font, steps and buttons. Empty fields keep the
 * theme-matched default. Saved in the block's `look`; drawn by the page tree's style sheet, so the canvas, previews and
 * the live page match.
 */
export function BookingLookFields({
  node,
  device,
  swatches,
  onProps,
  onClearOverride,
}: {
  node: PageNode;
  device: Device;
  swatches: string[];
  onProps: (patch: Props, opts: { device?: Device; key: string }) => void;
  onClearOverride: (key: string) => void;
}) {
  const look = (resolveProps(node, device).look ?? {}) as Record<string, unknown>;
  const over = (k: string): Overrides => ({
    tablet: (node.responsive?.tablet?.look as Props | undefined)?.[k] !== undefined,
    mobile: (node.responsive?.mobile?.look as Props | undefined)?.[k] !== undefined,
  });
  const reset = (k: string) => (device !== "desktop" && over(k)[device] ? () => onClearOverride(`look.${k}`) : undefined);
  const set = (k: string) => (v: unknown) => onProps({ look: { [k]: v === "" || v === undefined ? null : v } }, { device, key: `look.${k}` });
  const id = (k: string) => `bk-${node.id}-${k}`;
  const field = (k: string, label: string, input: ReactNode, hint?: string) => (
    <Field key={k} label={label} htmlFor={id(k)} overrides={over(k)} onReset={reset(k)} hint={hint}>
      {input}
    </Field>
  );
  const color = (k: string, label: string, hint?: string) => field(k, label, <ColorInput id={id(k)} value={typeof look[k] === "string" ? (look[k] as string) : undefined} onChange={set(k)} swatches={swatches} />, hint);
  const size = (k: Size, label: string, placeholder: string, hint?: string) => {
    const [min, max] = BOOKING_LOOK_SIZES[k];
    return field(k, label, <NumberInput id={id(k)} value={typeof look[k] === "number" ? (look[k] as number) : undefined} onChange={set(k)} min={min} max={max} unit="px" placeholder={placeholder} />, hint);
  };
  return (
    <>
      <Group title="Calendar colours and font">
        {color("accent", "Calendar colour", "The chosen day, buttons and scrollbar. Default: the page's brand colour.")}
        <div className="grid grid-cols-2 gap-2">
          {color("textColor", "Text")}
          {color("mutedColor", "Secondary text")}
        </div>
        {color("lineColor", "Lines and borders")}
        {field("fontFamily", "Font", <TextInput id={id("fontFamily")} value={typeof look.fontFamily === "string" ? look.fontFamily : ""} onChange={(v) => set("fontFamily")(v.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 40) || null)} placeholder="page font" />, "Use one of the page's fonts (Theme) so it loads.")}
      </Group>
      <Group title="Card" defaultOpen={false}>
        {color("cardBackground", "Background")}
        <div className="grid grid-cols-2 gap-2">
          {color("cardBorderColor", "Border colour")}
          {size("cardBorderWidth", "Border width", "0")}
          {size("cardRadius", "Corners", "24")}
          {size("cardPadding", "Padding", "32")}
        </div>
        {field("cardShadow", "Shadow", <SelectInput id={id("cardShadow")} value={look.cardShadow as "none" | undefined} onChange={set("cardShadow")} options={[["none", "None"], ["sm", "Small"], ["md", "Medium"], ["lg", "Large"], ["xl", "Extra large"]]} empty="Default" />)}
      </Group>
      <Group title="Days" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-2">
          {color("dayBackground", "Open day")}
          {color("dayText", "Open day text")}
          {color("selectedDayBackground", "Chosen day")}
          {color("selectedDayText", "Chosen day text")}
        </div>
        {size("dayRadius", "Corners", "999")}
      </Group>
      <Group title="Time buttons" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-2">
          {color("slotBackground", "Background")}
          {color("slotText", "Text")}
          {color("slotBorderColor", "Border")}
          {size("slotBorderWidth", "Border width", "1")}
          {color("slotHoverBackground", "Hover background")}
          {color("slotHoverText", "Hover text")}
          {color("slotHoverBorderColor", "Hover border")}
          {size("slotRadius", "Corners", "12")}
        </div>
        {size("timesMaxHeight", "List height (wide screens)", "336", "Taller lists scroll.")}
      </Group>
      <Group title="Scrollbar" defaultOpen={false}>
        <p className="text-[11px] text-muted">The list of times scrolls on wide screens. By default its scrollbar is thin and rounded in the calendar colour on a clear track.</p>
        <div className="grid grid-cols-2 gap-2">
          {size("scrollbarWidth", "Width", "6", "0 hides it.")}
          {size("scrollbarRadius", "Corners", "999")}
          {color("scrollbarThumb", "Thumb")}
          {color("scrollbarThumbHover", "Thumb on hover")}
        </div>
        {color("scrollbarTrack", "Track", "Default: clear (transparent).")}
      </Group>
      <Group title="Steps and buttons" defaultOpen={false}>
        <Field label="Steps" htmlFor={id("showSteps")} overrides={over("showSteps")} onReset={reset("showSteps")}>
          <Toggle id={id("showSteps")} label="Show Date & time › Your details › Confirmed" checked={look.showSteps !== false} onChange={(v) => set("showSteps")(v ? null : false)} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          {color("stepBackground", "Step colour")}
          {color("stepText", "Step number")}
          {color("buttonBackground", "Button")}
          {color("buttonText", "Button text")}
          {size("buttonRadius", "Button corners", "12")}
          {color("inputBackground", "Input fill")}
        </div>
        {color("stepLineColor", "Step lines")}
      </Group>
    </>
  );
}
