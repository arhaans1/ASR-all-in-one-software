import {
  CHANNEL_LOCK_LABELS,
  CHANNEL_LOCK_MODES,
  liveTiers,
  engagementPickers,
  listBadges,
  listChannelLocks,
  listLessonLocks,
  listPointRewards,
  listRewardGrants,
  REWARD_TYPE_LABELS,
} from "@asr/core";
import { Gift, Lock } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, LinkTabs, SelectField, table } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../access";
import { channelLockAction, deleteRewardAction, grantRewardAction, lessonLockAction, retroactiveAction, revokeRewardAction, rewardAction } from "./actions";
import { RewardForm } from "./reward-form";

export const metadata = { title: "Rewards & locks · Courses & Community" };

const TABS = [
  { key: "rewards", label: "Points rewards" },
  { key: "earned", label: "Earned" },
  { key: "locks", label: "Channel & lesson locks" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const dt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const SOURCE: Record<string, string> = { auto: "Reached the points", retroactive: "Already past the mark", manual: "Given by the team" };

/**
 * Rewards & locks (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward locks"): what members get at
 * a points mark, who earned what, and which channels and lessons stay closed until earned. People with Community;
 * changes need "Moderate the community" (or an account admin), which RLS checks.
 */
export default async function RewardsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(sub);
  if (!ctx.community) notFound();
  const tab: Tab = (TABS.find((t) => t.key === sp.tab)?.key ?? "rewards") as Tab;
  const portalId = ctx.portal.id;
  const base = `/s/${sub}/learning/rewards`;
  const body = await asPortalUser(portalId, async (tx) => {
    if (tab === "earned") {
      const [grants, rewards, pickers] = await Promise.all([listRewardGrants(tx, sub, { portalId, limit: 300 }), listPointRewards(tx, sub, portalId), engagementPickers(tx, sub, portalId)]);
      return <EarnedTab sub={sub} grants={grants} rewards={rewards} members={pickers.members} />;
    }
    if (tab === "locks") {
      const [channels, lessons, tiers] = await Promise.all([listChannelLocks(tx, sub, portalId), listLessonLocks(tx, sub, portalId, { all: true }), liveTiers(tx, sub, portalId)]);
      return <LocksTab sub={sub} channels={channels} lessons={lessons} tiers={tiers.map((t) => ({ id: t.id, name: t.name }))} canLessons={ctx.courses} />;
    }
    const [rewards, badges, channels, lessons] = await Promise.all([listPointRewards(tx, sub, portalId), listBadges(tx, sub, portalId), listChannelLocks(tx, sub, portalId), listLessonLocks(tx, sub, portalId, { all: true })]);
    const options = {
      badges: badges.map((b) => ({ id: b.id, name: b.name })),
      channels: channels.map((c) => ({ id: c.id, name: `#${c.name} · ${c.community}` })),
      lessons: lessons.map((l) => ({ id: l.id, name: `${l.title} · ${l.course}` })),
    };
    return <RewardsTab sub={sub} rewards={rewards} options={options} />;
  });
  return (
    <div className="max-w-5xl" data-rewards-admin={tab}>
      <LinkTabs label="Rewards & locks" tabs={TABS.map((t) => ({ key: t.key, href: `${base}?tab=${t.key}`, label: t.label, on: t.key === tab }))} />
      {body}
    </div>
  );
}

type Rewards = Awaited<ReturnType<typeof listPointRewards>>;
type Options = { badges: { id: string; name: string }[]; channels: { id: string; name: string }[]; lessons: { id: string; name: string }[] };

function RewardsTab({ sub, rewards, options }: { sub: string; rewards: Rewards; options: Options }) {
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title="Points rewards"
          description="Members get a reward automatically when their points reach its mark. New rewards count points from now on; members already past the mark can get it once with “Give to earlier members”."
        />
        {rewards.length ? (
          <ul className="divide-y divide-line" data-testid="point-rewards">
            {rewards.map((r) => (
              <li key={r.id} className="px-5 py-4" data-reward={r.name}>
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    <Gift className="size-4 text-brand" aria-hidden="true" />
                    <span className="font-medium text-ink">{r.name}</span>
                    <Badge tone="brand">{r.minPoints.toLocaleString("en-IN")} points</Badge>
                    <Badge>
                      {REWARD_TYPE_LABELS[r.rewardType]}
                      {r.target ? `: ${r.target}` : ""}
                    </Badge>
                    <span className="text-xs text-muted">
                      {r.earned} earned{r.pastMark ? ` · ${r.pastMark} past the mark without it` : ""}
                    </span>
                    {r.enabled ? null : <Badge tone="warning">Off</Badge>}
                  </summary>
                  <div className="mt-3 grid gap-4">
                    <RewardForm action={rewardAction.bind(null, sub)} reward={r} {...options} />
                    <div className="flex flex-wrap items-center gap-2">
                      {r.retroactiveGrantedAt ? (
                        <span className="text-xs text-muted">Given to earlier members on {dt.format(r.retroactiveGrantedAt)}.</span>
                      ) : r.enabled ? (
                        <ActionForm action={retroactiveAction.bind(null, sub, r.id)}>
                          <SubmitButton variant="secondary" size="sm" confirm={`Give "${r.name}" now to the ${r.pastMark} member(s) already past ${r.minPoints} points? You can do this once.`}>
                            Give to earlier members ({r.pastMark})
                          </SubmitButton>
                        </ActionForm>
                      ) : null}
                      <ActionForm action={deleteRewardAction.bind(null, sub, r.id)}>
                        <SubmitButton variant="ghost" size="sm" confirm={`Delete the reward "${r.name}"? Members who earned it lose what it unlocked.`}>
                          Delete reward
                        </SubmitButton>
                      </ActionForm>
                    </div>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">No rewards yet. Add the first one below.</p>
          </CardBody>
        )}
      </Card>
      <Card>
        <CardHeader title="Add a reward" description="A channel or lesson it unlocks is locked for everyone else until they earn it." />
        <CardBody>
          <RewardForm action={rewardAction.bind(null, sub)} {...options} />
        </CardBody>
      </Card>
    </div>
  );
}

type Member = { id: string; name: string };

function EarnedTab({ sub, grants, rewards, members }: { sub: string; grants: Awaited<ReturnType<typeof listRewardGrants>>; rewards: Rewards; members: Member[] }) {
  return (
    <div className="grid gap-6">
      {rewards.length ? (
        <Card>
          <CardHeader title="Give a reward by hand" description="Whatever their points. A badge reward gives its badge too." />
          <CardBody>
            <ActionForm action={grantRewardAction.bind(null, sub)} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <SelectField label="Reward" name="rewardId" required defaultValue="" id="grant-reward">
                <option value="" disabled>
                  Pick a reward
                </option>
                {rewards.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Member" name="contactId" required defaultValue="" id="grant-member">
                <option value="" disabled>
                  {members.length ? "Pick a member" : "No members yet"}
                </option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
              <SubmitButton variant="secondary">Give</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}
      {grants.length ? (
        <div className={table.wrap}>
          <table className={`${table.table} stack-table`} data-testid="reward-grants">
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Member</th>
                <th className={table.th}>Reward</th>
                <th className={table.th}>How</th>
                <th className={table.th}>When</th>
                <th className={table.th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={`${g.rewardId}:${g.contactId}`} className={table.row}>
                  <td className={table.td} data-label="Member">
                    {g.member}
                  </td>
                  <td className={table.td} data-label="Reward">
                    {g.reward}
                  </td>
                  <td className={table.td} data-label="How">
                    {SOURCE[g.grantSource]}
                    {g.grantedBy ? <span className="text-xs text-muted"> · {g.grantedBy}</span> : null}
                  </td>
                  <td className={table.td} data-label="When">
                    {dt.format(g.grantedAt)}
                  </td>
                  <td className={table.td}>
                    <ActionForm action={revokeRewardAction.bind(null, sub, g.rewardId, g.contactId)}>
                      <SubmitButton variant="ghost" size="sm" confirm={`Take "${g.reward}" back from ${g.member}?`}>
                        Take back
                      </SubmitButton>
                    </ActionForm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={Gift} title="No rewards earned yet">
          Members appear here when their points reach a reward, or when you give one.
        </EmptyState>
      )}
    </div>
  );
}

function LocksTab({
  sub,
  channels,
  lessons,
  tiers,
  canLessons,
}: {
  sub: string;
  channels: Awaited<ReturnType<typeof listChannelLocks>>;
  lessons: Awaited<ReturnType<typeof listLessonLocks>>;
  tiers: { id: string; name: string }[];
  canLessons: boolean;
}) {
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title="Who can read each channel"
          description="Locked channels show a lock and what opens it; their posts stay hidden. Moderators and your team always read them."
        />
        {channels.length ? (
          <ul className="divide-y divide-line" data-testid="channel-locks">
            {channels.map((c) => (
              <li key={c.id} className="px-5 py-4" data-channel-lock={c.name}>
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    {c.mode === "none" ? null : <Lock className="size-4 text-warning" aria-hidden="true" />}
                    <span className="font-medium text-ink">#{c.name}</span>
                    <span className="text-xs text-muted">{c.community}</span>
                    <Badge tone={c.mode === "none" ? "neutral" : "warning"}>{CHANNEL_LOCK_LABELS[c.mode]}</Badge>
                    {c.mode === "points_reward" && !c.rewards.length ? <Badge tone="danger">No reward unlocks it yet</Badge> : null}
                  </summary>
                  <ActionForm action={channelLockAction.bind(null, sub, c.id)} className="mt-3 grid gap-3">
                    <fieldset className="grid gap-1.5">
                      <legend className="mb-1 text-sm font-medium text-ink">Who can read it</legend>
                      {CHANNEL_LOCK_MODES.map((m) => (
                        <label key={m} className="inline-flex items-center gap-2 text-sm text-ink">
                          <input type="radio" name="mode" value={m} defaultChecked={c.mode === m} className="accent-[var(--brand)]" /> {CHANNEL_LOCK_LABELS[m]}
                        </label>
                      ))}
                    </fieldset>
                    {c.rewards.length ? (
                      <p className="text-xs text-muted">Unlocked by: {c.rewards.map((r) => `${r.name} (${r.minPoints.toLocaleString("en-IN")} points)`).join(", ")}</p>
                    ) : null}
                    {tiers.length ? (
                      <fieldset className="grid gap-1.5">
                        <legend className="mb-1 text-sm font-medium text-ink">Tiers (when locked to tiers)</legend>
                        <div className="flex flex-wrap gap-3">
                          {tiers.map((t) => (
                            <Checkbox key={t.id} name="tierIds" value={t.id} defaultChecked={c.tierIds.includes(t.id)} label={t.name} />
                          ))}
                        </div>
                      </fieldset>
                    ) : null}
                    <div>
                      <SubmitButton variant="secondary" size="sm">
                        Save
                      </SubmitButton>
                    </div>
                  </ActionForm>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">No channels yet.</p>
          </CardBody>
        )}
      </Card>
      <Card>
        <CardHeader
          title="Lessons locked by rewards"
          description="A locked lesson opens only for members who earned an “Unlock a lesson” reward for it. Add the reward on Points rewards."
        />
        {lessons.length ? (
          <ul className="divide-y divide-line" data-testid="lesson-locks">
            {lessons.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 px-5 py-3" data-lesson-lock={l.title}>
                {l.locked ? <Lock className="size-4 text-warning" aria-hidden="true" /> : null}
                <span className="font-medium text-ink">{l.title}</span>
                <span className="text-xs text-muted">{l.course}</span>
                {l.rewards.length ? (
                  <span className="text-xs text-muted">· {l.rewards.map((r) => `${r.name} (${r.minPoints.toLocaleString("en-IN")})`).join(", ")}</span>
                ) : l.locked ? (
                  <Badge tone="danger">No reward unlocks it yet</Badge>
                ) : null}
                {canLessons ? (
                  <ActionForm action={lessonLockAction.bind(null, sub, l.id, !l.locked)} className="ml-auto">
                    <SubmitButton variant="ghost" size="sm">
                      {l.locked ? "Open for everyone" : "Lock"}
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">No lessons in this community&apos;s courses yet.</p>
          </CardBody>
        )}
      </Card>
    </div>
  );
}
