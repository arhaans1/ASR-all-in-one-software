import {
  effortOnlyMode,
  journeyOverview,
  journeyPhases,
  journeyPickers,
  JOURNEY_RULE_LABELS,
  listJourneySteps,
  memberJourneyProgress,
  type JourneyStep,
} from "@asr/core";
import { Route } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Field, LinkTabs, table } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../access";
import { deleteJourneyStepAction, journeyStepAction, markJourneyAction, moveJourneyStepAction, syncJourneyAction, unmarkJourneyAction } from "./actions";
import { StepForm, type StepPickers } from "./step-form";

export const metadata = { title: "Journey · Courses & Community" };

const TABS = [
  { key: "steps", label: "Steps" },
  { key: "members", label: "Members' progress" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const dt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Member journey (docs/COMMUNITY.md "Member journey"): the steps members go through, in phases, each done automatically
 * or ticked; and how far each member is. People with Community; changes need "Moderate the community" (RLS).
 */
export default async function JourneyPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ tab?: string; member?: string; edit?: string }>;
}) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(sub);
  if (!ctx.community) notFound();
  const tab: Tab = (TABS.find((t) => t.key === sp.tab)?.key ?? "steps") as Tab;
  const portalId = ctx.portal.id;
  const base = `/s/${sub}/learning/journey`;
  const body = await asPortalUser(portalId, async (tx) => {
    const [steps, effortOnly] = await Promise.all([listJourneySteps(tx, sub, portalId), effortOnlyMode(tx, sub, portalId)]);
    if (tab === "members") {
      const member = sp.member && uuid.test(sp.member) ? sp.member : null;
      const [overview, progress] = await Promise.all([journeyOverview(tx, sub, portalId), member ? memberJourneyProgress(tx, sub, member, portalId) : Promise.resolve(null)]);
      return <MembersTab sub={sub} base={base} steps={steps} overview={overview} member={member} progress={progress} />;
    }
    const pickers = await journeyPickers(tx, sub, portalId);
    return <StepsTab sub={sub} base={base} steps={steps} pickers={pickers} effortOnly={effortOnly} editId={sp.edit} />;
  });
  return (
    <div className="max-w-5xl" data-journey-admin={tab}>
      <LinkTabs label="Journey" tabs={TABS.map((t) => ({ key: t.key, href: `${base}?tab=${t.key}`, label: t.label, on: t.key === tab }))} />
      {body}
    </div>
  );
}

function ruleText(s: JourneyStep, pickers: StepPickers) {
  if (s.completionType === "manual" || !s.ruleKind) return "Ticked by the member or the team";
  const c = s.ruleConfig as Record<string, string | number | undefined>;
  const find = (list: { id: string; name: string }[], id: unknown) => list.find((o) => o.id === id)?.name ?? "a removed item";
  switch (s.ruleKind) {
    case "lesson_completed":
      return `Finishes ${find(pickers.lessons, c.lesson_id)}`;
    case "module_completed":
      return `Finishes ${find(pickers.modules, c.module_id)}`;
    case "course_completed":
      return `Finishes ${find(pickers.courses, c.course_id)}`;
    case "channel_post_count":
      return `${c.count ?? 1} posts in ${find(pickers.channels, c.channel_id)}`;
    case "checkin_streak":
    case "activity_streak":
      return `${JOURNEY_RULE_LABELS[s.ruleKind]}: ${c.days ?? 1}`;
    case "events_attended":
      return `Attends ${c.count ?? 1} live events`;
    case "challenge_completed":
      return `Completes ${c.count ?? 1} ${c.challenge_id ? find(pickers.challenges, c.challenge_id) : "challenges"}`;
    case "custom_action":
      return `Does "${c.action_key}" ${c.count ?? 1}×`;
    case "app_event":
      return `Mini app event "${c.event_key}" ${c.count ?? 1}×`;
    default:
      return JOURNEY_RULE_LABELS[s.ruleKind];
  }
}

