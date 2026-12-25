/** Avatar colours that white initials read on (4.5:1), picked from the name so a person keeps theirs everywhere. */
const PALETTE = ["#4f46e5", "#0e7490", "#047857", "#b45309", "#db2777", "#7c3aed", "#2563eb", "#dc2626", "#0f766e", "#9333ea"];
export const personColor = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
};
export const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.charAt(0) ?? "?") + (parts.length > 1 ? parts[parts.length - 1]!.charAt(0) : "")).toUpperCase();
};

/**
 * A person in the feed and comments: their initials on their own colour; the team's on the brand colour with a small
 * mark, so members can tell who's from the business at a glance.
 */
export function PersonAvatar({ name, team = false, brand, size = "md" }: { name: string; team?: boolean; brand: string; size?: "sm" | "md" }) {
  const box = size === "sm" ? "size-8 text-[13px]" : "size-10 text-sm";
  return (
    <span aria-hidden="true" className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${team ? "text-white" : "text-[#fff]"} ${box}`} style={{ backgroundColor: team ? brand : personColor(name) }}>
      {initials(name)}
      {team ? <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-white" style={{ backgroundColor: "#16a34a" }} /> : null}
    </span>
  );
}
