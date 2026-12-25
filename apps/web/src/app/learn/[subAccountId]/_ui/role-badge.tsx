import type { StudentCommunityRoles } from "@asr/core";

type Author = { team: boolean; contact_id?: string };

/** The badge an author gets: "Team" for the team (written in the app, or an owner or admin), "Moderator" for moderators. */
export function authorRole(author: Author, roles: StudentCommunityRoles["roles"]): "team" | "moderator" | null {
  if (author.team) return "team";
  const role = author.contact_id ? roles[author.contact_id] : undefined;
  return role === "moderator" ? "moderator" : role ? "team" : null;
}

/** Whether the viewer may remove this author's post or comment (as app.community_mod_can_remove decides). */
export function canRemove(me: StudentCommunityRoles["me"], author: Author, roles: StudentCommunityRoles["roles"]) {
  if (me === "owner" || me === "admin") return true;
  return me === "moderator" && authorRole(author, roles) !== "team";
}

/** "Team", or what the business calls its team (Branding → "What you call your team"). */
export function RoleBadge({ role, color, teamLabel }: { role: "team" | "moderator" | null; color: string; teamLabel?: string }) {
  if (!role) return null;
  return role === "team" ? (
    <span className="rounded-full px-1.5 py-px text-xs font-bold tracking-wide text-white uppercase" style={{ backgroundColor: color }}>{teamLabel || "Team"}</span>
  ) : (
    <span className="rounded-full px-1.5 py-px text-xs font-bold tracking-wide uppercase ring-1 ring-current" style={{ color: "var(--primary-ink)" }}>Moderator</span>
  );
}
