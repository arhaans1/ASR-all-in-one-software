export { PersonAvatar, personColor } from "@/components/person-avatar";

/** A member's level as a small badge on their initial (Skool-style). */
export function Avatar({ name, level, color, size = "md" }: { name: string; level?: number; color: string; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-16 text-2xl" : "size-11 text-base";
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${box}`} style={{ backgroundColor: color }}>
      {name.trim().charAt(0).toUpperCase() || "?"}
      {level === undefined ? null : (
        <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-white text-[11px] font-bold text-black ring-1 ring-black/10" aria-label={`Level ${level}`}>
          {level}
        </span>
      )}
    </span>
  );
}
