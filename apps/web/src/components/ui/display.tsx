import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

/** A card; `data-*` attributes pass through (tests find cards by them). */
export function Card({ children, className, id, ...rest }: { children: ReactNode; className?: string; id?: string; [data: `data-${string}`]: string | undefined }) {
  return (
    <div id={id} className={cn("rounded-xl border border-line bg-surface shadow-xs", id && "scroll-mt-24", className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}

export function CardBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("p-5", className)}>{children}</div>;
}

export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
  back,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  /** A "‹ Back to …" link above the title. */
  back?: { href: string; label: string };
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        {back ? (
          <a href={back.href} className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink">
            <span aria-hidden>‹</span> {back.label}
          </a>
        ) : null}
        {eyebrow ? <div className="mb-1 text-xs font-medium tracking-wide text-muted">{eyebrow}</div> : null}
        <h1 className="text-[1.375rem] leading-tight font-semibold tracking-tight text-ink sm:text-2xl">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

const TONES = {
  neutral: "bg-surface-muted text-muted ring-line",
  brand: "bg-brand-soft text-brand ring-brand/20",
  success: "bg-success/10 text-success ring-success/20",
  danger: "bg-danger/10 text-danger ring-danger/20",
  warning: "bg-warning/10 text-warning ring-warning/25",
} as const;

export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: keyof typeof TONES; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset", TONES[tone], className)}>
      {children}
    </span>
  );
}

const AVATAR_COLORS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#db2777", "#7c3aed", "#2563eb", "#dc2626"];

export function initials(name: string) {
  // Words only: "Ayaana — CAM Launch" is AC, not "A—".
  const parts = name.trim().split(/[\s@._\-–—·|&/()]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? (parts[1]?.[0] ?? "") : "")).toUpperCase();
}

/** Initials avatar with a stable colour per name. */
export function Avatar({ name, size = "md", src }: { name: string; size?: "xs" | "sm" | "md" | "lg" | "xl"; src?: string | null }) {
  const color = AVATAR_COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length];
  const dims = { xs: "size-5 text-[9px]", sm: "size-6 text-[10px]", md: "size-8 text-xs", lg: "size-10 text-sm", xl: "size-16 text-xl" }[size];
  if (src) return <img src={src} alt="" className={cn("shrink-0 rounded-full object-cover", dims)} />;
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white", dims)} style={{ background: color }}>
      {initials(name)}
    </span>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center rounded-xl border border-line bg-surface px-6 py-14 text-center shadow-xs", className)}>
      {Icon ? (
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand ring-1 ring-brand/15">
          <Icon className="size-5" />
        </div>
      ) : null}
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {children ? <div className="mt-1.5 max-w-sm text-sm leading-relaxed text-muted">{children}</div> : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-surface-muted", className)} />;
}

/** Shared table styling. */
export const table = {
  wrap: "overflow-x-auto rounded-xl border border-line bg-surface shadow-xs",
  table: "w-full text-left text-sm",
  head: "border-b border-line bg-surface-muted/60 text-xs font-medium text-muted",
  th: "px-4 py-2.5 font-medium",
  row: "border-b border-line last:border-0 transition-colors hover:bg-surface-muted/60",
  td: "px-4 py-3",
  /**
   * Add to `table` for a list that becomes cards on phones (under 640px, globals.css `.stack-table`). Mark the cells:
   * `data-pick` (checkbox), `data-main` (the name), `data-actions` (buttons) share the card's first line; a cell with
   * `data-label="Status"` becomes a "Status  value" line under it; any other cell takes a full line of its own.
   */
  stack: "stack-table",
};

// Making an Intl formatter costs 30-70 µs and lists format hundreds of values, so each one is made once and reused.
const moneyFormats = new Map<string, Intl.NumberFormat | null>();

export function formatMoney(value: number, currency: string) {
  let f = moneyFormats.get(currency);
  if (f === undefined) {
    try {
      f = new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 });
    } catch {
      f = null; // not a currency code Intl knows
    }
    if (moneyFormats.size < 200) moneyFormats.set(currency, f);
  }
  return f ? f.format(value) : `${currency} ${value.toLocaleString("en-IN")}`;
}

const dateFormats = {
  medium: new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" }),
  // "11 Dec, 4:30 pm": never the ambiguous 11/12/26.
  short: new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
};

export function formatDate(d: Date, style: "medium" | "short" = "medium") {
  return dateFormats[style].format(d);
}

/**
 * A settings page with a side list of its sections (jump links) on wide screens and a scrolling chip row on phones.
 * Give each section's Card the matching `id`.
 */
export function SettingsLayout({ sections, children }: { sections: { id: string; label: string }[]; children: ReactNode }) {
  return (
    <div className="lg:grid lg:grid-cols-[11rem_minmax(0,1fr)] lg:gap-10">
      <nav aria-label="On this page" className="no-scrollbar -mx-1 mb-5 flex gap-1 overflow-x-auto px-1 lg:sticky lg:top-6 lg:mx-0 lg:mb-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0">
        {sections.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className="shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-muted transition-colors hover:text-ink lg:border-0 lg:bg-transparent lg:px-2.5 lg:hover:bg-surface-muted"
          >
            {s.label}
          </a>
        ))}
      </nav>
      <div className="min-w-0 space-y-6">{children}</div>
    </div>
  );
}
