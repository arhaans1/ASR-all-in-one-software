import {
  BADGE_CRITERIA,
  BADGE_CRITERIA_LABELS,
  CHALLENGE_STATUSES,
  engagementPickers,
  getChallenge,
  getCommunityApp,
  getEngagementSettings,
  getLevels,
  getPointsRules,
  listBadges,
  listChallengeProgress,
  listChallenges,
  listCommunityAppEvents,
  listCommunityApps,
  listCommunityAppState,
  liveTiers,
  listCommunityTeamMembers,
  listCommunityTeams,
  moderationQueue,
} from "@asr/core";
import { Award, Flag, Inbox, Trophy, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Input, LinkTabs, Select, SelectField, Textarea, table } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../access";
import { AppsTab } from "./apps-tab";
import {
  adjustPointsAction,
  awardBadgeAction,
  badgeAction,
  challengeAction,
  challengeStatusAction,
  challengeTasksAction,
  deleteBadgeAction,
  deleteChallengeAction,
  deleteTeamAction,
  engagementSettingsAction,
  eventLiveAction,
  levelsAction,
  pointsRulesAction,
  resetLevelsAction,
  revokeBadgeAction,
  teamAction,
  teamMembersAction,
  widgetsAction,
} from "./actions";

export const metadata = { title: "Engagement · Courses & Community" };

