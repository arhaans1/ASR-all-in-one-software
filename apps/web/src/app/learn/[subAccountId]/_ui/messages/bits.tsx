"use client";

import { Users } from "lucide-react";
import { initials, personColor } from "@/components/person-avatar";

/**
 * Small shared pieces of Messages: faces, times and sizes. Times are in India's time zone, as the rest of the portal
 * (the server renders them too, so both sides agree).
 */

const ZONE = "Asia/Kolkata";
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const clock = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, weekday: "short" });
const longDay = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, weekday: "long", day: "numeric", month: "short" });
const shortDate = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, day: "numeric", month: "short" });
const fullDate = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, day: "numeric", month: "short", year: "numeric" });

export const dayOf = (iso: string) => dayKey.format(new Date(iso));
const daysAgo = (iso: string, now = Date.now()) => Math.round((Date.parse(`${dayOf(new Date(now).toISOString())}T00:00:00Z`) - Date.parse(`${dayOf(iso)}T00:00:00Z`)) / 86_400_000);

/** The inbox's time: "10:42 am" today, "Yesterday", "Mon" this week, then "12 Dec". */
export function listTime(iso: string) {
  const d = daysAgo(iso);
  if (d <= 0) return clock.format(new Date(iso));
  if (d === 1) return "Yesterday";
  if (d < 7) return weekday.format(new Date(iso));
  return shortDate.format(new Date(iso));
}
export const timeOf = (iso: string) => clock.format(new Date(iso));

/** A day separator in a thread: "Today", "Yesterday", "Monday, 12 Dec", or the full date for older years. */
export function dayLabel(iso: string) {
  const d = daysAgo(iso);
  if (d <= 0) return "Today";
  if (d === 1) return "Yesterday";
  if (d < 300) return longDay.format(new Date(iso));
  return fullDate.format(new Date(iso));
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
export function duration(ms: number | null | undefined) {
  const s = Math.round((ms ?? 0) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const SIZES = { sm: "size-8 text-[13px]", md: "size-11 text-sm", lg: "size-14 text-base", xl: "size-20 text-2xl" } as const;
type Size = keyof typeof SIZES;

/** A member's photo, or their initials on their own colour, with a green dot while they're online. */
export function Face({ name, src, size = "md", online = false, className = "" }: { name: string; src?: string | null; size?: Size; online?: boolean; className?: string }) {
  const photo = src?.startsWith("https://") ? src : null;
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-[#fff] ${SIZES[size]} ${className}`} style={{ backgroundColor: personColor(name || "?") }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- a member's own photo
        <img src={photo} alt="" loading="lazy" decoding="async" className="size-full rounded-full object-cover" />
      ) : (
        initials(name || "?")
      )}
      {online ? <span aria-label="Online" className="absolute right-0 bottom-0 size-3 rounded-full bg-[var(--success)] ring-2 ring-[var(--surface)]" /> : null}
    </span>
  );
}

/**
 * A conversation's face: the other member's for a one-to-one; for a group its photo (served to its members only), or
 * two members' faces stacked, or a group icon.
 */
export function ThreadFace({
  thread,
  base,
  size = "md",
  online = false,
}: {
  thread: { id: string; kind: "dm" | "group"; title: string; avatar_url?: string | null; has_photo: boolean; faces?: { name: string; avatar_url: string | null }[] | null };
  base: string;
  size?: Size;
  online?: boolean;
}) {
  if (thread.kind === "dm") return <Face name={thread.title} src={thread.avatar_url} size={size} online={online} />;
  if (thread.has_photo)
    return (
      <span className={`relative inline-flex shrink-0 overflow-hidden rounded-full bg-[var(--surface-alt)] ${SIZES[size]}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a private photo behind the portal's own route */}
        <img src={`${base}/messages/photo/${thread.id}`} alt="" loading="lazy" className="size-full object-cover" />
      </span>
    );
  const faces = thread.faces ?? [];
  if (faces.length >= 2 && size !== "sm") {
    // Two faces, each a size smaller, overlapping corner to corner.
    const inner = ({ md: "sm", lg: "md", xl: "lg" } as const)[size];
    return (
      <span className={`relative inline-block shrink-0 ${SIZES[size]}`} aria-hidden="true">
        <span className="absolute top-0 left-0 inline-flex">
          <Face name={faces[0]!.name} src={faces[0]!.avatar_url} size={inner} />
        </span>
        <span className="absolute right-0 bottom-0 inline-flex rounded-full ring-2 ring-[var(--surface)]">
          <Face name={faces[1]!.name} src={faces[1]!.avatar_url} size={inner} />
        </span>
      </span>
    );
  }
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-[var(--primary-ink)] ${SIZES[size]}`} aria-hidden="true">
      <Users className="size-1/2" />
    </span>
  );
}

/** Shared classes: a quiet icon button (44 px on phones), and the theme's card. */
export const iconBtn =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--surface-alt)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] motion-reduce:transition-none lg:size-10";
export const pane = "border border-[var(--border)] bg-[var(--surface)] rounded-[var(--radius-card,16px)]";
export const primaryBtn =
  "inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-control,12px)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-fg)] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:opacity-50 motion-reduce:transition-none";
export const ghostBtn =
  "inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-control,12px)] border border-[var(--border)] px-4 text-sm font-medium text-[var(--text)] transition-colors duration-150 hover:bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:opacity-50 motion-reduce:transition-none";
export const field =
  "h-11 w-full rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)] outline-none placeholder:text-[var(--muted)] focus:border-[var(--primary)] lg:text-sm";
