import { initials, personColor } from "@/components/person-avatar";
export { PersonAvatar, personColor } from "@/components/person-avatar";

/**
 * A member's initials on their own colour (the same as in the feed), with their level as a small badge (Skool-style).
 * `color` is the business's colour, for the team.
 */
export function Avatar({ name, level, color, size = "md", team = false }: { name: string; level?: number; color: string; size?: "md" | "lg"; team?: boolean }) {
  const box = size === "lg" ? "size-16 text-xl" : "size-11 text-sm";
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${box}`} style={{ backgroundColor: team ? color : personColor(name) }}>
      {initials(name)}
      {level === undefined ? null : (
        <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-[var(--portal-canvas,#fff)] text-[11px] font-bold text-[var(--portal-ink,#000)] ring-1 ring-black/10" aria-label={`Level ${level}`}>
          {level}
        </span>
      )}
    </span>
  );
}
