import type { DirectoryMember, MemberRole } from "@asr/core";
import type { LevelLook } from "@asr/core/level-badges";
import { CalendarDays, Clock, MapPin } from "lucide-react";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { Avatar } from "./level";

const JOINED = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", year: "numeric" });

/** "Active 5m ago", "Active 3h ago", "Active 2d ago", then the date (the Members tab and a member's profile). */
export function activeLabel(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `Active ${Math.max(mins, 1)}m ago`;
  if (mins < 24 * 60) return `Active ${Math.floor(mins / 60)}h ago`;
  if (mins < 30 * 24 * 60) return `Active ${Math.floor(mins / (24 * 60))}d ago`;
  return `Active ${JOINED.format(new Date(iso))}`;
}

export const joinedLabel = (iso: string | null) => (iso ? `Joined ${JOINED.format(new Date(iso))}` : null);

/**
 * The role pill next to a name: Owner, Admin or the team's own word (filled in the brand colour), Moderator (outlined).
 * Members have none. On the Members tab the team is "Admin" (like Skool) unless the account named its team.
 */
export function RolePill({ role, color, teamLabel }: { role: MemberRole | null; color: string; teamLabel: string }) {
  if (!role) return null;
  const label = role === "owner" ? "Owner" : role === "admin" ? "Admin" : role === "moderator" ? "Moderator" : teamLabel;
  return role === "moderator" ? (
    <span data-role={role} className="shrink-0 rounded-full px-1.5 py-px text-xs leading-4 font-bold tracking-wide uppercase ring-1 ring-current" style={{ color: "var(--primary-ink)" }}>{label}</span>
  ) : (
    <span data-role={role} className="shrink-0 rounded-full px-1.5 py-px text-xs leading-4 font-bold tracking-wide text-white uppercase" style={{ backgroundColor: color }}>{label}</span>
  );
}

/** Their photo (or initials) with a green dot when they're online, and their level (members only: the team earns no points). */
export function MemberAvatar({
  m,
  color,
  levels,
  size = "md",
}: {
  m: Pick<DirectoryMember, "name" | "level" | "team" | "online" | "role" | "avatar_url">;
  color: string;
  /** The portal's levels, for the badge on the photo. */
  levels?: LevelLook[];
  size?: "md" | "lg" | "xl";
}) {
  const staff = m.team || m.role === "owner" || m.role === "admin";
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar name={m.name} level={staff ? undefined : m.level} levels={levels} color={color} team={m.team} size={size} src={m.avatar_url} />
      {m.online ? (
        <span
          data-online-dot
          className={`absolute rounded-full bg-emerald-500 ring-2 ring-white ${size === "xl" ? "top-1 right-1 size-5" : size === "lg" ? "top-0 right-0 size-4" : "top-0 right-0 size-3"}`}
          title="Online now"
          aria-label="Online now"
          role="img"
        />
      ) : null}
    </span>
  );
}

/** Online now / Active 2h ago, Joined <date> and where they are: one wrapping row on phones, a row each on wider screens. */
export function MemberMeta({ m, stacked = false }: { m: Pick<DirectoryMember, "online" | "last_active" | "joined_at" | "location">; stacked?: boolean }) {
  const active = m.online ? "Online now" : activeLabel(m.last_active);
  const joined = joinedLabel(m.joined_at);
  const rows = [
    active ? { key: "active", icon: m.online ? <span className="m-[3px] size-2.5 rounded-full bg-emerald-500" aria-hidden="true" /> : <Clock className="size-4" aria-hidden="true" />, text: active } : null,
    joined ? { key: "joined", icon: <CalendarDays className="size-4" aria-hidden="true" />, text: joined } : null,
    m.location ? { key: "location", icon: <MapPin className="size-4" aria-hidden="true" />, text: m.location } : null,
  ].filter((r) => r !== null);
  if (!rows.length) return null;
  return (
    <ul className={`mt-2 flex text-[13px] text-[var(--muted)] ${stacked ? "flex-col gap-1.5" : "flex-wrap gap-x-4 gap-y-1 sm:flex-col sm:gap-1.5"}`}>
      {rows.map((r) => (
        <li key={r.key} data-meta={r.key} className="flex min-w-0 items-center gap-2">
          <span className="flex size-4 shrink-0 items-center justify-center text-[var(--muted)]">{r.icon}</span>
          <span className="truncate">{r.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * What the Members tab calls the team: the account's own word for it (Branding → "What you call your team"), else
 * "Admins" and "Admin", like Skool.
 */
export function adminWords(branding?: { teamAlias?: string | null } | null, teamBadge = "Team") {
  const own = branding?.teamAlias?.trim();
  return { Admins: own || "Admins", Admin: own ? teamBadge : "Admin" };
}
