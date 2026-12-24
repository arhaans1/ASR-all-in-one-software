import "server-only";
import { canSeeAgencySection, listTeamNotes } from "@asr/core";
import type { UserTx } from "@asr/db";
import type { ProjectNote, TeamNote } from "@/components/team-notes/panel";
import { requireAgencyHub, type SubAccountContext } from "./session";

/**
 * Who sees a client's Team notes (docs/COMM-HUB.md "Team notes"): the agency's own team with the Client Hub, never the
 * client's people. Someone assigned to some clients only has the project's own notes instead. Saving asks again
 * (assertAgencySection), and row-level security keeps the notes to the agency's members either way.
 */
export async function canSeeTeamNotes(ctx: SubAccountContext): Promise<boolean> {
  if (!ctx.agencyMember) return false;
  const hub = await requireAgencyHub(ctx.agency.id);
  return !hub.assigned && canSeeAgencySection(hub, "chat");
}

/** A client's notes for the editor, oldest first, so the tabs keep their place while notes are edited. */
export async function loadTeamNotes(tx: UserTx, subAccountId: string): Promise<TeamNote[]> {
  const notes = await listTeamNotes(tx, subAccountId);
  return notes
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((n) => ({ id: n.id, title: n.title, content: n.content, updatedAt: n.updatedAt.toISOString(), updatedBy: n.updatedBy }));
}

/** The project's own notes ("Quick notes" before): its text, with the links that used to have a box of their own under it. */
export function projectNote(project: { id: string; notes: { notes: string; links: string; updatedAt: Date } | null } | null): ProjectNote | null {
  if (!project?.notes) return null;
  const { notes, links, updatedAt } = project.notes;
  return { projectId: project.id, content: [notes.trimEnd(), links.trim()].filter(Boolean).join("\n\n"), updatedAt: updatedAt.toISOString() };
}