const TABS = [
  { key: "points", label: "Points" },
  { key: "levels", label: "Levels & badges" },
  { key: "teams", label: "Teams" },
  { key: "challenges", label: "Challenges" },
  { key: "apps", label: "Mini apps" },
  { key: "events", label: "Events & replays" },
  { key: "widgets", label: "Feed widgets" },
  { key: "moderation", label: "Moderation" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const dt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/**
 * The Engagement tab (docs/COMMUNITY.md "Engagement"): points rules, levels and badges, teams, challenges, the events'
 * live room and replays, mini apps, the feed widgets and the moderation queue, for the community being worked on. People with
 * Community; changes need "Moderate the community" (or an account admin), which RLS checks.
 */
export default async function EngagementPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tab?: string; c?: string; app?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(sub);
  if (!ctx.community) notFound();
  const tab: Tab = (TABS.find((t) => t.key === sp.tab)?.key ?? "points") as Tab;
  const portalId = ctx.portal.id;
  const base = `/s/${sub}/learning/engagement`;
  const body = await asPortalUser(portalId, async (tx) => {
    switch (tab) {
      case "points": {
        const [rules, pickers, settings] = await Promise.all([getPointsRules(tx, sub, portalId), engagementPickers(tx, sub, portalId), getEngagementSettings(tx, sub, portalId)]);
        return <PointsTab sub={sub} rules={rules} members={pickers.members} checkins={settings.checkinsEnabled} />;
      }
      case "levels": {
        const [levels, badges, pickers] = await Promise.all([getLevels(tx, sub, portalId), listBadges(tx, sub, portalId), engagementPickers(tx, sub, portalId)]);
        return <LevelsTab sub={sub} levels={levels} badges={badges} members={pickers.members} />;
      }
      case "teams": {
        const [teams, pickers] = await Promise.all([listCommunityTeams(tx, sub, portalId), engagementPickers(tx, sub, portalId)]);
        const members = await Promise.all(teams.map(async (t) => [t.id, (await listCommunityTeamMembers(tx, sub, t.id)).map((m) => m.contactId)] as const));
        return <TeamsTab sub={sub} teams={teams} inTeam={Object.fromEntries(members)} members={pickers.members} />;
      }
      case "challenges": {
        const list = await listChallenges(tx, sub, portalId);
        const open = sp.c && /^[0-9a-f-]{36}$/i.test(sp.c) ? await getChallenge(tx, sub, sp.c) : null;
        const progress = open ? await listChallengeProgress(tx, sub, open.id) : null;
        return <ChallengesTab sub={sub} base={base} list={list} open={open} progress={progress} />;
      }
      case "apps": {
        const [list, tiers] = await Promise.all([listCommunityApps(tx, sub, portalId), liveTiers(tx, sub, portalId)]);
        const open = sp.app && /^[0-9a-f-]{36}$/i.test(sp.app) ? await getCommunityApp(tx, sub, sp.app) : null;
        const [state, events] = open ? await Promise.all([listCommunityAppState(tx, sub, open.id), listCommunityAppEvents(tx, sub, open.id)]) : [null, null];
        return <AppsTab sub={sub} base={base} list={list} open={open && open.portalId === portalId ? open : null} tiers={tiers} state={state} events={events} />;
      }
      case "events": {
        const [pickers, settings] = await Promise.all([engagementPickers(tx, sub, portalId), getEngagementSettings(tx, sub, portalId)]);
        return <EventsTab sub={sub} pickers={pickers} settings={settings} />;
      }
      case "widgets": {
        const settings = await getEngagementSettings(tx, sub, portalId);
        return <WidgetsTab sub={sub} widgets={settings.widgets} />;
      }
      case "moderation": {
        const items = await moderationQueue(tx, sub, { portalId, limit: 200 });
        return <ModerationTab sub={sub} items={items} />;
      }
    }
  });
  return (
    <div className="max-w-5xl" data-engagement-admin={tab}>
      <LinkTabs label="Engagement" tabs={TABS.map((t) => ({ key: t.key, href: `${base}?tab=${t.key}`, label: t.label, on: t.key === tab }))} />
      {body}
    </div>
  );
}

type Member = { id: string; name: string };
function MemberSelect({ members, name = "contactId", label = "Member" }: { members: Member[]; name?: string; label?: string }) {
  return (
    <SelectField label={label} name={name} required defaultValue="">
      <option value="" disabled>
        {members.length ? "Pick a member" : "No members yet"}
      </option>
      {members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </SelectField>
  );
}

// ── Points ──────────────────────────────────────────────────────────────────────────────────────────────────────

function PointsTab({ sub, rules, members, checkins }: { sub: string; rules: Awaited<ReturnType<typeof getPointsRules>>; members: Member[]; checkins: boolean }) {
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title="How members earn points"
          description="Each portal starts fresh. A cap limits the points from one kind of activity per day (on the account's clock); leave it empty for no cap. Undoing something (a deleted post, an unlike) takes its points back. Your team's own activity never counts."
        />
        <ActionForm action={pointsRulesAction.bind(null, sub)}>
          <div className="overflow-x-auto">
            <table className={table.table} data-testid="points-rules">
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Activity</th>
                  <th className={`${table.th} w-28`}>Points</th>
                  <th className={`${table.th} w-32`}>Daily cap</th>
                  <th className={`${table.th} w-20`}>On</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.key} className={table.row}>
                    <td className={table.td}>
                      {r.label}
                      {r.key === "daily_check_in" && !checkins ? <span className="ml-2 text-xs text-muted">(check-ins are off)</span> : null}
                    </td>
                    <td className={table.td}>
                      <Input type="number" name={`points_${r.key}`} defaultValue={r.points} min={0} max={1000} aria-label={`Points for ${r.label}`} />
                    </td>
                    <td className={table.td}>
                      <Input type="number" name={`cap_${r.key}`} defaultValue={r.dailyCap ?? ""} min={0} placeholder="No cap" aria-label={`Daily cap for ${r.label}`} />
                    </td>
                    <td className={table.td}>
                      <input type="checkbox" name={`on_${r.key}`} defaultChecked={r.enabled} className="size-4 accent-[var(--brand)]" aria-label={`${r.label} earns points`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-4">
            <SubmitButton>Save points</SubmitButton>
          </div>
        </ActionForm>
      </Card>
      <Card>
        <CardHeader title="Add or take away points" description="For something done outside the portal. The member sees your note in their points log." />
        <CardBody>
          <ActionForm action={adjustPointsAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_8rem_1fr_auto] sm:items-end">
            <MemberSelect members={members} />
            <Field label="Points" name="points" type="number" required placeholder="10 or -5" />
            <Field label="Note" name="note" maxLength={200} placeholder="Won the weekly quiz" />
            <SubmitButton variant="secondary">Apply</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
    </div>
  );
}

// ── Levels & badges ─────────────────────────────────────────────────────────────────────────────────────────────

function LevelsTab({ sub, levels, badges, members }: { sub: string; levels: Awaited<ReturnType<typeof getLevels>>; badges: Awaited<ReturnType<typeof listBadges>>; members: Member[] }) {
  const rows = [...levels.levels, ...Array.from({ length: Math.max(0, 12 - levels.levels.length) }, () => null)].slice(0, 20);
  const manual = badges.filter((b) => b.criteria === "manual");
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title="Levels"
          description={`${levels.custom ? "Your own levels." : "The default nine levels."} Level 1 starts at 0 points; each next level needs more. Members who were already higher before points started fresh keep their old level for unlocking courses.`}
          actions={
            levels.custom ? (
              <ActionForm action={resetLevelsAction.bind(null, sub)}>
                <SubmitButton variant="ghost" size="sm" confirm="Go back to the default nine levels?">
                  Reset to default
                </SubmitButton>
              </ActionForm>
            ) : null
          }
        />
        <CardBody>
          <ActionForm action={levelsAction.bind(null, sub)} className="space-y-3">
            <div className="grid gap-2" data-testid="levels">
              {rows.map((l, i) => (
                <div key={i} className="grid grid-cols-[3rem_1fr_8rem] items-center gap-2">
                  <span className="text-sm text-muted">#{i + 1}</span>
                  <Input name={`name_${i + 1}`} defaultValue={l?.name ?? ""} placeholder={i === 0 ? "Newcomer" : "Leave empty to skip"} maxLength={40} aria-label={`Level ${i + 1} name`} />
                  <Input type="number" name={`min_${i + 1}`} defaultValue={l ? l.minPoints : ""} min={0} readOnly={i === 0} placeholder="Points" aria-label={`Level ${i + 1} points`} />
                </div>
              ))}
            </div>
            <SubmitButton>Save levels</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Badges" description="Automatic badges arrive when a member reaches the number; “Given by the team” badges you hand out below." />
        {badges.length ? (
          <ul className="divide-y divide-line" data-testid="badges">
            {badges.map((b) => (
              <li key={b.id} className="px-5 py-4">
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    <Award className="size-4" style={{ color: b.color ?? undefined }} aria-hidden="true" />
                    <span className="font-medium text-ink">{b.name}</span>
                    <Badge>{BADGE_CRITERIA_LABELS[b.criteria as keyof typeof BADGE_CRITERIA_LABELS] ?? b.criteria}{b.threshold ? `: ${b.threshold.toLocaleString("en-IN")}` : ""}</Badge>
                    <span className="text-xs text-muted">{b.holders} {b.holders === 1 ? "member" : "members"}</span>
                    {b.enabled ? null : <Badge tone="warning">Off</Badge>}
                  </summary>
                  <div className="mt-3 grid gap-4">
                    <BadgeForm sub={sub} badge={b} />
                    {b.criteria === "manual" ? (
                      <ActionForm action={revokeBadgeAction.bind(null, sub, b.id)} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                        <MemberSelect members={members} label="Take it back from" />
                        <SubmitButton variant="secondary">Take back</SubmitButton>
                      </ActionForm>
                    ) : null}
                    <ActionForm action={deleteBadgeAction.bind(null, sub, b.id)}>
                      <SubmitButton variant="ghost" size="sm" confirm={`Delete the badge "${b.name}"? Members lose it.`}>
                        Delete badge
                      </SubmitButton>
                    </ActionForm>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">No badges yet. Add the first one below.</p>
          </CardBody>
        )}
      </Card>
      <Card>
        <CardHeader title="Add a badge" />
        <CardBody>
          <BadgeForm sub={sub} />
        </CardBody>
      </Card>
      {manual.length ? (
        <Card>
          <CardHeader title="Give a badge" description="Hand a “Given by the team” badge to a member." />
          <CardBody>
            <ActionForm action={awardBadgeAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <SelectField label="Badge" name="badgeId" required defaultValue="">
                <option value="" disabled>
                  Pick a badge
                </option>
                {manual.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </SelectField>
              <MemberSelect members={members} />
              <SubmitButton variant="secondary">Give</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

function BadgeForm({ sub, badge }: { sub: string; badge?: Awaited<ReturnType<typeof listBadges>>[number] }) {
  return (
    <ActionForm action={badgeAction.bind(null, sub)} resetOnSuccess={!badge} className="grid gap-3 sm:grid-cols-2">
      {badge ? <input type="hidden" name="id" value={badge.id} /> : null}
      <Field label="Name" name="name" required maxLength={60} defaultValue={badge?.name ?? ""} placeholder="7-day streak" id={`badge-name-${badge?.id ?? "new"}`} />
      <SelectField label="Earned by" name="criteria" defaultValue={badge?.criteria ?? "points"} id={`badge-criteria-${badge?.id ?? "new"}`}>
        {BADGE_CRITERIA.map((c) => (
          <option key={c} value={c}>
            {BADGE_CRITERIA_LABELS[c]}
          </option>
        ))}
      </SelectField>
      <Field label="How many it takes" name="threshold" type="number" min={1} defaultValue={badge?.threshold ?? ""} placeholder="7" hint="Not used for badges the team gives." id={`badge-threshold-${badge?.id ?? "new"}`} />
      <Field label="Colour" name="color" type="color" defaultValue={badge?.color ?? "#1f7a5c"} id={`badge-color-${badge?.id ?? "new"}`} />
      <Field label="Description" name="description" maxLength={300} defaultValue={badge?.description ?? ""} className="sm:col-span-2" id={`badge-desc-${badge?.id ?? "new"}`} />
      {badge ? <Checkbox name="enabled" defaultChecked={badge.enabled} label="On" /> : null}
      <div className="sm:col-span-2">
        <SubmitButton variant={badge ? "secondary" : "primary"}>{badge ? "Save badge" : "Add badge"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

// ── Teams ───────────────────────────────────────────────────────────────────────────────────────────────────────

function TeamsTab({ sub, teams, inTeam, members }: { sub: string; teams: Awaited<ReturnType<typeof listCommunityTeams>>; inTeam: Record<string, string[]>; members: Member[] }) {
  return (
    <div className="grid gap-6">
      {teams.length ? (
        teams.map((t) => (
          <Card key={t.id} data-team={t.id}>
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  <span className="size-3 rounded-full" style={{ backgroundColor: t.color ?? "var(--brand)" }} aria-hidden="true" />
                  {t.name}
                </span>
              }
              description={`${t.members} ${t.members === 1 ? "member" : "members"}. A member is in one team at a time; the leaderboard can show a team's members only.`}
              actions={
                <ActionForm action={deleteTeamAction.bind(null, sub, t.id)}>
                  <SubmitButton variant="ghost" size="sm" confirm={`Delete the team "${t.name}"?`}>
                    Delete
                  </SubmitButton>
                </ActionForm>
              }
            />
            <CardBody className="grid gap-4">
              <ActionForm action={teamAction.bind(null, sub)} className="grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
                <input type="hidden" name="id" value={t.id} />
                <Field label="Name" name="name" defaultValue={t.name} required maxLength={60} id={`team-name-${t.id}`} />
                <Field label="Colour" name="color" type="color" defaultValue={t.color ?? "#1f7a5c"} id={`team-color-${t.id}`} />
                <SubmitButton variant="secondary">Save</SubmitButton>
              </ActionForm>
              <ActionForm action={teamMembersAction.bind(null, sub, t.id)} className="space-y-3">
                <fieldset>
                  <legend className="mb-2 text-sm font-medium text-ink">Members</legend>
                  {members.length ? (
                    <div className="grid max-h-64 gap-1 overflow-y-auto rounded-lg border border-line p-2 sm:grid-cols-2">
                      {members.map((m) => (
                        <Checkbox key={m.id} name="contactId" value={m.id} defaultChecked={inTeam[t.id]?.includes(m.id)} label={m.name} className="min-h-9" />
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted">No members in this community yet.</p>
                  )}
                </fieldset>
                <SubmitButton variant="secondary">Save members</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        ))
      ) : (
        <EmptyState icon={Users} title="No teams yet">
          Split members into teams (houses, cohorts, cities) and let the leaderboard show each team.
        </EmptyState>
      )}
      <Card>
        <CardHeader title="Add a team" />
        <CardBody>
          <ActionForm action={teamAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
            <Field label="Name" name="name" required maxLength={60} placeholder="Team Phoenix" id="team-name-new" />
            <Field label="Colour" name="color" type="color" defaultValue="#1f7a5c" id="team-color-new" />
            <SubmitButton>Add team</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
    </div>
  );
}

// ── Challenges ──────────────────────────────────────────────────────────────────────────────────────────────────

function ChallengesTab({
  sub,
  base,
  list,
  open,
  progress,
}: {
  sub: string;
  base: string;
  list: Awaited<ReturnType<typeof listChallenges>>;
  open: Awaited<ReturnType<typeof getChallenge>>;
  progress: Awaited<ReturnType<typeof listChallengeProgress>> | null;
}) {
  if (open) {
    const lines = open.taskList.map((t) => `${t.day} | ${t.title}${t.description ? ` | ${t.description}` : ""}`).join("\n");
    return (
      <div className="grid gap-6" data-challenge-admin={open.id}>
        <Link href={`${base}?tab=challenges`} className="text-sm text-brand hover:underline">
          ← All challenges
        </Link>
        <Card>
          <CardHeader
            title={open.title}
            description={`Status: ${open.status}. Members see published challenges under Challenges in the portal.`}
            actions={
              <ActionForm action={challengeStatusAction.bind(null, sub, open.id)} className="flex items-center gap-2">
                <Select name="status" defaultValue={open.status} aria-label="Status">
                  {CHALLENGE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s[0]!.toUpperCase() + s.slice(1)}
                    </option>
                  ))}
                </Select>
                <SubmitButton size="sm">Set</SubmitButton>
              </ActionForm>
            }
          />
          <CardBody>
            <ChallengeForm sub={sub} c={open} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Daily tasks" description='One task per line: day | task | details (optional). For example "1 | Walk 20 minutes | Any pace is fine". Members tick a task from its day.' />
          <CardBody>
            <ActionForm action={challengeTasksAction.bind(null, sub, open.id)} className="space-y-3">
              {open.taskList.map((t) => (
                <input key={t.id} type="hidden" name={`key_${t.day}|${t.title}`} value={t.id} />
              ))}
              <Textarea name="tasks" rows={Math.min(20, Math.max(6, open.taskList.length + 2))} defaultValue={lines} aria-label="Tasks" className="font-mono text-sm" />
              <SubmitButton>Save tasks</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Progress" description={`${progress?.members.length ?? 0} joined · ${progress?.members.filter((m) => m.completedAt).length ?? 0} completed`} />
          {progress?.members.length ? (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Member</th>
                    <th className={table.th}>Tasks done</th>
                    <th className={table.th}>Completed</th>
                  </tr>
                </thead>
                <tbody>
                  {progress.members.map((m) => (
                    <tr key={m.contactId} className={table.row}>
                      <td className={table.td}>{[m.firstName, m.lastName].filter(Boolean).join(" ") || m.email || "Member"}</td>
                      <td className={table.td}>
                        {m.done} / {progress.tasks}
                      </td>
                      <td className={table.td}>{m.completedAt ? dt.format(m.completedAt) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <p className="text-sm text-muted">No one has joined yet.</p>
            </CardBody>
          )}
        </Card>
        <ActionForm action={deleteChallengeAction.bind(null, sub, open.id)}>
          <SubmitButton variant="ghost" size="sm" confirm={`Delete "${open.title}" with its tasks and progress? Points members earned stay.`}>
            Delete challenge
          </SubmitButton>
        </ActionForm>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      {list.length ? (
        <Card>
          <ul className="divide-y divide-line" data-testid="challenges">
            {list.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Flag className="size-4 text-brand" aria-hidden="true" />
                <Link href={`${base}?tab=challenges&c=${c.id}`} className="min-w-0 flex-1 font-medium text-ink hover:text-brand hover:underline">
                  {c.title}
                </Link>
                <Badge tone={c.status === "published" ? "success" : "neutral"}>{c.status}</Badge>
                <span className="text-xs text-muted">
                  {c.startsOn} · {c.days} days · {c.tasks} tasks · {c.participants} joined · {c.completed} completed
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <EmptyState icon={Trophy} title="No challenges yet">
          A challenge is a few days of small daily tasks members do together, like “7 days of morning walks”.
        </EmptyState>
      )}
      <Card>
        <CardHeader title="New challenge" description="Starts as a draft. Add its tasks, then publish it." />
        <CardBody>
          <ChallengeForm sub={sub} />
        </CardBody>
      </Card>
    </div>
  );
}

function ChallengeForm({ sub, c }: { sub: string; c?: NonNullable<Awaited<ReturnType<typeof getChallenge>>> }) {
  const id = c?.id ?? "new";
  return (
    <ActionForm action={challengeAction.bind(null, sub)} className="grid gap-3 sm:grid-cols-2">
      {c ? <input type="hidden" name="id" value={c.id} /> : null}
      <Field label="Name" name="title" required maxLength={120} defaultValue={c?.title ?? ""} placeholder="7-day morning walk" className="sm:col-span-2" id={`ch-title-${id}`} />
      <Field label="First day" name="startsOn" type="date" required defaultValue={c?.startsOn ?? ""} id={`ch-start-${id}`} />
      <Field label="Days" name="days" type="number" min={1} max={365} required defaultValue={c?.days ?? 7} id={`ch-days-${id}`} />
      <Field label="Cover image link" name="coverUrl" type="url" defaultValue={c?.coverUrl ?? ""} placeholder="https://…" className="sm:col-span-2" id={`ch-cover-${id}`} />
      <div className="sm:col-span-2">
        <label htmlFor={`ch-desc-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
          Description
        </label>
        <Textarea id={`ch-desc-${id}`} name="description" rows={3} maxLength={5000} defaultValue={c?.description ?? ""} />
      </div>
      <Checkbox name="allowNotes" defaultChecked={c?.allowNotes ?? false} label="Let members add a short note when they tick a task" className="sm:col-span-2" />
      <div className="sm:col-span-2">
        <SubmitButton>{c ? "Save" : "Create challenge"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

// ── Events & replays ────────────────────────────────────────────────────────────────────────────────────────────

function EventsTab({ sub, pickers, settings }: { sub: string; pickers: Awaited<ReturnType<typeof engagementPickers>>; settings: Awaited<ReturnType<typeof getEngagementSettings>> }) {
  const channelOptions = (
    <>
      <option value="">None</option>
      {pickers.channels.map((c) => (
        <option key={c.id} value={c.id}>
          {c.community} · #{c.name}
        </option>
      ))}
    </>
  );
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="Replays and recordings" description="When you add a replay link to an event, it's posted once to the replay channel. YouTube live rooms cost nothing extra: no paid video service." />
        <CardBody>
          <ActionForm action={engagementSettingsAction.bind(null, sub)} className="grid gap-3">
            <SelectField label="Post replays to" name="replayChannelId" defaultValue={settings.replayChannelId ?? ""}>
              {channelOptions}
            </SelectField>
            <Checkbox name="recordingsPage" defaultChecked={settings.recordingsPage} label="Show a Recordings page in the portal (/recordings) with every replay" />
            <Checkbox name="checkinsEnabled" defaultChecked={settings.checkinsEnabled} label="Let members check in once a day (for points and streaks)" />
            <div>
              <SubmitButton variant="secondary">Save</SubmitButton>
            </div>
          </ActionForm>
        </CardBody>
      </Card>
      {pickers.events.length ? (
        <Card>
          <CardHeader title="Events" description="Add a cover, RSVPs, a YouTube live room or a replay to an event. Create events in a community's Events tab." />
          <ul className="divide-y divide-line" data-testid="engagement-events">
            {pickers.events.map((e) => (
              <li key={e.id} className="px-5 py-4" data-event-admin={e.id}>
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{e.title}</span>
                    <span className="text-xs text-muted">
                      {dt.format(e.startsAt)} · {e.community}
                      {e.repeat ? " · repeats" : ""}
                    </span>
                    {e.joinType === "youtube_live" ? <Badge tone="brand">YouTube Live</Badge> : null}
                    {e.rsvpEnabled ? <Badge>RSVPs</Badge> : null}
                    {e.replayUrl ? <Badge tone="success">Replay</Badge> : null}
                  </summary>
                  <ActionForm action={eventLiveAction.bind(null, sub, e.id)} className="mt-3 grid gap-3 sm:grid-cols-2">
                    <SelectField label="Members join by" name="joinType" defaultValue={e.joinType} id={`ev-join-${e.id}`}>
                      <option value="link">A meeting link or the location</option>
                      <option value="youtube_live">A YouTube live stream in the portal</option>
                      <option value="place">In person, at a place</option>
                    </SelectField>
                    <Field label="YouTube link" name="youtubeUrl" type="url" defaultValue={e.youtubeUrl ?? ""} placeholder="https://youtube.com/live/…" id={`ev-yt-${e.id}`} />
                    <Field label="Cover image link" name="coverUrl" type="url" defaultValue={e.coverUrl ?? ""} placeholder="https://…" id={`ev-cover-${e.id}`} />
                    <Field label="Series name" name="seriesLabel" maxLength={60} defaultValue={e.seriesLabel ?? ""} placeholder="Weekly Q&A" id={`ev-series-${e.id}`} />
                    <Checkbox name="rsvpEnabled" defaultChecked={e.rsvpEnabled} label="Members RSVP (reminders then go only to them)" />
                    <Field label="RSVP limit" name="rsvpLimit" type="number" min={0} defaultValue={e.rsvpLimit ?? ""} placeholder="No limit" id={`ev-limit-${e.id}`} />
                    <Field label="Replay link" name="replayUrl" type="url" defaultValue={e.replayUrl ?? ""} placeholder="https://…" id={`ev-replay-${e.id}`} />
                    <SelectField label="Post the replay to" name="replayChannelId" defaultValue={e.replayChannelId ?? ""} id={`ev-replay-ch-${e.id}`}>
                      <option value="">The portal&apos;s replay channel</option>
                      {pickers.channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.community} · #{c.name}
                        </option>
                      ))}
                    </SelectField>
                    <div className="sm:col-span-2">
                      <SubmitButton variant="secondary">Save event</SubmitButton>
                    </div>
                  </ActionForm>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <EmptyState icon={Flag} title="No events yet">
          Create events in a community&apos;s Events tab, then add RSVPs, a live room or a replay here.
        </EmptyState>
      )}
    </div>
  );
}

// ── Feed widgets ────────────────────────────────────────────────────────────────────────────────────────────────

function WidgetsTab({ sub, widgets }: { sub: string; widgets: Awaited<ReturnType<typeof getEngagementSettings>>["widgets"] }) {
  const hero = widgets.hero ?? {};
  return (
    <Card>
      <CardHeader title="Feed widgets" description="Blocks shown above the community feed: a banner, a countdown to the next live session and the next events." />
      <CardBody>
        <ActionForm action={widgetsAction.bind(null, sub)} className="grid gap-3 sm:grid-cols-2">
          <Checkbox name="heroEnabled" defaultChecked={!!hero.enabled} label="Show a banner" className="sm:col-span-2" />
          <Field label="Banner title" name="heroTitle" maxLength={80} defaultValue={hero.title ?? ""} />
          <Field label="Banner image link" name="heroImageUrl" type="url" defaultValue={hero.imageUrl ?? ""} placeholder="https://…" />
          <div className="sm:col-span-2">
            <label htmlFor="heroBody" className="mb-1.5 block text-sm font-medium text-ink">
              Banner text
            </label>
            <Textarea id="heroBody" name="heroBody" rows={2} maxLength={300} defaultValue={hero.body ?? ""} />
          </div>
          <Field label="Button text" name="heroCtaLabel" maxLength={40} defaultValue={hero.ctaLabel ?? ""} placeholder="Join the challenge" />
          <Field label="Button link" name="heroCtaUrl" defaultValue={hero.ctaUrl ?? ""} placeholder="/challenges or https://…" />
          <Checkbox name="countdownEnabled" defaultChecked={!!widgets.countdown?.enabled} label="Count down to the next YouTube live session" className="sm:col-span-2" />
          <Checkbox name="eventsEnabled" defaultChecked={!!widgets.events?.enabled} label="Show the next events as a row of cards" className="sm:col-span-2" />
          <div className="sm:col-span-2">
            <SubmitButton>Save widgets</SubmitButton>
          </div>
        </ActionForm>
      </CardBody>
    </Card>
  );
}

// ── Moderation ──────────────────────────────────────────────────────────────────────────────────────────────────

function ModerationTab({ sub, items }: { sub: string; items: Awaited<ReturnType<typeof moderationQueue>> }) {
  if (!items.length) {
    return (
      <EmptyState icon={Inbox} title="Nothing waiting">
        Members&apos; posts waiting for approval and reported posts show here.
      </EmptyState>
    );
  }
  return (
    <Card>
      <CardHeader title="Waiting for the team" description="Oldest first. Open a post to approve or decline it in its community." />
      <ul className="divide-y divide-line" data-testid="moderation-queue">
        {items.map((it) =>
          it.kind === "pending_post" ? (
            <li key={`p-${it.id}`} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="warning">Waiting for approval</Badge>
                <span className="text-sm font-medium text-ink">{it.author}</span>
                <span className="text-xs text-muted">
                  in {it.communityName} · {dt.format(new Date(it.at))}
                </span>
              </div>
              {it.title ? <p className="mt-1 font-medium text-ink">{it.title}</p> : null}
              <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap text-muted">{it.body}</p>
              <Link href={`/s/${sub}/learning/community/${it.communityId}`} className="mt-1 inline-block text-sm text-brand hover:underline">
                Review in the community
              </Link>
            </li>
          ) : (
            <li key={`r-${it.id}`} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="danger">Reported</Badge>
                {it.status ? <Badge>{it.status}</Badge> : null}
                {it.at ? <span className="text-xs text-muted">{dt.format(new Date(it.at))}</span> : null}
              </div>
              {it.reason ? <p className="mt-1 text-sm text-ink">{it.reason}</p> : null}
            </li>
          ),
        )}
      </ul>
    </Card>
  );
}
