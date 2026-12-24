import { type getProject } from "@asr/core";
import { buildJourney } from "@asr/core/project-journey";
import { summarizeProject } from "@asr/core/project-progress";
import type { ComponentProps, ReactNode } from "react";
import { NotesSwitch } from "@/components/team-notes/panel-state";
import { TeamNotesPanel } from "@/components/team-notes/panel";
import { cn } from "@/components/ui/cn";
import { RoadCard } from "./road";

export type Project = NonNullable<Awaited<ReturnType<typeof getProject>>>;

/** The Road to launch of a project, the same for the team and the client. */
export function ProjectRoad({ project, audience, clientName, funnelName }: { project: Project; audience: "team" | "client"; clientName: string; funnelName: string | null }) {
  const now = new Date();
  const summary = summarizeProject(project.phases, now);
  return <RoadCard journey={buildJourney(summary, now, project.createdAt)} summary={summary} audience={audience} eyebrow={[clientName, funnelName ?? project.name].filter(Boolean).join(" · ")} now={now} />;
}

/** How many notes there are to open: the count on the phone's "Team notes" buttons. */
export const notesCount = (p: Pick<ComponentProps<typeof TeamNotesPanel>, "notes" | "project">) => (p.notes?.length ?? 0) + (p.project && (p.project.content.trim() || !p.notes) ? 1 : 0);

/**
 * The tasks with the Team notes beside them (docs/PROJECTS.md "Dashboard tabs"): a fixed 350px card on a wide screen, under the
 * tasks where there isn't room for two columns, and a screen of its own on a phone (Tasks | Team notes). `notes` is null
 * for the client's side, where only the tasks show.
 */
export function TasksAndNotes({ notes, children, stickyTop = "xl:top-0", footer }: { notes: ComponentProps<typeof TeamNotesPanel> | null; children: ReactNode; stickyTop?: string; footer?: ReactNode }) {
  if (!notes) return <div className="min-w-0 space-y-4">{children}{footer}</div>;
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_350px]">
      <div className="min-w-0 space-y-3 lg:space-y-4">
        <NotesSwitch count={notesCount(notes)} />
        {children}
        {footer}
      </div>
      <TeamNotesPanel key={notes.subAccountId + (notes.project?.projectId ?? "")} {...notes} className={cn("lg:h-[30rem] xl:sticky xl:h-[min(44rem,calc(100dvh-9rem))]", stickyTop)} />
    </div>
  );
}
