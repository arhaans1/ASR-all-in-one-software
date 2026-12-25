/**
 * The engagement pages' classes (docs/COMMUNITY.md "Points"), drawn only from the portal theme's tokens
 * (docs/PORTAL-THEME.md "Drawing it"), so they follow Warm Beige, Futuristic Dark or the admin's own colours.
 */
export const eCard = "rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]";
export const eMuted = "text-[var(--muted)]";
const control =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-control,12px)] px-4 text-sm font-semibold transition duration-200 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-60";
export const ePrimary = `${control} bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90`;
export const eSecondary = `${control} border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-alt)]`;
export const eGhost = `${control} text-[var(--link)] hover:bg-[var(--surface-alt)]`;
/** A segmented control's option (periods, tabs). */
export const eSegment = (on: boolean) =>
  `flex min-h-11 items-center justify-center rounded-[var(--radius-control,12px)] px-3.5 text-sm whitespace-nowrap transition duration-150 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] ${
    on ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary-ink)]" : "font-medium text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:text-[var(--text)]"
  }`;
export const eSegments = "flex gap-1 overflow-x-auto rounded-[calc(var(--radius-control,12px)+4px)] border border-[var(--border)] bg-[var(--surface)] p-1";
export const eChip = "inline-flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-[13px] font-medium text-[var(--text-soft)]";
export const eInput =
  "min-h-11 w-full rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--text)] placeholder:text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--primary)]";
export const MEDALS = ["var(--medal-gold, #d4a017)", "var(--medal-silver, #9ca3af)", "var(--medal-bronze, #b45309)"] as const;
