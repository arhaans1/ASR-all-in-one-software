import {
  BADGE_CRITERIA,
  BADGE_CRITERIA_LABELS,
  CHALLENGE_STATUSES,
  describeLevelStep,
  engagementPickers,
  eventAttendanceFor,
  getChallenge,
  getCommunityApp,
  getEngagementSettings,
  getLevels,
  getPointsRules,
  LEVEL_STEP_KINDS,
  LEVEL_STEP_LABELS,
  LEVEL_UNLOCK_MODE_LABELS,
  LEVEL_UNLOCK_MODES,
  levelStepPickers,
  listBadges,
  listChannelPointsRules,
  listCustomPointActions,
  listLevelSteps,
  pastEventDates,
  listChallengeProgress,
  listChallenges,
  listCommunityAppEvents,
  listCommunityApps,
  listCommunityAppState,
  liveTiers,
  listCommunityTeamMembers,
  listCommunityTeams,
  moderationQueue,
  railItems,
  syncBadgeCatalog,
} from "@asr/core";
import { Flag, Inbox, Trophy, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Input, LinkTabs, Select, SelectField, Textarea, table } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../access";
import { AppsTab } from "./apps-tab";
import { BadgePicture } from "@/app/learn/[subAccountId]/_ui/badge-picture";
import { BadgeImageField } from "./badge-image";
import {
  adjustPointsAction,
  attendanceAction,
  awardActionAction,
  awardBadgeAction,
  channelRuleAction,
  customActionAction,
  deleteChannelRuleAction,
  deleteCustomActionAction,
  deleteLevelStepAction,
  effortOnlyAction,
  levelStepAction,
  unmarkAttendanceAction,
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
  railAction,
  resetLevelsAction,
  revokeBadgeAction,
  teamAction,
  teamMembersAction,
  widgetsAction,
} from "./actions";
import { LevelBadge } from "@/app/learn/[subAccountId]/_ui/level-badge";
import { LevelBadgeField } from "./level-look";
import { LevelStepForm } from "./level-step-form";
import { RailOrder } from "./rail-order";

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
export default async function EngagementPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tab?: string; c?: string; attend?: string; at?: string; app?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(sub);
  if (!ctx.community) notFound();
  const tab: Tab = (TABS.find((t) => t.key === sp.tab)?.key ?? "points") as Tab;
  const portalId = ctx.portal.id;
  const base = `/s/${sub}/learning/engagement`;
  // Members' Badges section shows how each badge looks and is earned from a list the team's writes keep; communities from
  // before that get theirs the first time someone who can change badges opens this tab. Writes only when it differs.
  if (tab === "levels") {
    await asPortalUser(portalId, (tx) => syncBadgeCatalog(tx, { agencyId: ctx.agency.id, subAccountId: sub, portalId })).catch((error) => console.error("badge list sync failed", error));
  }
  const body = await asPortalUser(portalId, async (tx) => {
    switch (tab) {
      case "points": {
        const [rules, pickers, settings, channelRules, actions] = await Promise.all([
          getPointsRules(tx, sub, portalId),
          engagementPickers(tx, sub, portalId),
          getEngagementSettings(tx, sub, portalId),
          listChannelPointsRules(tx, sub, portalId),
          listCustomPointActions(tx, sub, portalId),
        ]);
        return <PointsTab sub={sub} rules={rules} pickers={pickers} settings={settings} channelRules={channelRules} actions={actions} />;
      }
      case "levels": {
        const [levels, badges, pickers, steps, stepPickers, settings] = await Promise.all([
          getLevels(tx, sub, portalId),
          listBadges(tx, sub, portalId),
          engagementPickers(tx, sub, portalId),
          listLevelSteps(tx, sub, portalId),
          levelStepPickers(tx, sub, portalId),
          getEngagementSettings(tx, sub, portalId),
        ]);
        return <LevelsTab sub={sub} levels={levels} badges={badges} members={pickers.members} steps={steps} stepPickers={stepPickers} effortOnly={settings.effortOnlyMode} />;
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
        const event = sp.attend && /^[0-9a-f-]{36}$/i.test(sp.attend) ? pickers.events.find((e) => e.id === sp.attend) : undefined;
        if (event) {
          const dates = await pastEventDates(tx, event.id);
          const at = dates.find((d) => d.toISOString() === sp.at) ?? dates[0] ?? null;
          const list = at ? await eventAttendanceFor(tx, sub, event.id, at) : [];
          return <AttendancePanel sub={sub} base={base} event={event} dates={dates} at={at} list={list} members={pickers.members} />;
        }
        return <EventsTab sub={sub} base={base} pickers={pickers} settings={settings} />;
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

function PointsTab({
  sub,
  rules,
  pickers,
  settings,
  channelRules,
  actions,
}: {
  sub: string;
  rules: Awaited<ReturnType<typeof getPointsRules>>;
  pickers: Awaited<ReturnType<typeof engagementPickers>>;
  settings: Awaited<ReturnType<typeof getEngagementSettings>>;
  channelRules: Awaited<ReturnType<typeof listChannelPointsRules>>;
  actions: Awaited<ReturnType<typeof listCustomPointActions>>;
}) {
  const members = pickers.members;
  const checkins = settings.checkinsEnabled;
  const ruled = new Set(channelRules.map((r) => r.channelId));
  return (
    <div className="grid gap-6">
      <Card data-testid="effort-only">
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              Effort-only mode {settings.effortOnlyMode ? <Badge tone="success">On</Badge> : null}
            </span>
          }
          description="For health, fertility, weight-loss or money programmes: points, levels and badges reward showing up and doing the work, never personal results like weight lost or money made. While it's on, level steps can only count effort. Members see your note on their points panel."
        />
        <CardBody>
          <ActionForm action={effortOnlyAction.bind(null, sub)} className="grid gap-3">
            <Checkbox name="effortOnlyMode" defaultChecked={settings.effortOnlyMode} label="Reward effort only" />
            <SelectField label="Where members share their wins (optional)" name="winsChannelId" defaultValue={settings.winsChannelId ?? ""} id="effort-wins">
              <option value="">None</option>
              {pickers.channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.community} · #{c.name}
                </option>
              ))}
            </SelectField>
            <div>
              <label htmlFor="effort-notice" className="mb-1.5 block text-sm font-medium text-ink">
                Note to members
              </label>
              <Textarea
                id="effort-notice"
                name="effortOnlyNotice"
                rows={3}
                maxLength={2000}
                defaultValue={settings.effortOnlyNotice ?? ""}
                placeholder="Here we celebrate effort: every check-in, lesson and live call counts. Everyone's journey is different, so results are never ranked."
              />
            </div>
            <div>
              <SubmitButton variant="secondary">Save</SubmitButton>
            </div>
          </ActionForm>
        </CardBody>
      </Card>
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
      <Card data-testid="channel-points">
        <CardHeader
          title="Channel points"
          description="Posting in one of these channels earns its own points instead of “Write a post” (0 is fine for a channel that's only for check-ins). Tick “Check-in” to make a member's post there their daily check-in: it counts once a day, together with the check-in button, never double."
        />
        {channelRules.length ? (
          <ul className="divide-y divide-line">
            {channelRules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-end gap-3 px-5 py-3">
                <ActionForm action={channelRuleAction.bind(null, sub)} className="grid flex-1 gap-3 sm:grid-cols-[1fr_6rem_7rem_auto_auto] sm:items-end">
                  <input type="hidden" name="channelId" value={r.channelId} />
                  <p className="text-sm font-medium text-ink">
                    {r.communityName} · #{r.channelName}
                  </p>
                  <Field label="Points" name="points" type="number" min={0} max={1000} defaultValue={r.points} id={`cr-points-${r.id}`} />
                  <Field label="Daily cap" name="dailyCap" type="number" min={0} defaultValue={r.dailyCap ?? ""} placeholder="No cap" id={`cr-cap-${r.id}`} />
                  <div className="flex flex-col gap-1">
                    <Checkbox name="enabled" defaultChecked={r.enabled} label="On" />
                    <Checkbox name="countsAsCheckin" defaultChecked={r.countsAsCheckin} label="Check-in" />
                  </div>
                  <SubmitButton variant="secondary" size="sm">
                    Save
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={deleteChannelRuleAction.bind(null, sub, r.channelId)}>
                  <SubmitButton variant="ghost" size="sm" confirm={`Remove the points rule for #${r.channelName}?`}>
                    Remove
                  </SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        ) : null}
        <CardBody>
          <ActionForm action={channelRuleAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_6rem_7rem_auto_auto] sm:items-end">
            <SelectField label="Channel" name="channelId" required defaultValue="" id="cr-new-channel">
              <option value="" disabled>
                Pick a channel
              </option>
              {pickers.channels
                .filter((c) => !ruled.has(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.community} · #{c.name}
                  </option>
                ))}
            </SelectField>
            <Field label="Points" name="points" type="number" min={0} max={1000} defaultValue={3} id="cr-new-points" />
            <Field label="Daily cap" name="dailyCap" type="number" min={0} placeholder="No cap" id="cr-new-cap" />
            <Checkbox name="countsAsCheckin" label="Check-in" />
            <SubmitButton variant="secondary">Add</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
      <Card data-testid="custom-actions">
        <CardHeader
          title="Custom point actions"
          description="Your own reasons to give points, like “Shared a win” or “Booked a 1:1”: set the points once, then give them to members in one click. Level steps can count them. Mark an action as a result (not effort) if it counts something like weight lost or money made: in effort-only mode those can't be level steps."
        />
        {actions.length ? (
          <ul className="divide-y divide-line">
            {actions.map((a) => (
              <li key={a.id} className="px-5 py-3">
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{a.label}</span>
                    <Badge>{a.points} pts</Badge>
                    {a.dailyCap ? <span className="text-xs text-muted">cap {a.dailyCap}/day</span> : null}
                    {a.isEffortOnly ? null : <Badge tone="warning">Counts a result</Badge>}
                    {a.enabled ? null : <Badge tone="warning">Off</Badge>}
                  </summary>
                  <div className="mt-3 grid gap-3">
                    <CustomActionForm sub={sub} a={a} />
                    <ActionForm action={deleteCustomActionAction.bind(null, sub, a.id)}>
                      <SubmitButton variant="ghost" size="sm" confirm={`Delete "${a.label}"? Points already given stay.`}>
                        Delete action
                      </SubmitButton>
                    </ActionForm>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        ) : null}
        <CardBody className="grid gap-6">
          <CustomActionForm sub={sub} />
          {actions.some((a) => a.enabled) ? (
            <ActionForm action={awardActionAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" data-testid="give-action">
              <SelectField label="Give" name="actionKey" required defaultValue="" id="give-action-key">
                <option value="" disabled>
                  Pick an action
                </option>
                {actions
                  .filter((a) => a.enabled)
                  .map((a) => (
                    <option key={a.id} value={a.actionKey}>
                      {a.label} ({a.points} pts)
                    </option>
                  ))}
              </SelectField>
              <MemberSelect members={members} label="To" />
              <Field label="Note" name="note" maxLength={200} placeholder="Shared their first sale" id="give-action-note" />
              <SubmitButton variant="secondary">Give</SubmitButton>
            </ActionForm>
          ) : null}
        </CardBody>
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

function CustomActionForm({ sub, a }: { sub: string; a?: Awaited<ReturnType<typeof listCustomPointActions>>[number] }) {
  const id = a?.id ?? "new";
  return (
    <ActionForm action={customActionAction.bind(null, sub)} resetOnSuccess={!a} className="grid gap-3 sm:grid-cols-[1fr_6rem_7rem]">
      {a ? <input type="hidden" name="id" value={a.id} /> : null}
      <Field label="Action" name="label" required maxLength={60} defaultValue={a?.label ?? ""} placeholder="Shared a win" id={`ca-label-${id}`} />
      <Field label="Points" name="points" type="number" min={1} max={1000} required defaultValue={a?.points ?? 5} id={`ca-points-${id}`} />
      <Field label="Daily cap" name="dailyCap" type="number" min={0} defaultValue={a?.dailyCap ?? ""} placeholder="No cap" id={`ca-cap-${id}`} />
      <Field label="Description" name="description" maxLength={300} defaultValue={a?.description ?? ""} className="sm:col-span-3" id={`ca-desc-${id}`} />
      <Checkbox name="isEffortOnly" defaultChecked={a?.isEffortOnly ?? true} label="Counts effort (not a result like weight lost or money made)" className="sm:col-span-3" />
      {a ? <Checkbox name="enabled" defaultChecked={a.enabled} label="On" className="sm:col-span-3" /> : null}
      <div className="sm:col-span-3">
        <SubmitButton variant={a ? "secondary" : "primary"}>{a ? "Save action" : "Add action"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

// ── Levels & badges ─────────────────────────────────────────────────────────────────────────────────────────────

function LevelsTab({
  sub,
  levels,
  badges,
  members,
  steps,
  stepPickers,
  effortOnly,
}: {
  sub: string;
  levels: Awaited<ReturnType<typeof getLevels>>;
  badges: Awaited<ReturnType<typeof listBadges>>;
  members: Member[];
  steps: Awaited<ReturnType<typeof listLevelSteps>>;
  stepPickers: Awaited<ReturnType<typeof levelStepPickers>>;
  effortOnly: boolean;
}) {
  const rows = [...levels.levels, ...Array.from({ length: Math.max(0, Math.min(20, levels.levels.length + 3) - levels.levels.length) }, () => null)].slice(0, 20);
  const manual = badges.filter((b) => b.criteria === "manual");
  const stepLevels = levels.custom ? levels.levels.filter((l) => l.unlockMode !== "points") : [];
  const names: Record<string, string> = Object.fromEntries(
    [...stepPickers.modules, ...stepPickers.courses, ...stepPickers.lessons, ...stepPickers.channels.map((c) => ({ ...c, name: c.name.split(" · #").pop() ?? c.name })), ...stepPickers.challenges, ...stepPickers.actions].map((o) => [o.id, o.name]),
  );
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title="Levels"
          description={`${levels.custom ? "Your own levels." : "The default nine levels."} Up to 20. Level 1 starts at 0 points; each next points level needs more. A level can unlock by points, by steps (finish a module, check in 7 days in a row…) or both, and can be for a paid tier only. Members who were already higher before points started fresh keep their old level for unlocking courses.`}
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
            <div className="grid gap-3" data-testid="levels">
              {rows.map((l, i) => {
                const n = i + 1;
                return (
                  <div key={i} data-level-row={n} className="rounded-lg border border-line p-3">
                    <div className="grid grid-cols-[3rem_1fr_7rem] items-center gap-2 sm:grid-cols-[3rem_1fr_7rem_9rem_10rem]">
                      <span className="flex items-center gap-1 text-sm text-muted">
                        {l ? <LevelBadge level={n} look={{ name: l.name, badge: l.badge, badge_image_url: l.badgeImageUrl }} total={levels.levels.length} size={40} decorative /> : `#${n}`}
                      </span>
                      <Input name={`name_${n}`} defaultValue={l?.name ?? ""} placeholder={i === 0 ? "Newcomer" : "Leave empty to skip"} maxLength={40} aria-label={`Level ${n} name`} />
                      <Input type="number" name={`min_${n}`} defaultValue={l ? l.minPoints : ""} min={0} readOnly={i === 0} placeholder="Points" aria-label={`Level ${n} points`} />
                      {i === 0 ? (
                        <span className="hidden text-xs text-muted sm:block">Everyone starts here</span>
                      ) : (
                        <Select name={`mode_${n}`} defaultValue={l?.unlockMode ?? "points"} aria-label={`Level ${n} unlocks by`}>
                          {LEVEL_UNLOCK_MODES.map((m) => (
                            <option key={m} value={m}>
                              {LEVEL_UNLOCK_MODE_LABELS[m]}
                            </option>
                          ))}
                        </Select>
                      )}
                      {i === 0 ? null : (
                        <Select name={`tier_${n}`} defaultValue={l?.requiredTierId ?? ""} aria-label={`Level ${n} only for tier`}>
                          <option value="">Anyone</option>
                          {stepPickers.tiers.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </Select>
                      )}
                    </div>
                    {l ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-sm font-medium text-ink">Badge, icon, description and reward</summary>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <Field label="Icon" name={`icon_${n}`} id={`level-icon-${n}`} maxLength={60} defaultValue={l.icon ?? ""} placeholder="An emoji, or a Lucide name like rocket" />
                          <Field label="Reward" name={`reward_${n}`} id={`level-reward-${n}`} maxLength={120} defaultValue={l.reward ?? ""} placeholder="A free 1:1 call" />
                          <div className="sm:col-span-2">
                            <Field label="Description" name={`description_${n}`} id={`level-description-${n}`} maxLength={200} defaultValue={l.description ?? ""} placeholder="What this level is about, in a line" />
                          </div>
                          <LevelBadgeField level={n} total={levels.levels.length} look={{ level: n, name: l.name, icon: l.icon, badge: l.badge, badge_image_url: l.badgeImageUrl }} />
                        </div>
                      </details>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <SubmitButton>Save levels</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>

      <Card data-testid="level-steps">
        <CardHeader
          title="Level steps"
          description={`For levels that unlock by “Steps” or “Points and steps”: the member reaches the level once every step is done (and, for a tier level, while they hold that tier or a higher one). Levels reached this way only ever raise a member's level.${effortOnly ? " Effort-only mode is on: steps can only count effort." : ""}`}
        />
        {steps.length ? (
          <ul className="divide-y divide-line">
            {steps.map((st) => (
              <li key={st.id} className="flex flex-wrap items-center gap-2 px-5 py-3">
                <Badge>Level {st.level}</Badge>
                <span className="min-w-0 flex-1 text-sm text-ink">{describeLevelStep(st, names)}</span>
                {st.effortOnlySafe ? null : <Badge tone="warning">Counts a result</Badge>}
                <ActionForm action={deleteLevelStepAction.bind(null, sub, st.id)}>
                  <SubmitButton variant="ghost" size="sm">
                    Remove
                  </SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        ) : null}
        <CardBody>
          {stepLevels.length ? (
            <LevelStepForm
              action={levelStepAction.bind(null, sub)}
              levels={stepLevels.map((l) => ({ level: l.level, name: l.name }))}
              kinds={LEVEL_STEP_KINDS.map((k) => ({ key: k, label: LEVEL_STEP_LABELS[k] }))}
              options={stepPickers}
              effortOnly={effortOnly}
            />
          ) : (
            <p className="text-sm text-muted">Set a level above to unlock by “Steps” or “Points and steps” and save, then add its steps here.</p>
          )}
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
                    <BadgePicture badge={{ icon: b.icon, color: b.color, image_url: b.imageUrl }} size={36} />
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
      <BadgeImageField id={badge?.id ?? "new"} badge={badge ? { icon: badge.icon, color: badge.color, image_url: badge.imageUrl } : null} />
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
              <li data-click-row="" key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Flag className="size-4 text-brand" aria-hidden="true" />
                <RowLink href={`${base}?tab=challenges&c=${c.id}`} className="min-w-0 flex-1 font-medium text-ink hover:text-brand hover:underline">
                  {c.title}
                </RowLink>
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

function EventsTab({
  sub,
  base,
  pickers,
  settings,
}: {
  sub: string;
  base: string;
  pickers: Awaited<ReturnType<typeof engagementPickers>>;
  settings: Awaited<ReturnType<typeof getEngagementSettings>>;
}) {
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
          <CardHeader
            title="Events"
            description="Add a cover, RSVPs, a YouTube live room or a replay to an event. Create events in a community's Events tab. Attendance counts by itself in a YouTube live room (2 minutes watched) and when a member clicks Join on a Zoom or Meet link from 15 minutes before it starts; after a call, use “Attendance” to add the rest."
          />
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
                    <Link href={`${base}?tab=events&attend=${e.id}`} className="ml-auto text-sm text-brand hover:underline" data-attendance-link={e.id}>
                      Attendance
                    </Link>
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

const SOURCE_LABELS: Record<string, string> = { youtube_live: "Live room", join_click: "Clicked Join", manual: "Marked by the team" };

function AttendancePanel({
  sub,
  base,
  event,
  dates,
  at,
  list,
  members,
}: {
  sub: string;
  base: string;
  event: Awaited<ReturnType<typeof engagementPickers>>["events"][number];
  dates: Date[];
  at: Date | null;
  list: Awaited<ReturnType<typeof eventAttendanceFor>>;
  members: Member[];
}) {
  const here = new Set(list.map((a) => a.contactId));
  const iso = at?.toISOString() ?? "";
  return (
    <div className="grid gap-6" data-attendance={event.id}>
      <Link href={`${base}?tab=events`} className="text-sm text-brand hover:underline">
        ← All events
      </Link>
      <Card>
        <CardHeader
          title={`Attendance: ${event.title}`}
          description="Each member counted once per date earns “Join a live event” points (and counts for level steps and badges). Taking someone off the list takes those points back; attendance the live room or a Join click recorded stays."
        />
        {dates.length ? (
          <CardBody className="flex flex-wrap gap-2">
            {dates.map((d) => (
              <Link
                key={d.toISOString()}
                href={`${base}?tab=events&attend=${event.id}&at=${encodeURIComponent(d.toISOString())}`}
                className={`rounded-full border px-3 py-1 text-sm ${d.toISOString() === iso ? "border-brand bg-brand/10 text-brand" : "border-line text-muted hover:text-ink"}`}
              >
                {dt.format(d)}
              </Link>
            ))}
          </CardBody>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">This event hasn&apos;t started yet. Mark attendance once a date has begun.</p>
          </CardBody>
        )}
      </Card>
      {at ? (
        <>
          <Card>
            <CardHeader title={`Counted for ${dt.format(at)}`} description={`${list.length} ${list.length === 1 ? "member" : "members"}`} />
            {list.length ? (
              <ul className="divide-y divide-line" data-testid="attendance-list">
                {list.map((a) => (
                  <li key={a.contactId} className="flex flex-wrap items-center gap-2 px-5 py-2.5">
                    <span className="min-w-0 flex-1 text-sm text-ink">{[a.firstName, a.lastName].filter(Boolean).join(" ") || a.email || "Member"}</span>
                    <Badge>{SOURCE_LABELS[a.source] ?? a.source}</Badge>
                    {a.markedBy ? <span className="text-xs text-muted">by {a.markedBy}</span> : null}
                    {a.note ? <span className="text-xs text-muted">“{a.note}”</span> : null}
                    {a.source === "manual" ? (
                      <ActionForm action={unmarkAttendanceAction.bind(null, sub, event.id, iso, a.contactId)}>
                        <SubmitButton variant="ghost" size="sm">
                          Remove
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <CardBody>
                <p className="text-sm text-muted">No one counted yet.</p>
              </CardBody>
            )}
          </Card>
          <Card>
            <CardHeader title="Mark who was there" description="Tick everyone who attended this date, then save. Members of the event's group only." />
            <CardBody>
              <ActionForm action={attendanceAction.bind(null, sub, event.id, iso)} className="space-y-3">
                {members.filter((m) => !here.has(m.id)).length ? (
                  <div className="grid max-h-80 gap-1 overflow-y-auto rounded-lg border border-line p-2 sm:grid-cols-2">
                    {members
                      .filter((m) => !here.has(m.id))
                      .map((m) => (
                        <Checkbox key={m.id} name="contactId" value={m.id} label={m.name} className="min-h-9" />
                      ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted">Everyone is already counted.</p>
                )}
                <Field label="Note (optional)" name="note" maxLength={200} placeholder="On the Zoom call" id="attend-note" />
                <SubmitButton>Save attendance</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        </>
      ) : null}
    </div>
  );
}

// ── Feed widgets ────────────────────────────────────────────────────────────────────────────────────────────────

function WidgetsTab({ sub, widgets }: { sub: string; widgets: Awaited<ReturnType<typeof getEngagementSettings>>["widgets"] }) {
  const hero = widgets.hero ?? {};
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="Right rail" description="The boxes beside the community feed (under it on phones), top to bottom. Untick one to hide it for everyone." />
        <CardBody>
          <ActionForm action={railAction.bind(null, sub)} className="space-y-3">
            <RailOrder initial={railItems(widgets.rail)} />
            <SubmitButton>Save right rail</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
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
    </div>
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
