"use client";

import { mapLinks, safeHref, safeImageUrl, type ButtonEvents } from "@asr/core/page-links";
import { trackClick } from "./track-click";
import { ANIMATION_SCRIPT, treeHasAnimation } from "@asr/core/page-tree/animation";
import { TOGGLE_SCRIPT, treeHasToggle } from "@asr/core/page-tree/toggle";
import { safeCustomCss } from "@asr/core/page-tree/custom-css";
import type { PageNode } from "@asr/core/page-tree/types";
import { isBlockType, isVslGated, isVslGateMarker, nodeClass, sectionFromNode, walkTree } from "@asr/core/page-tree/walk";
import { TreeRenderContext, type TreeRender } from "./tree-context";
import { pageFonts } from "@asr/core/fonts";
import { cleanPageTokens, isDarkHex, pageTokenVars } from "@asr/core/page-tokens";
import type { PageContent, SectionTone, StoredSection } from "@asr/core/page-schema";
import { pagePopups, popupIdFromHref } from "@asr/core/page-popup-links";
import { SOCIAL_NETWORKS } from "@asr/core/social-networks";
import {
  Award, Calendar, Check, ChevronLeft, ChevronRight, Clock, Heart, ImageIcon, Leaf, MapPin, Menu, Phone, Rocket, Shield, Smile, Sparkles, Star, Trophy, Users, X, Zap,
  type LucideIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { preconnect } from "react-dom";
import { createContext, Fragment, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { BookingCalendarData } from "../booking/booking-widget";
import { BookedTimeCard } from "../booking/booked-time-card";
import { CodeBlock } from "./code-block";
import { VslOwnButton, VslWatchBlock, type VslReveal, type VslWatchClient } from "./vsl-watch";
import { newTabProps, usePageHost } from "./link-target";
import { videoFrameShadow } from "@asr/core/page-tree/video";
import type { PageLook } from "@asr/core/form-theme";
import { orderHeading, orderMoney, SAMPLE_ORDER, type OrderConfirmation } from "@asr/core/order-summary";
import type { PublicFormData } from "../forms/public-form";
import { cn } from "../ui/cn";
import type { PageImages } from "@asr/core/image-variants-shared";
import { storedSrcSet, thumbSrcSet } from "@/lib/thumb";
import { SectionIdContext, T, useEditing } from "./editable";
import { Countdown, InlineCountdown, PopupProvider, usePopup, VideoBlock } from "./page-extras";

// Forms and booking pull in the phone library and zod; load them only on pages that have one (still server-rendered).
const BookingWidget = dynamic(() => import("../booking/booking-widget").then((m) => m.BookingWidget));
const PublicForm = dynamic(() => import("../forms/public-form").then((m) => m.PublicForm));
// The page builder's layout and native elements: only pages built with them download this part.
const TreeNode = dynamic(() => import("./tree-nodes").then((m) => m.TreeNode));

const ICON: Record<string, LucideIcon> = {
  check: Check, star: Star, zap: Zap, shield: Shield, heart: Heart, clock: Clock, phone: Phone, "map-pin": MapPin,
  users: Users, sparkles: Sparkles, trophy: Trophy, calendar: Calendar, smile: Smile, award: Award, leaf: Leaf, rocket: Rocket,
};

/** Readable text colour (black/white) on top of a hex background. */
function onColor(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.4 ? "#0b0b0f" : "#ffffff";
}

/** A section's "Track click as Meta event" settings (button key → event name). */
const ButtonEventsContext = createContext<ButtonEvents | undefined>(undefined);


function Button({ label, href, path, labelKey, variant = "primary" }: { label: string | null; href: string | null; path: (string | number)[]; labelKey: string; variant?: "primary" | "ghost" }) {
  const editing = useEditing();
  const popup = usePopup();
  const host = usePageHost();
  const metaEvent = useContext(ButtonEventsContext)?.[[...path, labelKey].join(".")];
  if (!label && !editing) return null;
  const onTrack = metaEvent && !editing ? () => trackClick(metaEvent) : undefined;
  const cls = cn(
    // Theme tokens (docs/FUNNELS.md "Funnel theme"): a gradient (--btn-bg) and the corner radius (--btn-r).
    "inline-flex items-center justify-center rounded-[var(--btn-r,9999px)] px-6 py-3 text-sm font-semibold transition-transform hover:-translate-y-0.5",
    variant === "primary" ? "bg-[var(--p)] [background-image:var(--btn-bg,none)] text-[var(--on-p)] shadow-lg shadow-[var(--p)]/25" : "ring-1 ring-current/20 hover:ring-current/40",
  );
  const text = <T value={label} path={[...path, labelKey]} optional={variant === "ghost"} placeholder="Button text" />;
  // "#popup" opens the page's main pop-up and "#popup:<id>" another one (docs/FUNNELS.md "Pop-ups"); without it the
  // button goes to the last section instead.
  const popupId = popupIdFromHref(href);
  if (!editing && popupId) {
    return popup.has(popupId) ? (
      <button
        type="button"
        className={cls}
        onClick={() => {
          onTrack?.();
          popup.open(popupId);
        }}
      >
        {text}
      </button>
    ) : (
      <a className={cls} href="#contact" onClick={onTrack}>
        {text}
      </a>
    );
  }
  const safe = safeHref(href);
  if (editing || !safe) return <span className={cls}>{text}</span>;
  return (
    <a className={cls} href={safe} onClick={onTrack} {...newTabProps(safe, host)}>
      {text}
    </a>
  );
}

/** A published page's Library images with stored copies (docs/FUNNELS.md "Speed"). */
const ImagesContext = createContext<PageImages | undefined>(undefined);
/** How a section's images load: "high" for the first screen's main section (asked for first), "eager" above it, else lazy. */
const ImagePriorityContext = createContext<"high" | "eager" | "lazy">("lazy");

function Img({ src, alt, className, style }: { src: string | null; alt: string; className?: string; style?: CSSProperties }) {
  const safe = safeImageUrl(src);
  const editing = useEditing();
  const images = useContext(ImagesContext);
  const priority = useContext(ImagePriorityContext);
  if (!safe) {
    return editing ? (
      <div className={cn("flex items-center justify-center rounded-2xl border-2 border-dashed border-current/20 bg-current/5 text-sm opacity-60", className)}>
        <ImageIcon className="mr-2 size-4" /> Add an image link in section settings
      </div>
    ) : null;
  }
  // eslint-disable-next-line @next/next/no-img-element -- user-provided remote images
  // Resized copies when it's a storage image: its stored copies, else /api/thumb (none while editing, so a new upload
  // shows at once). The first screen's images load straight away, the main one first; the rest when scrolled near.
  const srcSet = editing ? undefined : (storedSrcSet(safe, images) ?? thumbSrcSet(safe));
  const lazy = editing || priority === "lazy";
  return (
    <img
      src={safe}
      srcSet={srcSet}
      sizes={srcSet ? "(max-width: 1152px) 100vw, 1152px" : undefined}
      alt={alt}
      loading={lazy ? "lazy" : undefined}
      fetchPriority={!editing && priority === "high" ? "high" : undefined}
      decoding="async"
      className={cn("rounded-2xl object-cover", className)}
      style={style}
    />
  );
}

const wrap = "mx-auto w-full max-w-6xl px-5 sm:px-8";

/** A menu or footer link: text edited on the page, the link in section settings (a span while editing). */
function MenuLink({ label, href, path }: { label: string; href: string; path: (string | number)[] }) {
  const editing = useEditing();
  const popup = usePopup();
  const host = usePageHost();
  const text = <T value={label} path={path} placeholder="Link text" />;
  if (editing) return <span>{text}</span>;
  const popupId = popupIdFromHref(href);
  if (popupId && popup.has(popupId)) {
    return (
      <button type="button" className="text-left hover:text-[var(--p-text)]" onClick={() => popup.open(popupId)}>
        {text}
      </button>
    );
  }
  const safe = safeHref(popupId ? "#contact" : href);
  if (!safe) return <span>{text}</span>;
  return (
    <a href={safe} className="hover:text-[var(--p-text)]" {...newTabProps(safe, host)}>
      {text}
    </a>
  );
}

/** Forms that "form" sections on this page may show (only the page's own client's forms). */
/** The page's look, for custom code sections (their frame doesn't inherit the page's styles). */
const PageThemeContext = createContext<{ dark: boolean; serif: boolean; businessName: string; customCss?: string }>({ dark: false, serif: false, businessName: "" });
/** The paid VSL watch page: who may watch, worked out on the server (null: locked). */
const VslContext = createContext<VslWatchClient | null>(null);
/**
 * Parts hidden until the video unlocks (docs/FUNNELS.md "Hide until the video unlocks"): what /api/vsl/watch sent once it
 * unlocked (`reveal`), and `onReveal` for the player to hand it over (null: the owner's preview, whose page has them all).
 */
const VslRevealContext = createContext<{ reveal: VslReveal | null; onReveal?: (r: VslReveal | null) => void }>({ reveal: null });

/** Shown reviews (docs/REPUTATION.md "Reviews widget"): null when Reputation is off or the account isn't live. */
export type PageReviews = { reviews: { name: string; rating: number; text: string | null; date: string }[] } | null;

const FormsContext = createContext<{ forms: Record<string, PublicFormData>; calendars: Record<string, BookingCalendarData>; checkouts?: Record<string, ReactNode>; color: string; look?: PageLook; reviews?: PageReviews; order?: OrderConfirmation | null }>({ forms: {}, calendars: {}, color: "#4f46e5" });

const intervalWord = (b: NonNullable<OrderConfirmation["billing"]>) =>
  b.interval ? (b.intervalCount && b.intervalCount > 1 ? `every ${b.intervalCount} ${b.interval}s` : `every ${b.interval}`) : "";

/**
 * The Order confirmation section (docs/FUNNELS.md "Order confirmation"): the order the visitor just paid for. Live, it
 * shows only when the page was opened from a checkout (the signed thank-you reference); the editor shows a sample.
 */
function OrderConfirmationBlock({ heading, note }: { heading: string | null; note: string | null }) {
  const { order: real } = useContext(FormsContext);
  const editing = useEditing();
  const order = real ?? (editing ? SAMPLE_ORDER : null);
  if (!order) return null;
  const money = (n: number) => orderMoney(n, order.currency);
  const b = order.billing;
  const date = new Date(order.paidAt).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  return (
    <section className="py-16" data-order-confirmation="">
      <div className="mx-auto max-w-xl px-4">
        <T as="h2" value={heading && !editing ? orderHeading(heading, order.firstName) : heading} path={["heading"]} optional className="mb-8 text-center text-3xl font-bold tracking-tight" />
        <div className="rounded-2xl bg-current/[0.03] p-6 ring-1 ring-current/10 sm:p-8">
          <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-semibold">Order #{order.number}</span>
            <span className="opacity-70">{date}</span>
          </div>
          <ul className="divide-y divide-current/10 border-y border-current/10">
            {[...order.lines, ...order.offers].map((l, i) => (
              <li key={i} className="flex justify-between gap-4 py-3">
                <span>{l.name}</span>
                <span className="shrink-0 tabular-nums">{money(l.amount)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-4 space-y-1.5 text-sm">
            {order.discount > 0 ? (
              <div className="flex justify-between gap-4">
                <dt className="opacity-70">Discount{order.couponCode ? ` (${order.couponCode})` : ""}</dt>
                <dd className="tabular-nums">−{money(order.discount)}</dd>
              </div>
            ) : null}
            {order.tax > 0 ? (
              <div className="flex justify-between gap-4">
                <dt className="opacity-70">GST</dt>
                <dd className="tabular-nums">{money(order.tax)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4 pt-2 text-lg font-bold">
              <dt>{b?.trialEndsAt ? "Due after your trial" : "Total paid"}</dt>
              <dd className="tabular-nums">{money(order.total)}</dd>
            </div>
          </dl>
          {b ? (
            <p className="mt-4 text-sm opacity-70">
              {b.kind === "instalments" && b.totalCount ? `${b.totalCount} payments of ${money(order.total)} ${intervalWord(b)}.` : `Renews ${intervalWord(b)} until you cancel.`}
              {b.trialEndsAt ? ` Your free trial ends on ${new Date(b.trialEndsAt).toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" })}.` : ""}
            </p>
          ) : null}
        </div>
        <T as="p" value={note} path={["note"]} optional multiline className="mt-6 text-center opacity-80" />
        {editing && !real ? <p className="mt-3 text-center text-xs opacity-50">Sample order. Visitors see their own order after paying.</p> : null}
      </div>
    </section>
  );
}

const reviewMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return y && m ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) : "";
};

/** The reviews section: hidden on the live page until there's a review to show. */
function ReviewsBlock({ heading, limit }: { heading: string | null; limit: number }) {
  const { reviews } = useContext(FormsContext);
  const editing = useEditing();
  const list = (reviews?.reviews ?? []).slice(0, Math.max(1, Math.min(24, limit)));
  if (list.length === 0 && !editing) return null;
  return (
    <section className="py-20">
      <div className={wrap}>
        <T as="h2" value={heading} path={["heading"]} optional className={cn(h2, "mb-12 text-center")} />
        <ReviewCards list={list} empty={reviews == null ? "off" : "none"} />
      </div>
    </section>
  );
}

function ReviewCards({ list, empty }: { list: NonNullable<PageReviews>["reviews"]; empty: "off" | "none" }) {
  if (list.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-current/20 p-6 text-center text-sm opacity-70">
        {empty === "off"
          ? "Reviews show here once Reputation is on for this account."
          : "No reviews shown yet. In Reputation, choose Show on website on reviews your customers allowed."}
      </p>
    );
  }
  return (
    <ul className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
      {list.map((r, i) => (
        <li key={i} className="flex flex-col rounded-2xl bg-current/[0.03] p-7 ring-1 ring-current/10">
          <p className="mb-4 flex gap-0.5" aria-label={`${r.rating} out of 5 stars`}>
            {Array.from({ length: 5 }, (_, k) => <Star key={k} aria-hidden className={cn("size-4", k < r.rating ? "fill-current text-amber-400" : "text-current/20")} />)}
          </p>
          {r.text ? <blockquote className="flex-1 text-lg leading-relaxed whitespace-pre-line">“{r.text}”</blockquote> : <div className="flex-1" />}
          <p className="mt-6">
            <span className="font-semibold">{r.name}</span>
            <span className="text-sm opacity-60"> · {reviewMonth(r.date)}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The countdown section; "Hide this section" takes the heading and button away too once the time is up. */
function CountdownBlock({ s, editing }: { s: Extract<StoredSection, { type: "countdown" }>; editing: boolean }) {
  const [hidden, setHidden] = useState(false);
  const hide = useCallback(() => setHidden(true), []);
  if (hidden && !editing) return null;
  return (
    <section className="py-14" data-countdown-section="">
      <div className={cn(wrap, "max-w-3xl text-center")}>
        <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-8")} />
        <Countdown endsAt={s.endsAt} expiredText={s.expiredText} editing={editing} storageKey={s.id} onExpire={s.onExpire ?? undefined} expireHref={s.expireHref ?? undefined} onDone={hide} />
        {s.ctaLabel !== null ? (
          <div className="mt-8 flex justify-center">
            <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function BookingBlock({ calendarId }: { calendarId: string | null }) {
  const { calendars, color, look } = useContext(FormsContext);
  const editing = useEditing();
  const cal = calendarId ? calendars[calendarId] : undefined;
  if (!cal) {
    return editing ? (
      <div className="rounded-2xl border-2 border-dashed border-current/20 p-8 text-center text-sm opacity-60">
        Choose a calendar in this section's settings (or create one under Calendars).
      </div>
    ) : null;
  }
  // The page's look (docs/FUNNELS.md "Funnel theme"): its card or background behind the sticky Confirm bar, dark inputs on dark pages.
  return <BookingWidget calendar={cal} preview={editing} color={color} surface={look?.background} dark={look?.dark} />;
}

/** An "Order form" section's checkout, rendered on the server (lib/page-checkouts.tsx); in the editor it can't be used. */
function CheckoutBlock({ productId }: { productId: string | null }) {
  const { checkouts } = useContext(FormsContext);
  const editing = useEditing();
  const panel = productId ? checkouts?.[productId] : undefined;
  if (!panel) {
    return editing ? (
      <div className="rounded-2xl border-2 border-dashed border-current/20 p-8 text-center text-sm opacity-60">
        Choose a product in this section&apos;s settings (or create one under Payments).
      </div>
    ) : null;
  }
  return editing ? (
    <div inert className="pointer-events-none select-none">
      {panel}
    </div>
  ) : (
    <>{panel}</>
  );
}

/** Live pages leave out an Order form section whose product isn't set or can't be sold (the editor always shows it). */
function IfCheckout({ productId, children }: { productId: string | null; children: ReactNode }) {
  const { checkouts } = useContext(FormsContext);
  const editing = useEditing();
  return editing || (productId && checkouts?.[productId]) ? <>{children}</> : null;
}

function FormBlock({ formId }: { formId: string | null }) {
  const { forms, color, look } = useContext(FormsContext);
  const editing = useEditing();
  const form = formId ? forms[formId] : undefined;
  if (!form) {
    return editing ? (
      <div className="rounded-2xl border-2 border-dashed border-current/20 p-8 text-center text-sm opacity-60">
        Choose a form in this section's settings (or create one under Forms).
      </div>
    ) : null;
  }
  return <PublicForm form={form} preview={editing} color={color} pageLook={look} />;
}
const h2 = "text-3xl font-bold tracking-tight sm:text-4xl";

type TabsData = Extract<StoredSection, { type: "tabs" }>;
/** Tabs section: a tab list (arrow keys move between tabs) and the chosen tab's paragraph. */
function TabsBlock({ s }: { s: TabsData }) {
  const [active, setActive] = useState(0);
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = Math.min(active, Math.max(0, s.items.length - 1));
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = s.items.length;
    const next = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  };
  return (
    <section className="py-16" data-tabs-section>
      <div className={cn(wrap, "max-w-4xl")}>
        <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-8 text-center")} />
        <div role="tablist" aria-label={s.heading ?? "Tabs"} className="flex flex-wrap justify-center gap-2 border-b border-current/10 pb-3">
          {s.items.map((it, i) => (
            <button
              key={i}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${i}`}
              aria-selected={i === current}
              aria-controls={`${base}-panel-${i}`}
              tabIndex={i === current ? 0 : -1}
              onClick={() => setActive(i)}
              onKeyDown={(e) => onKey(e, i)}
              className={cn("rounded-full px-4 py-2 text-sm font-semibold transition", i === current ? "bg-[var(--p)] text-[var(--on-p)]" : "opacity-70 hover:opacity-100")}
            >
              <T value={it.label} path={["items", i, "label"]} />
            </button>
          ))}
        </div>
        {s.items.map((it, i) => (
          <div key={i} role="tabpanel" id={`${base}-panel-${i}`} aria-labelledby={`${base}-tab-${i}`} hidden={i !== current} className="pt-6">
            <T as="p" value={it.body} path={["items", i, "body"]} multiline className="mx-auto max-w-3xl text-lg leading-relaxed whitespace-pre-line opacity-80" />
          </div>
        ))}
      </div>
    </section>
  );
}

type SliderData = Extract<StoredSection, { type: "slider" }>;
/** Image slider: one picture at a time, arrows and dots; with autoplay it moves on every 5 seconds (not while hovered or focused, or for people who ask for less motion). */
function SliderBlock({ s }: { s: SliderData }) {
  const editing = useEditing();
  // On the live page, pictures without an image are left out (in the editor they show where to add one).
  const slides = s.slides.map((it, i) => ({ ...it, i })).filter((it) => editing || safeImageUrl(it.imageUrl));
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const n = slides.length;
  const current = n ? Math.min(index, n - 1) : 0;
  useEffect(() => {
    if (!s.autoplay || editing || paused || n < 2) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setIndex((x) => (x + 1) % n), 5000);
    return () => clearInterval(t);
  }, [s.autoplay, editing, paused, n]);
  if (!n) return null;
  const go = (d: number) => setIndex((current + d + n) % n);
  return (
    <section className="py-16" data-slider-section>
      <div className={cn(wrap, "max-w-4xl")}>
        <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-8 text-center")} />
        <div
          role="region"
          aria-roledescription="carousel"
          aria-label={s.heading ?? "Pictures"}
          className="relative"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
        >
          <div className="overflow-hidden rounded-2xl">
            <div className="flex transition-transform duration-500 ease-out" style={{ transform: `translateX(-${current * 100}%)` }}>
              {slides.map((it, k) => (
                <figure key={it.i} className="w-full shrink-0" role="group" aria-roledescription="slide" aria-label={`${k + 1} of ${n}`} aria-hidden={k !== current} data-slide={k}>
                  <Img src={it.imageUrl} alt={it.alt} className="aspect-[16/9] w-full" />
                  <T as="figcaption" value={it.caption} path={["slides", it.i, "caption"]} optional className="mt-3 text-center text-sm opacity-70" />
                </figure>
              ))}
            </div>
          </div>
          {n > 1 ? (
            <>
              <button type="button" onClick={() => go(-1)} aria-label="Previous picture" className="absolute top-[calc(50%-1.25rem)] left-2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70">
                <ChevronLeft className="size-5" aria-hidden />
              </button>
              <button type="button" onClick={() => go(1)} aria-label="Next picture" className="absolute top-[calc(50%-1.25rem)] right-2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70">
                <ChevronRight className="size-5" aria-hidden />
              </button>
              <div className="mt-4 flex justify-center gap-2">
                {slides.map((it, k) => (
                  <button key={it.i} type="button" onClick={() => setIndex(k)} aria-label={`Picture ${k + 1}`} aria-current={k === current} className={cn("size-2.5 rounded-full transition", k === current ? "bg-[var(--p)]" : "bg-current/25")} />
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function SectionBody({ s }: { s: StoredSection }) {
  const editing = useEditing();
  const theme = useContext(PageThemeContext);
  switch (s.type) {
    case "hero": {
      const center = s.align === "center";
      const image = safeImageUrl(s.imageUrl) || (editing && s.imageUrl !== null);
      return (
        // Without a picture the next section's own top padding is enough space below the buttons.
        <section className={cn("relative overflow-hidden", image ? "py-20 sm:py-28" : "pt-20 pb-6 sm:pt-28 sm:pb-8")}>
          <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-40 h-80 bg-[radial-gradient(ellipse_at_center,var(--p)_0%,transparent_65%)] opacity-15" />
          <div className={cn(wrap, "relative grid items-center gap-12", image && !center && "lg:grid-cols-2")}>
            <div className={cn(center && "mx-auto max-w-3xl text-center")}>
              <T as="p" value={s.eyebrow} path={["eyebrow"]} optional className="mb-4 inline-block rounded-full bg-[var(--p)]/10 px-3 py-1 text-xs font-semibold tracking-wide text-[var(--p-text)] uppercase" />
              <T as="h1" value={s.heading} path={["heading"]} className="text-4xl leading-[1.05] font-extrabold tracking-tight text-balance sm:text-6xl" />
              <T as="p" value={s.subheading} path={["subheading"]} multiline className="mt-6 text-lg text-pretty opacity-75 sm:text-xl" />
              <div className={cn("mt-9 flex flex-wrap gap-3", center && "justify-center")}>
                <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
                <Button label={s.secondaryCtaLabel} href={s.secondaryCtaHref} path={[]} labelKey="secondaryCtaLabel" variant="ghost" />
              </div>
            </div>
            {image ? <Img src={s.imageUrl} alt={s.heading} className={cn("aspect-[4/3] w-full", center && "mx-auto max-w-4xl")} /> : null}
          </div>
        </section>
      );
    }
    case "features":
      return (
        <section className="py-20">
          <div className={wrap}>
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <T as="h2" value={s.heading} path={["heading"]} className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-4 text-lg opacity-70" />
            </div>
            <div className={cn("grid gap-6 sm:grid-cols-2", s.items.length % 3 === 0 && "lg:grid-cols-3")}>
              {s.items.map((it, i) => {
                const Icon = ICON[it.icon] ?? Check;
                return (
                  <div key={i} className="rounded-2xl bg-current/[0.03] p-6 ring-1 ring-current/10">
                    <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-[var(--p)]/12 text-[var(--p-text)]">
                      <Icon className="size-5" />
                    </div>
                    <T as="h3" value={it.title} path={["items", i, "title"]} className="text-lg font-semibold" />
                    <T as="p" value={it.description} path={["items", i, "description"]} multiline className="mt-2 opacity-70" />
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      );
    case "stats":
      return (
        <section className="py-16">
          <div className={wrap}>
            <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-10 text-center")} />
            <div className="grid grid-cols-2 gap-6 rounded-3xl bg-[var(--p)] p-8 text-[var(--on-p)] sm:p-12 lg:grid-cols-4">
              {s.items.map((it, i) => (
                <div key={i} className="text-center">
                  <T as="p" value={it.value} path={["items", i, "value"]} className="text-4xl font-extrabold tracking-tight" />
                  <T as="p" value={it.label} path={["items", i, "label"]} className="mt-1 text-sm opacity-85" />
                </div>
              ))}
            </div>
          </div>
        </section>
      );
    case "reviews":
      return <ReviewsBlock heading={s.heading} limit={s.limit} />;
    case "orderConfirmation":
      return <OrderConfirmationBlock heading={s.heading} note={s.note} />;
    case "testimonials":
      return (
        <section className="py-20">
          <div className={wrap}>
            <T as="h2" value={s.heading} path={["heading"]} className={cn(h2, "mb-12 text-center")} />
            {/* One or two quotes sit in the middle rather than in the first columns of three. */}
            <div className={cn("grid gap-6", s.items.length === 1 ? "mx-auto max-w-xl" : s.items.length === 2 ? "mx-auto max-w-4xl md:grid-cols-2" : "md:grid-cols-2 lg:grid-cols-3")}>
              {s.items.map((it, i) => (
                <figure key={i} className="flex flex-col rounded-2xl bg-current/[0.03] p-7 ring-1 ring-current/10">
                  <div className="mb-4 flex gap-0.5 text-amber-400">
                    {Array.from({ length: 5 }, (_, k) => <Star key={k} className="size-4 fill-current" />)}
                  </div>
                  <blockquote className="flex-1 text-lg leading-relaxed">
                    “<T value={it.quote} path={["items", i, "quote"]} multiline />”
                  </blockquote>
                  <figcaption className="mt-6">
                    <T as="p" value={it.name} path={["items", i, "name"]} className="font-semibold" />
                    <T as="p" value={it.role} path={["items", i, "role"]} optional className="text-sm opacity-60" />
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>
      );
    case "pricing":
      return (
        <section className="py-20">
          <div className={wrap}>
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <T as="h2" value={s.heading} path={["heading"]} className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-4 text-lg opacity-70" />
            </div>
            <div className={cn("mx-auto grid max-w-5xl gap-6", s.plans.length === 2 && "md:grid-cols-2 max-w-3xl", s.plans.length >= 3 && "md:grid-cols-3")}>
              {s.plans.map((p, i) => (
                <div key={i} className={cn("flex flex-col rounded-3xl p-8 ring-1", p.highlighted ? "bg-[var(--p)] text-[var(--on-p)] ring-transparent shadow-xl shadow-[var(--p)]/25" : "ring-current/15")}>
                  <T as="h3" value={p.name} path={["plans", i, "name"]} className="text-lg font-semibold" />
                  <p className="mt-4 flex items-baseline gap-2">
                    <T value={p.price} path={["plans", i, "price"]} className="text-4xl font-extrabold tracking-tight" />
                    <T value={p.period} path={["plans", i, "period"]} optional className="text-sm opacity-75" />
                  </p>
                  <ul className="mt-6 flex-1 space-y-3 text-sm">
                    {p.features.map((f, k) => (
                      <li key={k} className="flex gap-2">
                        <Check className="mt-0.5 size-4 shrink-0" />
                        <T value={f} path={["plans", i, "features", k]} />
                      </li>
                    ))}
                  </ul>
                  <div className={cn("mt-8 [&>*]:w-full", p.highlighted && "[&>*]:bg-[var(--on-p)] [&>*]:text-[var(--p)]")}>
                    <Button label={p.ctaLabel} href={p.ctaHref} path={["plans", i]} labelKey="ctaLabel" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      );
    case "faq":
      return (
        <section className="py-20">
          <div className={cn(wrap, "max-w-3xl")}>
            <T as="h2" value={s.heading} path={["heading"]} className={cn(h2, "mb-10 text-center")} />
            <div className="divide-y divide-current/10 rounded-2xl ring-1 ring-current/10">
              {s.items.map((it, i) => (
                <details key={i} className="group p-6" open={editing || undefined}>
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold">
                    <T value={it.question} path={["items", i, "question"]} />
                    <span className="text-xl opacity-50 transition-transform group-open:rotate-45">+</span>
                  </summary>
                  <T as="p" value={it.answer} path={["items", i, "answer"]} multiline className="mt-3 opacity-75" />
                </details>
              ))}
            </div>
          </div>
        </section>
      );
    case "text":
      return (
        <section className="py-16">
          <div className={cn(wrap, "max-w-3xl")}>
            <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-6")} />
            <T as="div" value={s.body} path={["body"]} multiline className="space-y-4 text-lg leading-relaxed opacity-80" />
          </div>
        </section>
      );
    case "image":
      return (
        <section className="py-12">
          <figure className={wrap}>
            <Img src={s.imageUrl} alt={s.alt} className="aspect-[16/9] w-full" />
            <T as="figcaption" value={s.caption} path={["caption"]} optional className="mt-3 text-center text-sm opacity-60" />
          </figure>
        </section>
      );
    case "split": {
      // Without a picture (live page), the text stands alone.
      const pic = safeImageUrl(s.imageUrl) || editing;
      return (
        <section className="py-16" data-split-section>
          <div className={cn(wrap, "grid items-center gap-10", pic ? "md:grid-cols-2 md:gap-14" : "max-w-3xl")}>
            {pic ? <Img src={s.imageUrl} alt={s.heading ?? ""} className={cn("aspect-[4/3] w-full", s.imageSide === "right" && "md:order-2")} /> : null}
            <div>
              <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-4")} />
              <T as="div" value={s.body} path={["body"]} multiline className="space-y-4 text-lg leading-relaxed opacity-80" />
              {s.bullets.length ? (
                <ul className="mt-6 space-y-3">
                  {s.bullets.map((b, i) => (
                    <li key={i} className="flex items-start gap-3">
                      <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--p)] text-[var(--on-p)]">
                        <Check className="size-3.5" />
                      </span>
                      <T as="span" value={b.text} path={["bullets", i, "text"]} className="text-base font-medium" />
                    </li>
                  ))}
                </ul>
              ) : null}
              {s.ctaLabel !== null ? (
                <div className="mt-8">
                  <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
                </div>
              ) : null}
            </div>
          </div>
        </section>
      );
    }
    case "tabs":
      return <TabsBlock s={s} />;
    case "slider":
      return <SliderBlock s={s} />;
    case "divider": {
      const pad = { sm: "py-4", md: "py-8", lg: "py-16" }[s.size];
      return (
        <div className={pad} data-divider={s.style}>
          {s.style === "line" ? (
            <div className={wrap}><hr className="border-current/15" /></div>
          ) : s.style === "dots" ? (
            <div className="flex justify-center gap-3" aria-hidden><span className="size-1.5 rounded-full bg-current/40" /><span className="size-1.5 rounded-full bg-current/40" /><span className="size-1.5 rounded-full bg-current/40" /></div>
          ) : null}
        </div>
      );
    }
    case "gallery":
      return (
        <section className="py-16">
          <div className={wrap}>
            <div className="mb-10 text-center empty:hidden">
              <T as="h2" value={s.heading} path={["heading"]} optional className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-3 text-lg opacity-70" />
            </div>
            <div className={cn("grid gap-4", s.items.length === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-2 lg:grid-cols-3")}>
              {s.items.map((it, i) =>
                // On the live page a picture without an image is left out (in the editor it shows where to add one).
                editing || safeImageUrl(it.imageUrl) ? (
                  <figure key={i}>
                    <Img src={it.imageUrl} alt={it.alt} className="aspect-square w-full" />
                    <T as="figcaption" value={it.caption} path={["items", i, "caption"]} optional className="mt-2 text-center text-sm opacity-60" />
                  </figure>
                ) : null,
              )}
            </div>
          </div>
        </section>
      );
    case "logos":
      return (
        <section className="py-12">
          <div className={wrap}>
            <T as="p" value={s.heading} path={["heading"]} optional className="mb-8 text-center text-sm font-semibold tracking-wide uppercase opacity-60" />
            <ul className="flex flex-wrap items-center justify-center gap-x-10 gap-y-6">
              {s.items.map((it, i) => (
                <li key={i} className="flex h-12 items-center">
                  {safeImageUrl(it.imageUrl) ? (
                    // eslint-disable-next-line @next/next/no-img-element -- user-provided remote images
                    <img src={safeImageUrl(it.imageUrl)!} alt={it.alt} loading="lazy" className="max-h-12 w-auto max-w-[9rem] object-contain opacity-70 grayscale transition hover:opacity-100 hover:grayscale-0" />
                  ) : (
                    <span className="text-lg font-semibold opacity-50">{it.alt}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      );
    case "steps":
      return (
        <section className="py-20">
          <div className={wrap}>
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <T as="h2" value={s.heading} path={["heading"]} className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-4 text-lg opacity-70" />
            </div>
            <ol className={cn("grid gap-8 sm:grid-cols-2", s.items.length === 3 && "lg:grid-cols-3", s.items.length >= 4 && "lg:grid-cols-4")}>
              {s.items.map((it, i) => (
                <li key={i} className="relative text-center">
                  <span aria-hidden className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-[var(--p)] text-lg font-bold text-[var(--on-p)] shadow-lg shadow-[var(--p)]/25">
                    {i + 1}
                  </span>
                  <T as="h3" value={it.title} path={["items", i, "title"]} className="text-lg font-semibold" />
                  <T as="p" value={it.description} path={["items", i, "description"]} multiline className="mt-2 opacity-70" />
                </li>
              ))}
            </ol>
          </div>
        </section>
      );
    case "team":
      return (
        <section className="py-20">
          <div className={wrap}>
            <div className="mx-auto mb-12 max-w-2xl text-center empty:hidden">
              <T as="h2" value={s.heading} path={["heading"]} optional className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-4 text-lg opacity-70" />
            </div>
            <ul className={cn("grid gap-8 sm:grid-cols-2", s.items.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
              {s.items.map((it, i) => (
                <li key={i} className="text-center">
                  {safeImageUrl(it.imageUrl) || editing ? (
                    <Img src={it.imageUrl} alt={it.name} className="mx-auto mb-4 aspect-square w-40 rounded-full" />
                  ) : (
                    <span aria-hidden className="mx-auto mb-4 flex size-40 items-center justify-center rounded-full bg-[var(--p)]/12 text-4xl font-bold text-[var(--p-text)]">
                      {it.name.trim().charAt(0).toUpperCase()}
                    </span>
                  )}
                  <T as="h3" value={it.name} path={["items", i, "name"]} className="text-lg font-semibold" />
                  <T as="p" value={it.role} path={["items", i, "role"]} optional className="text-sm font-medium text-[var(--p-text)]" />
                  <T as="p" value={it.bio} path={["items", i, "bio"]} optional multiline className="mt-2 text-sm opacity-70" />
                </li>
              ))}
            </ul>
          </div>
        </section>
      );
    case "social": {
      // On the live page a network without a link is left out, and the section too when none has one.
      const links = s.links.map((l, i) => ({ ...l, i, safe: safeHref(l.href) })).filter((l) => editing || l.safe);
      if (!links.length) return null;
      return (
        <section className="py-12">
          <div className={cn(wrap, "text-center")}>
            <T as="h2" value={s.heading} path={["heading"]} optional className="mb-6 text-2xl font-bold tracking-tight" />
            <ul className="flex flex-wrap justify-center gap-3">
              {links.map((l) => {
                const n = SOCIAL_NETWORKS[l.network];
                const cls = cn("inline-flex rounded-full px-5 py-2.5 text-sm font-semibold", n.color ? "text-white" : "bg-[var(--p)] text-[var(--on-p)]");
                const style = n.color ? { backgroundColor: n.color } : undefined;
                return (
                  <li key={l.i}>
                    {editing || !l.safe ? (
                      <span className={cn(cls, !l.safe && "opacity-50")} style={style}>{n.label}</span>
                    ) : (
                      <a href={l.safe} className={cls} style={style} {...(l.safe.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                        {n.label}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      );
    }
    case "map": {
      const links = mapLinks(s.address, s.zoom);
      if (!links && !editing) return null;
      return (
        <section className="py-16">
          <div className={wrap}>
            <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-8 text-center")} />
            {links ? (
              <>
                <iframe
                  title={`Map: ${s.address}`}
                  src={links.embed}
                  loading="lazy"
                  referrerPolicy="no-referrer-when-downgrade"
                  className={cn("aspect-[16/9] w-full rounded-2xl border-0 ring-1 ring-current/10", editing && "pointer-events-none")}
                />
                <p className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
                  <span className="opacity-70">{s.address}</span>
                  {editing ? null : (
                    <a href={links.directions} target="_blank" rel="noopener noreferrer" className="font-semibold text-[var(--p-text)] hover:underline">
                      Get directions
                    </a>
                  )}
                </p>
              </>
            ) : (
              <div className="flex aspect-[16/9] w-full items-center justify-center rounded-2xl border-2 border-dashed border-current/20 bg-current/5 text-sm opacity-60">
                <MapPin className="mr-2 size-4" /> Add the address in section settings
              </div>
            )}
          </div>
        </section>
      );
    }
    case "header": {
      const logo = safeImageUrl(s.imageUrl);
      const links = s.links.map((l, i) => <MenuLink key={i} label={l.label} href={l.href} path={["links", i, "label"]} />);
      return (
        <header className={cn("border-b border-current/10 backdrop-blur", theme.dark ? "bg-[#0b0b10]/90" : "bg-white/90")}>
          <div className={cn(wrap, "flex h-16 items-center gap-6")}>
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element -- user-provided remote images
              <img src={logo} alt={s.brandName} className="max-h-10 w-auto max-w-[10rem] object-contain" />
            ) : (
              <T as="span" value={s.brandName} path={["brandName"]} className="text-lg font-bold tracking-tight" />
            )}
            <nav aria-label="Main" className="ml-auto hidden items-center gap-6 text-sm font-medium md:flex">{links}</nav>
            <div className="ml-auto hidden md:ml-0 md:block [&>*]:px-5 [&>*]:py-2">
              <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
            </div>
            {/* Phones: the links and the button in a menu that opens below the bar. */}
            <details className="group relative ml-auto md:hidden">
              <summary aria-label="Menu" className="flex size-10 cursor-pointer list-none items-center justify-center rounded-lg ring-1 ring-current/15 [&::-webkit-details-marker]:hidden">
                <Menu className="size-5 group-open:hidden" />
                <X className="hidden size-5 group-open:block" />
              </summary>
              <nav aria-label="Main" className={cn("absolute right-0 z-50 mt-2 flex w-56 flex-col gap-3 rounded-xl p-4 text-sm font-medium shadow-xl ring-1 ring-current/10", theme.dark ? "bg-[#16161d]" : "bg-white")}>
                {links}
                {s.ctaLabel ? <div className="pt-1 [&>*]:w-full"><Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" /></div> : null}
              </nav>
            </details>
          </div>
        </header>
      );
    }
    case "progress": {
      const pct = Math.min(100, Math.max(0, Math.round(s.percent)));
      return (
        <section className="py-6">
          <div className={cn(wrap, "max-w-3xl")}>
            <div className="mb-2 flex items-baseline justify-between gap-4 text-sm font-semibold">
              <T as="p" value={s.label} path={["label"]} />
              <span className="tabular-nums opacity-70">{pct}%</span>
            </div>
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={s.label} className="h-3 overflow-hidden rounded-full bg-current/10">
              <div className="h-full rounded-full bg-[var(--p)] transition-[width]" style={{ width: `${pct}%` }} />
            </div>
          </div>
        </section>
      );
    }
    case "audio": {
      const src = safeImageUrl(s.audioUrl);
      if (!src && !editing) return null;
      return (
        <section className="py-12">
          <div className={cn(wrap, "max-w-3xl")}>
            <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "mb-6 text-center")} />
            {src ? (
              <audio controls preload="metadata" src={src} className="w-full" data-audio-player>
                <a href={src}>Listen</a>
              </audio>
            ) : (
              <p className="rounded-2xl border-2 border-dashed border-current/20 p-6 text-center text-sm opacity-60">Add the audio file&apos;s https link in section settings.</p>
            )}
          </div>
        </section>
      );
    }
    case "bar":
      return (
        <div className="bg-[var(--p)] text-[var(--on-p)]" data-announcement-bar>
          <div className={cn(wrap, "flex flex-wrap items-center justify-center gap-x-4 gap-y-2 py-2.5 text-center text-sm font-medium")}>
            <T as="p" value={s.text} path={["text"]} />
            <InlineCountdown endsAt={s.endsAt} editing={editing} storageKey={s.id} />
            {s.ctaLabel !== null ? (
              <div className="[&>*]:bg-[var(--on-p)] [&>*]:px-4 [&>*]:py-1.5 [&>*]:text-sm [&>*]:text-[var(--p)]">
                <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
              </div>
            ) : null}
          </div>
        </div>
      );
    case "footer":
      return (
        <footer className="border-t border-current/10 py-12">
          <div className={cn(wrap, "grid gap-8 sm:grid-cols-2")}>
            <div>
              <T as="p" value={s.heading} path={["heading"]} optional className="text-lg font-bold tracking-tight" />
              <T as="p" value={s.body} path={["body"]} optional multiline className="mt-2 text-sm whitespace-pre-line opacity-70" />
            </div>
            <nav aria-label="Footer" className="flex flex-wrap content-start gap-x-6 gap-y-2 text-sm opacity-80 sm:justify-end">
              {s.links.map((l, i) => <MenuLink key={i} label={l.label} href={l.href} path={["links", i, "label"]} />)}
            </nav>
          </div>
          <p className={cn(wrap, "mt-8 text-sm opacity-60")}>© {new Date().getFullYear()} {theme.businessName}</p>
        </footer>
      );
    case "booking":
      return (
        <section className="asr-bk-section py-14 sm:py-20">
          {/* Wide enough for the details | month | times layout on desktop; one column on phones. Its look (the block's
              `look`, docs/FUNNELS.md "Booking calendar look") comes from the page tree's style sheet, by the block's class. */}
          <div className={cn(wrap, "max-w-5xl")}>
            <div className="asr-bk-head mx-auto mb-8 max-w-2xl text-center">
              <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "asr-bk-heading")} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="asr-bk-sub mt-3 text-lg opacity-70" />
            </div>
            <div className="asr-bk-card page-card min-w-0 rounded-3xl p-5 shadow-sm ring-1 ring-current/10 sm:p-8">
              <BookingBlock calendarId={s.calendarId} />
            </div>
          </div>
        </section>
      );
    case "checkout":
      return (
        <IfCheckout productId={s.productId}>
          <section id="order" className="py-20">
            <div className={cn(wrap, "max-w-xl")}>
              <div className="mb-8 text-center">
                <T as="h2" value={s.heading} path={["heading"]} optional className={h2} />
                <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-3 text-lg opacity-70" />
              </div>
              <CheckoutBlock productId={s.productId} />
            </div>
          </section>
        </IfCheckout>
      );
    case "form":
      return (
        <section className="py-20">
          <div className={cn(wrap, "max-w-xl")}>
            <div className="mb-8 text-center">
              <T as="h2" value={s.heading} path={["heading"]} optional className={h2} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-3 text-lg opacity-70" />
            </div>
            <div className="rounded-3xl bg-current/[0.03] p-6 ring-1 ring-current/10 sm:p-8">
              <FormBlock formId={s.formId} />
            </div>
          </div>
        </section>
      );
    case "video":
      return (
        <section className="py-16 sm:py-20">
          <div className={cn(wrap, "max-w-4xl")}>
            <div className="mb-8 text-center">
              <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "text-balance")} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-3 text-lg opacity-70" />
            </div>
            <VideoBlock url={s.videoUrl} editing={editing} delay={s.ctaDelaySeconds} frame={videoFrameShadow(s)}>
              {(visible) =>
                s.ctaLabel !== null && visible ? (
                  <div className="mt-8 flex justify-center animate-slide-up">
                    <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
                  </div>
                ) : null
              }
            </VideoBlock>
          </div>
        </section>
      );
    case "vsl_watch":
      return <VslWatchSection s={s} editing={editing} />;
    case "countdown":
      return <CountdownBlock s={s} editing={editing} />;
    case "code":
      return <CodeBlock html={s.html} editing={editing} theme={{ dark: theme.dark, serif: theme.serif, css: theme.customCss ?? "" }} />;
    case "cta":
      return (
        <section className="py-20">
          <div className={wrap}>
            <div className="rounded-3xl bg-[var(--p)] px-6 py-16 text-center text-[var(--on-p)] sm:px-16">
              <T as="h2" value={s.heading} path={["heading"]} className={cn(h2, "text-balance")} />
              <T as="p" value={s.subheading} path={["subheading"]} optional className="mx-auto mt-4 max-w-xl text-lg opacity-85" />
              <div className="mt-8 [&>*]:bg-[var(--on-p)] [&>*]:[background-image:none] [&>*]:text-[var(--p)]">
                <Button label={s.ctaLabel} href={s.ctaHref} path={[]} labelKey="ctaLabel" />
              </div>
            </div>
          </div>
        </section>
      );
  }
}

function VslWatchSection({ s, editing }: { s: Extract<StoredSection, { type: "vsl_watch" }>; editing: boolean }) {
  const access = useContext(VslContext);
  const { reveal, onReveal } = useContext(VslRevealContext);
  // The buyer's own "Book your call": on the client's domain when they're on it, with their contact link (the server's,
  // sent only once the video unlocked: with the page for a visitor who already had, by /api/vsl/watch otherwise).
  const bookHref = editing ? null : (reveal?.bookHref ?? access?.bookHref ?? null);
  const fallback = <Button label={s.ctaLabel} href={bookHref || s.ctaHref || "#"} path={[]} labelKey="ctaLabel" />;
  // The player's own button HTML (docs/FUNNELS.md "Your own Book button"), cleaned on the server, in its own shadow
  // root; the default button when it's empty or can't be used.
  const ownHtml = editing ? null : (reveal?.buttonHtml ?? access?.buttonHtml ?? null);
  const button = ownHtml ? <VslOwnButton html={ownHtml} href={bookHref} fallback={fallback} /> : fallback;
  return (
    <section className="py-16 sm:py-20">
      <div className={cn(wrap, "max-w-4xl")}>
        <div className="mb-8 text-center">
          <T as="h2" value={s.heading} path={["heading"]} optional className={cn(h2, "text-balance")} />
          <T as="p" value={s.subheading} path={["subheading"]} optional className="mt-3 text-lg opacity-70" />
        </div>
        <VslWatchBlock url={s.videoUrl} access={access} editing={editing} lockedText={s.lockedText} unlockNote={s.unlockNote} button={button} frame={videoFrameShadow(s)} onReveal={onReveal} />
      </div>
    </section>
  );
}

/** Renders a page. Inside <EditContext> the text becomes editable; `frame` wraps each section (editor toolbars). */
/**
 * A section's own background (docs/FUNNELS.md "Section backgrounds"): a light tint of the brand colour, the brand
 * colour, dark or light. Text, buttons, the header and forms set to "Match page" follow it.
 */
function Toned({ tone, p, children }: { tone: SectionTone | undefined; p: string; children: ReactNode }) {
  const theme = useContext(PageThemeContext);
  const forms = useContext(FormsContext);
  if (!tone) return <>{children}</>;
  const pageBg = theme.dark ? "#0b0b10" : "#ffffff";
  const on = onColor(p);
  const t =
    tone === "soft"
      ? { bg: `color-mix(in srgb, ${p} 8%, ${pageBg})`, text: theme.dark ? "#ffffff" : "#0b0b10", dark: theme.dark, vars: {} }
      : tone === "brand"
        ? { bg: p, text: on, dark: on === "#ffffff", vars: { "--p": on, "--on-p": p, "--p-text": on, "--btn-bg": "none" } }
        : tone === "dark"
          ? { bg: "#0b0b10", text: "#ffffff", dark: true, vars: { "--p-text": on === "#ffffff" ? "#ffffff" : p } }
          : { bg: "#ffffff", text: "#0b0b10", dark: false, vars: { "--p-text": p } };
  const look = forms.look
    ? { ...forms.look, dark: t.dark, background: tone === "soft" ? forms.look.background : t.bg, text: t.text, ...(tone === "brand" ? { buttonBg: on, buttonText: p } : {}) }
    : undefined;
  return (
    <PageThemeContext.Provider value={{ ...theme, dark: t.dark }}>
      <FormsContext.Provider value={{ ...forms, ...(tone === "brand" ? { color: on } : {}), look }}>
        <div style={{ background: t.bg, color: t.text, ...t.vars } as CSSProperties} data-tone={tone}>
          {children}
        </div>
      </FormsContext.Provider>
    </PageThemeContext.Provider>
  );
}

/**
 * The page's Google fonts without holding up the first paint (docs/FUNNELS.md "Speed"): each stylesheet starts as
 * media="print" (downloaded, not waited for) and switches to all screens once loaded, or when the page comes alive,
 * whichever is first. display=swap shows text at once in the fallback font.
 */
function PageFontLinks({ hrefs }: { hrefs: string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.querySelectorAll<HTMLLinkElement>("link[data-page-font]").forEach((l) => (l.media = "all"));
  }, [hrefs]);
  if (!hrefs.length) return null;
  preconnect("https://fonts.googleapis.com");
  preconnect("https://fonts.gstatic.com", { crossOrigin: "anonymous" });
  return (
    <span ref={ref} hidden>
      {hrefs.map((href) => (
        <link key={href} rel="stylesheet" href={href} media="print" data-page-font="" onLoad={(e) => (e.currentTarget.media = "all")} />
      ))}
    </span>
  );
}

const SECTION_TONES_SET = new Set<string>(["soft", "brand", "dark", "light"]);

/** A block (a v1 section) inside the page tree: its section, with its own text editing, button events and background. */
function BlockInTree({ node, p }: { node: PageNode; p: string }) {
  const s = sectionFromNode(node);
  return (
    <SectionIdContext.Provider value={s.id}>
      <ButtonEventsContext.Provider value={s.events}>
        <Toned tone={s.tone} p={p}>
          <SectionBody s={s} />
        </Toned>
      </ButtonEventsContext.Provider>
    </SectionIdContext.Provider>
  );
}

export function PageRenderer({
  content,
  businessName,
  frame,
  forms = {},
  calendars = {},
  vsl = null,
  checkouts = {},
  reviews = null,
  order = null,
  fontLinks = true,
  images,
  tree,
  treeStyle,
  plainFooter = true,
}: {
  content: PageContent;
  businessName: string;
  vsl?: VslWatchClient | null;
  frame?: (section: StoredSection, index: number, children: ReactNode) => ReactNode;
  forms?: Record<string, PublicFormData>;
  calendars?: Record<string, BookingCalendarData>;
  /** "Order form" sections' checkouts by product id, rendered on the server. */
  checkouts?: Record<string, ReactNode>;
  reviews?: PageReviews;
  /** The order behind the thank-you reference (the Order confirmation section). */
  order?: OrderConfirmation | null;
  /** Google's stylesheets for the page fonts (off: the light page puts its own, from this site, in <head>). */
  fontLinks?: boolean;
  /** The page's Library images with stored copies (published pages). */
  images?: PageImages;
  /** The page builder's canvas (docs/FUNNELS.md "Page builder"): node ids on every node, hidden nodes dimmed. */
  tree?: { editor?: NonNullable<TreeRender["editor"]> };
  /** The page tree's style sheet (treeCss from @asr/core/page-tree/style), drawn in a <style>; null when it's elsewhere. */
  treeStyle?: string | null;
  /** The "© year business" line at the end of a page without a Footer section; off on a website's pages, which get the site's footer. */
  plainFooter?: boolean;
}) {
  const p = /^#[0-9a-f]{6}$/i.test(content.theme.primaryColor) ? content.theme.primaryColor : "#4f46e5";
  const dark = content.theme.style === "dark";
  // Google fonts for headings and the rest (docs/FUNNELS.md "Page fonts"); unset keeps Modern / Classic.
  const fonts = pageFonts(content.theme);
  // Theme tokens (docs/FUNNELS.md "Funnel theme"): background, text, cards, headings, button gradient and corners.
  const tokens = cleanPageTokens(content.theme.tokens);
  const style = {
    "--p": p,
    "--on-p": onColor(p),
    // On dark pages a dark brand colour is hard to read as text; use white there.
    "--p-text": dark && onColor(p) === "#ffffff" ? "#ffffff" : p,
    ...(fonts.body ? { fontFamily: fonts.body } : {}),
    ...(fonts.heading ? { "--page-heading-font": fonts.heading } : {}),
    ...pageTokenVars(p, tokens),
    ...(tokens?.background ? { backgroundColor: tokens.background } : {}),
    ...(tokens?.text ? { color: tokens.text } : {}),
  } as CSSProperties;
  // What a form with "Match page" on takes from this page (docs/FORMS.md "Design").
  const look: PageLook = {
    dark,
    background: tokens?.surface ?? tokens?.background ?? (dark ? "#0b0b10" : "#ffffff"),
    text: tokens?.text ?? (dark ? "#ffffff" : "#0b0b10"),
    buttonBg: p,
    buttonText: tokens?.buttonText ?? onColor(p),
    ...(tokens?.accent2 ? { buttonGradient: tokens.accent2 } : {}),
    ...(tokens?.buttonRadius !== undefined ? { radius: tokens.buttonRadius } : {}),
    ...(fonts.heading ? { headingFont: content.theme.headingFont!.trim() } : {}),
    ...(fonts.body ? { font: content.theme.bodyFont!.trim() } : content.theme.font === "serif" ? { font: "serif" } : {}),
  };
  if (tokens?.surface ?? tokens?.background) look.dark = isDarkHex(look.background!);
  // The page tree (content v2; docs/FUNNELS.md "Page builder"): its top-level nodes, each a block or a section. v1
  // pages draw their sections as before.
  const root = content.root;
  const editingPage = frame !== undefined || tree?.editor !== undefined;
  // Parts hidden until the video unlocks (docs/FUNNELS.md "Hide until the video unlocks"). A locked page has only their
  // markers (the server's withheldVslContent): each is an empty, hidden slot until /api/vsl/watch sends the part. A
  // visitor who had already unlocked it gets the whole page from the server; the owner's preview has it all and shows
  // the parts once its own count unlocks; the editor always shows them, marked.
  const [reveal, setReveal] = useState<VslReveal | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const onReveal = useCallback((r: VslReveal | null) => (r ? setReveal(r) : setPreviewOpen(true)), []);
  const gateOpen = editingPage || vsl?.unlocked === true || previewOpen;
  const revealed = useMemo(() => new Map((reveal?.nodes ?? []).map((n) => [n.id, n])), [reveal]);
  const gateNode = useCallback(
    (n: PageNode): PageNode | null => {
      if (!isVslGated(n) || editingPage) return n;
      const got = revealed.get(n.id);
      if (got) return got;
      return gateOpen && !isVslGateMarker(n) ? n : null;
    },
    [editingPage, revealed, gateOpen],
  );
  const hasGated = useMemo(() => {
    let found = false;
    if (root) walkTree(root, (n) => (isVslGated(n) ? ((found = true), false) : undefined));
    else found = content.sections.some((x) => isVslGated(x));
    return found;
  }, [root, content.sections]);
  // Revealed parts with animations play straight away (the page's animation script only watched what was there at first).
  const revealRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reveal) return;
    revealRef.current?.querySelectorAll("[data-vsl-revealed] .asr-anim").forEach((el) => el.classList.add("asr-on"));
  }, [reveal]);
  const items: { section: StoredSection | null; node: PageNode | null; id: string; type: string; slot?: boolean; revealed?: boolean }[] = root
    ? root.map((orig) => {
        const n = gateNode(orig);
        if (!n) return { section: null, node: null, id: orig.id, type: "slot", slot: true };
        return { section: isBlockType(n.type) ? sectionFromNode(n) : null, node: n, id: n.id, type: n.type, revealed: n !== orig };
      })
    : content.sections.map((s) => (isVslGated(s) && !editingPage && !gateOpen ? { section: null, node: null, id: s.id, type: "slot", slot: true } : { section: s, node: null, id: s.id, type: s.type }));
  // The first section below the menu and announcement bars holds the first screen's main image.
  const main = items.findIndex((s) => s.type !== "header" && s.type !== "bar");
  const editorTree = tree?.editor;
  // The tree's style sheet (treeCss), made by the caller: on the server for live pages (the light page puts it in
  // <head>), so the visitor's script doesn't carry the code that writes it.
  const css = root ? (treeStyle ?? "") : "";
  // The page's custom CSS (docs/FUNNELS.md "Custom CSS"), after the page's styles so it wins: on every section page,
  // whatever its content version, in the builder's canvas, previews and the live page alike. Not in the old section
  // editor, whose page isn't in a frame of its own.
  const customCss = frame === undefined ? safeCustomCss(content.customCss) : "";
  const treeRender: TreeRender = {
    block: (n) => <BlockInTree node={n} p={p} />,
    gate: hasGated ? gateNode : undefined,
    toned: (tone, children) => <Toned tone={SECTION_TONES_SET.has(tone ?? "") ? (tone as SectionTone) : undefined} p={p}>{children}</Toned>,
    image: ({ src, alt, style }) => <Img src={src} alt={alt} style={style} className="rounded-none" />,
    ...(editorTree ? { editor: editorTree } : {}),
  };
  return (
    <ImagesContext.Provider value={images}>
    <PageThemeContext.Provider value={{ dark, serif: content.theme.font === "serif", businessName, customCss }}>
    <VslContext.Provider value={vsl}>
    <VslRevealContext.Provider value={{ reveal, onReveal }}>
    <FormsContext.Provider value={{ forms: reveal ? { ...forms, ...(reveal.forms as typeof forms) } : forms, calendars: reveal ? { ...calendars, ...(reveal.calendars as typeof calendars) } : calendars, checkouts, color: p, look, reviews: reviews ?? (reveal?.reviews as PageReviews | undefined) ?? null, order }}>
    <PopupProvider popups={pagePopups(content)} forms={forms} calendars={calendars} checkouts={checkouts} color={p} editing={frame !== undefined || editorTree !== undefined} pageLook={look}>
    <TreeRenderContext.Provider value={treeRender}>
    <div
      ref={revealRef}
      style={style}
      // Visitors always see the page's own colours, never the app's dark mode (globals.css).
      data-light-page={frame === undefined && !editorTree ? "" : undefined}
      className={cn(
        "min-h-full antialiased",
        dark ? "bg-[#0b0b10] text-white" : "bg-white text-[#0b0b10]",
        content.theme.font === "serif" && !fonts.body && "font-serif",
        fonts.heading && "page-heading-font",
        tokens?.heading && "page-heading-color",
      )}
    >
      {fontLinks ? <PageFontLinks hrefs={fonts.hrefs} /> : null}
      {css ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null}
      {customCss ? <style data-custom-css="" dangerouslySetInnerHTML={{ __html: customCss }} /> : null}
      {/* The revealed parts' styles (the tree's style sheet with them in it). The editor marks hidden parts (globals.css). */}
      {reveal?.css ? <style data-vsl-css="" dangerouslySetInnerHTML={{ __html: reveal.css.replace(/</g, "") }} /> : null}
      {/* Animated parts wait until they're on screen (docs/FUNNELS.md "Animations"); before the parts, so none flashes. */}
      {frame === undefined && !editorTree && root && treeHasAnimation(root) ? <script dangerouslySetInnerHTML={{ __html: ANIMATION_SCRIPT }} /> : null}
      {/* Buttons that show or hide parts (docs/FUNNELS.md "Show and hide on click"). */}
      {frame === undefined && !editorTree && root && (treeHasToggle(root) || hasGated) ? <script dangerouslySetInnerHTML={{ __html: TOGGLE_SCRIPT }} /> : null}
      {items.map((item, i) => {
        // A part hidden until the video unlocks: an empty slot keeps its place (nothing of it is on the page yet).
        if (item.slot) return <div key={item.id} data-vsl-slot={item.id} hidden />;
        const s = item.section;
        const editing = frame !== undefined || editorTree !== undefined;
        // Anchors for in-page links: "#pricing", "#faq"… go to the first section of that type,
        // and "#contact" goes to the last section (the usual call to action).
        const firstOfType = s && items.findIndex((x) => x.type === s.type) === i;
        const body = (
          <ImagePriorityContext.Provider value={editing ? "lazy" : i === main ? "high" : i < main ? "eager" : "lazy"}>
            {i === items.length - 1 ? <span id="contact" className="block scroll-mt-4" /> : null}
            {s ? (
              <SectionIdContext.Provider value={s.id}>
              <ButtonEventsContext.Provider value={s.events}>
                <div id={firstOfType ? s.type : undefined} className="scroll-mt-4">
                  <Toned tone={s.tone} p={p}>
                    <SectionBody s={s} />
                  </Toned>
                </div>
              </ButtonEventsContext.Provider>
              </SectionIdContext.Provider>
            ) : (
              <TreeNode node={item.node!} />
            )}
          </ImagePriorityContext.Provider>
        );
        // A sticky menu bar or announcement bar sticks to the page (not in the editor, where it would cover the toolbars).
        const sticky = s && (s.type === "header" || s.type === "bar") && s.sticky && !editing;
        // v1: shown on phones or computers only (the editor shows every section, marked in its toolbar). v2: the tree's
        // style sheet hides blocks by their class.
        const device = item.node ? nodeClass(item.node.id) : frame ? undefined : s?.hideOn === "mobile" ? "max-md:hidden" : s?.hideOn === "desktop" ? "md:hidden" : undefined;
        const blockAttrs = {
          ...(item.node && s && editorTree ? { "data-node-id": item.node.id, "data-node-type": item.node.type } : {}),
          ...(editing && (item.node ? isVslGated(item.node) : s && isVslGated(s)) ? { "data-vsl-gated": "" } : {}),
        };
        return (
          <Fragment key={item.id}>
            {/* After a booking, the next step shows the booked time (docs/CALENDARS.md "Booking calendar in a funnel"). */}
            {i === Math.max(main, 0) && !editing ? <BookedTimeCard color={p} dark={dark} /> : null}
            {item.revealed ? (
              // Sent once the video unlocked: drawn in its place (display: contents keeps the page's layout as it is).
              <div data-vsl-revealed="" style={{ display: "contents" }}>
                {s ? <div className={cn(sticky && "sticky top-0 z-40", device) || undefined}>{body}</div> : body}
              </div>
            ) : s ? (
              <div className={cn(sticky && "sticky top-0 z-40", device) || undefined} data-hide-on={frame || item.node ? undefined : s.hideOn} {...blockAttrs}>
                {frame ? frame(s, i, body) : body}
              </div>
            ) : (
              body
            )}
          </Fragment>
        );
      })}
      {!plainFooter || content.sections.some((s) => s.type === "footer") ? null : (
        <footer className="border-t border-current/10 py-10 text-center text-sm opacity-60">
          © {new Date().getFullYear()} {businessName}
        </footer>
      )}
    </div>
    </TreeRenderContext.Provider>
    </PopupProvider>
    </FormsContext.Provider>
    </VslRevealContext.Provider>
    </VslContext.Provider>
    </PageThemeContext.Provider>
    </ImagesContext.Provider>
  );
}