function StepsTab({
  sub,
  base,
  steps,
  pickers,
  effortOnly,
  editId,
}: {
  sub: string;
  base: string;
  steps: JourneyStep[];
  pickers: StepPickers;
  effortOnly: boolean;
  editId?: string;
}) {
  const phases = journeyPhases(steps);
  const order = steps.map((s) => s.id);
  const swap = (i: number, j: number) => {
    const next = [...order];
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  };
  const phaseNames = phases.map((p) => p.phase);
  return (
    <div className="grid gap-6">
      {effortOnly ? (
        <p className="rounded-lg border border-line bg-subtle px-4 py-3 text-sm text-ink" data-testid="journey-effort-only">
          Effort-only mode is on for this portal: steps can track effort (showing up, posting, finishing lessons), not health numbers or money results.
        </p>
      ) : null}
      <Card>
        <CardHeader title="Journey steps" description="What members go through, phase by phase. Members see their journey in the portal and tick the steps that are theirs to tick." />
        <CardBody>
          {steps.length === 0 ? (
            <EmptyState icon={Route} title="No steps yet">Add the first step below: for example “Introduce yourself” in a phase called “Week 1: Get started”.</EmptyState>
          ) : (
            <div className="grid gap-5" data-testid="journey-steps">
              {phases.map((p) => (
                <section key={p.phase}>
                  <h3 className="mb-2 text-sm font-semibold text-ink">{p.phase}</h3>
                  <ol className="grid gap-2">
                    {p.steps.map((s) => {
                      const i = order.indexOf(s.id);
                      return (
                        <li key={s.id} className="rounded-lg border border-line p-3" data-journey-step={s.title}>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-medium text-ink">
                                {s.title}{" "}
                                {!s.enabled ? <Badge tone="neutral">Hidden</Badge> : null} {!s.isEffortOnly ? <Badge tone="warning">Result</Badge> : null}{" "}
                                {s.requiredTierId ? <Badge tone="brand">{pickers.tiers.find((t) => t.id === s.requiredTierId)?.name ?? "Tier"} only</Badge> : null}
                              </p>
                              <p className="text-sm text-muted">
                                {ruleText(s, pickers)} · {s.completed.toLocaleString("en-IN")} done
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              {i > 0 ? (
                                <ActionForm action={moveJourneyStepAction.bind(null, sub, swap(i, i - 1))}>
                                  <SubmitButton variant="ghost" size="sm" aria-label={`Move ${s.title} up`}>
                                    ↑
                                  </SubmitButton>
                                </ActionForm>
                              ) : null}
                              {i < order.length - 1 ? (
                                <ActionForm action={moveJourneyStepAction.bind(null, sub, swap(i, i + 1))}>
                                  <SubmitButton variant="ghost" size="sm" aria-label={`Move ${s.title} down`}>
                                    ↓
                                  </SubmitButton>
                                </ActionForm>
                              ) : null}
                              <Link href={editId === s.id ? `${base}?tab=steps` : `${base}?tab=steps&edit=${s.id}`} className="px-2 text-sm font-medium text-brand hover:underline">
                                {editId === s.id ? "Close" : "Edit"}
                              </Link>
                              <ActionForm action={deleteJourneyStepAction.bind(null, sub, s.id)}>
                                <SubmitButton variant="ghost" size="sm" confirm={`Delete “${s.title}”? Members' ticks on it go too.`}>
                                  Delete
                                </SubmitButton>
                              </ActionForm>
                            </div>
                          </div>
                          {editId === s.id ? (
                            <div className="mt-3 border-t border-line pt-3">
                              <StepForm action={journeyStepAction.bind(null, sub)} step={s} pickers={pickers} effortOnly={effortOnly} phases={phaseNames} />
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Add a step" />
        <CardBody>
          <StepForm action={journeyStepAction.bind(null, sub)} pickers={pickers} effortOnly={effortOnly} phases={phaseNames} />
        </CardBody>
      </Card>
    </div>
  );
}

function MembersTab({
  sub,
  base,
  steps,
  overview,
  member,
  progress,
}: {
  sub: string;
  base: string;
  steps: JourneyStep[];
  overview: Awaited<ReturnType<typeof journeyOverview>>;
  member: string | null;
  progress: Awaited<ReturnType<typeof memberJourneyProgress>> | null;
}) {
  const live = steps.filter((s) => s.enabled);
  const person = member ? overview.find((o) => o.contactId === member) : null;
  const done = new Map((progress ?? []).map((p) => [p.stepId, p]));
  return (
    <div className="grid gap-6">
      {member && progress ? (
        <Card>
          <CardHeader title={person?.name ?? "Member"} description={`${done.size} of ${live.length} steps done.`} />
          <CardBody>
            <ol className="grid gap-2" data-testid="member-journey">
              {live.map((s) => {
                const d = done.get(s.id);
                return (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3" data-member-step={s.title}>
                    <div className="min-w-0">
                      <p className="font-medium text-ink">
                        {d ? "✓ " : ""}
                        {s.title} <span className="text-xs font-normal text-muted">· {s.phaseName}</span>
                      </p>
                      {d ? (
                        <p className="text-xs text-muted">
                          {dt.format(d.completedAt)} · {d.source === "auto" ? "automatically" : d.by ? `ticked by ${d.by}` : "ticked by the member"}
                          {d.note ? ` · “${d.note}”` : ""}
                        </p>
                      ) : null}
                    </div>
                    {d ? (
                      <ActionForm action={unmarkJourneyAction.bind(null, sub, member, s.id)}>
                        <SubmitButton variant="ghost" size="sm">
                          Untick
                        </SubmitButton>
                      </ActionForm>
                    ) : (
                      <ActionForm action={markJourneyAction.bind(null, sub, member)} className="flex items-end gap-2">
                        <input type="hidden" name="stepId" value={s.id} />
                        <Field label="Note (optional)" name="note" maxLength={500} id={`note-${s.id}`} />
                        <SubmitButton variant="secondary" size="sm">
                          Tick
                        </SubmitButton>
                      </ActionForm>
                    )}
                  </li>
                );
              })}
            </ol>
          </CardBody>
        </Card>
      ) : null}
      <Card>
        <CardHeader
          title="Members' progress"
          description="Steps recorded for each member. Automatic steps are recorded when a member opens their journey, or when you check below."
          actions={
            <ActionForm action={syncJourneyAction.bind(null, sub)}>
              <SubmitButton variant="secondary" size="sm">
                Check automatic steps
              </SubmitButton>
            </ActionForm>
          }
        />
        <CardBody>
          {overview.length === 0 ? (
            <EmptyState icon={Route} title="No members yet">Members of this portal's communities show here.</EmptyState>
          ) : (
            <div className={table.wrap}>
              <table className={table.table} data-testid="journey-overview">
                <thead>
                  <tr>
                    <th className={table.th}>Member</th>
                    <th className={table.th}>Steps done</th>
                    <th className={table.th}>Last step</th>
                    <th className={table.th} />
                  </tr>
                </thead>
                <tbody>
                  {overview.map((o) => (
                    <tr key={o.contactId}>
                      <td className={table.td}>{o.name}</td>
                      <td className={table.td}>
                        {o.completed} / {live.length}
                      </td>
                      <td className={table.td}>{o.lastAt ? dt.format(o.lastAt) : "—"}</td>
                      <td className={table.td}>
                        <Link href={`${base}?tab=members&member=${o.contactId}`} className="text-sm font-medium text-brand hover:underline">
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
