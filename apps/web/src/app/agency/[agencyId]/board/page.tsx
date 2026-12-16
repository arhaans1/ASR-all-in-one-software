import { DONE_DAYS, getTeamBoard, listAgencyTeam, listSubAccounts } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { TeamBoardView } from "./board";

export const metadata = { title: "My board" };

export default async function TeamBoardPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ user?: string }> }) {
  const { agencyId } = await params;
  const { user } = await searchParams;
  const ctx = await requireAgencySection(agencyId, "board");
  const canSeeAll = ctx.role !== "staff"; // owners (and super admins) see every board
  const { team, clients } = await asUser(async (tx) => ({ team: await listAgencyTeam(tx, agencyId), clients: await listSubAccounts(tx, agencyId) }));
  const boardUserId = canSeeAll && user && team.some((m) => m.userId === user) ? user : ctx.userId;
  const board = await asUser((tx) => getTeamBoard(tx, agencyId, boardUserId));
  const person = team.find((m) => m.userId === boardUserId);
  const mine = boardUserId === ctx.userId;
  return (
    <>
      <PageHeader
        title={mine ? "My board" : `${person?.name || person?.email || "Team member"}'s board`}
        description={mine ? "Your own to-dos, tasks colleagues handed you, and project tasks assigned to you (moving one to Done ticks it on its project). Only you and the agency owners see this board." : "You're viewing a team member's board as an agency owner."}
      />
      <TeamBoardView
        key={boardUserId}
        agencyId={agencyId}
        boardUserId={boardUserId}
        me={ctx.userId}
        canSeeAll={canSeeAll}
        team={team.map((m) => ({ id: m.userId, name: m.name || m.email || "Team member" }))}
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        tasks={board.tasks.map((x) => ({ ...x, createdAt: x.createdAt.toISOString(), completedAt: x.completedAt?.toISOString() ?? null, archivedAt: x.archivedAt?.toISOString() ?? null }))}
        previousDone={board.previousDone}
        doneDays={DONE_DAYS}
      />
    </>
  );
}
