import {
  buildJourney,
  buildUpdates,
  clientProject,
  countUnread,
  getClientIntake,
  guideFor,
  markUpdatesRead,
  onboardingSettings,
  stepLink,
  summarizeProject,
  updatesReadAt,
  type ProjectTask,
} from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { ArrowRight, Bell, CheckCircle2, ClipboardList, ExternalLink, FileText, FolderOpen, Image as ImageIcon, PlayCircle, Rocket, Sparkles } from "lucide-react";
import Link from "next/link";
import { AutoRefresh } from "@/components/projects/auto-refresh";
import { ClientSteps, type ClientStep } from "@/components/projects/client-steps";
import { RoadToLaunch } from "@/components/projects/road";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { setStepAction } from "./actions";

export const metadata = { title: "Your project" };

/** The client's onboarding form: how far along it is, and a link to carry on. */
function IntakeCard({ href, completion, status }: { href: string; completion: number; status: string }) {
  const submitted = status === "submitted";
  return (
    <Card>
      <CardBody className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand"><ClipboardList className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">Onboarding form</p>
            <p className="text-sm text-muted">{submitted ? "Sent to our team. You can still change your answers." : status === "not_started" ? "About you, your business and your offer. It saves as you type." : `${completion}% answered. Pick up where you left off.`}</p>
          </div>
          {submitted ? <Badge tone="success">Sent</Badge> : null}
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={completion} aria-valuemin={0} aria-valuemax={100} aria-label="Onboarding form answered">
          <div className="h-full rounded-full bg-brand" style={{ width: `${completion}%` }} />
        </div>
        <Link href={href} className={buttonClass(submitted ? "secondary" : "primary", "sm", "w-full justify-center")}>
          {submitted ? "Review your answers" : status === "not_started" ? "Start the form" : "Continue"} <ArrowRight className="size-4" />
        </Link>
      </CardBody>
    </Card>
  );
}

const PHASE_BADGE = { done: ["Done", "success"], active: ["In progress", "brand"], awaiting: ["Waiting for your approval", "warning"], upcoming: ["Coming up", "neutral"] } as const;

/** The client's view of their project: what we need from them, how far along it is, and updates. */
export default async function ClientOnboarding({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ project?: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "onboarding");
  const wanted = (await searchParams).project;
  const [project, intake] = await asUser((tx) => Promise.all([clientProject(tx, subAccountId, wanted), getClientIntake(tx, subAccountId)]));
  const intakeHref = `/s/${subAccountId}/onboarding/intake`;
  if (!project) {
    return (
      <>
        <PageHeader title="Your project" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
          <EmptyState icon={Sparkles} title="Your project will appear here">Once our team sets it up, you'll see your onboarding steps, progress and updates on this page. You can start the onboarding form now.</EmptyState>
          <div className="self-start">
            <IntakeCard href={intakeHref} completion={intake.completion} status={intake.status} />
          </div>
        </div>
      </>
    );
  }

  // The team can open this page to see what the client sees; only the client's visits mark updates read.
  const isClient = ctx.level === "user" && !ctx.modules.includes("projects");
  const settings = onboardingSettings(ctx.agency.branding);
  const summary = summarizeProject(project.phases);
  const journey = buildJourney(summary);
  const updates = buildUpdates(project.phases, { createdAt: project.createdAt });
  const readAt = await asUser((tx) => updatesReadAt(tx, project.id, ctx.userId));
  const unread = countUnread(updates, readAt);
  if (isClient && unread > 0) await asUser((tx) => markUpdatesRead(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, project.id));

  const links = { ...project, welcomeVideoUrl: settings.welcomeVideoUrl };
  // Steps that used to point at the Drive worksheet open the in-app form at their section.
  const formSection: Record<string, string> = { domain_access: "#domain", payment_gateway: "#payment", meta_access: "#meta", upload_logo: "#uploads", upload_images: "#uploads", upload_testimonials: "#uploads" };
  const toStep = (t: ProjectTask): ClientStep => {
    const guide = guideFor(t.taskKey, { agencyName: ctx.agency.name, metaBusinessId: settings.metaBusinessId });
    return {
      id: t.id,
      name: t.name,
      done: t.done,
      isApproval: t.isApproval,
      isOnboarding: t.isOnboarding,
      guide,
      actions: (guide.actions ?? []).flatMap((a) => {
        const url = a.url ?? (a.source ? stepLink(a.source, { ...links, intakeUrl: `${intakeHref}${formSection[t.taskKey ?? ""] ?? ""}` }) : null);
        return url ? [{ label: a.label, url, primary: a.primary }] : [];
      }),
      embedUrl: guide.embed ? stepLink(guide.embed, links) : null,
    };
  };
  const allClient = project.phases.flatMap((p) => p.tasks).filter((t) => t.owner === "client");
  const steps = summary.clientPending.map(toStep);
  const doneSteps = allClient.filter((t) => t.done).map(toStep);
  const firstName = ctx.subAccount.name;
  const onboarding = summary.hasOnboarding && !summary.onboardingComplete;
  const fileLinks = [
    { label: "Your Drive folder", url: project.driveFolderUrl, icon: FolderOpen },
    { label: "Assets folder", url: project.assetsFolderUrl, icon: ImageIcon },
    { label: "Old On-Boarding Worksheet", url: project.worksheetUrl, icon: FileText },
    { label: "Start Here video", url: project.startVideoUrl, icon: PlayCircle },
  ].filter((l) => l.url);

  return (
    <>
      <AutoRefresh />
      {!isClient ? (
        <div className="mb-4 rounded-lg border border-brand/20 bg-brand-soft px-4 py-2 text-sm text-brand">You're seeing what the client sees. Opening it doesn't mark their updates as read.</div>
      ) : null}
      <PageHeader eyebrow={firstName} title={project.name} description={project.operatorName ? `Your project manager: ${project.operatorName}` : undefined} actions={<a href="#updates" className="relative inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink hover:border-line-strong"><Bell className="size-4" /> Updates{unread ? <span className="rounded-full bg-brand px-1.5 text-xs font-semibold text-white">{unread}</span> : null}</a>} />

      <Card className="mb-6 overflow-hidden">
        <div className="flex flex-wrap items-center gap-5 bg-gradient-to-br from-brand/10 to-transparent p-5">
          <div className="relative size-20 shrink-0">
            <svg viewBox="0 0 36 36" className="size-20 -rotate-90" aria-hidden>
              <circle cx="18" cy="18" r="15.5" fill="none" className="stroke-line" strokeWidth="3" />
              <circle cx="18" cy="18" r="15.5" fill="none" className="stroke-brand" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${((onboarding ? summary.onboardingDone / summary.onboardingTasks.length : summary.percent / 100) * 97.4).toFixed(1)} 97.4`} />
            </svg>
            <span className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg font-bold text-ink tabular-nums">{onboarding ? `${summary.onboardingDone}/${summary.onboardingTasks.length}` : `${summary.percent}%`}</span>
              <span className="text-[10px] font-medium text-muted uppercase">{onboarding ? "steps" : "done"}</span>
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold text-ink">
              {onboarding ? "Let's get your project started" : summary.stage.key === "complete" ? "Your project is complete 🎉" : summary.stage.key === "pending_approval" ? "We need your approval" : "We're building your project"}
            </p>
            <p className="mt-1 text-sm text-muted">
              {onboarding
                ? "Finish these steps and our team starts work right away. Most take a few minutes."
                : journey?.current
                  ? `Now: ${journey.current.title}${journey.launch?.date && journey.launch.status !== "done" ? ` · Launch around ${formatProjectDate(journey.launch.date)}` : ""}`
                  : summary.percent < 100
                    ? "Our team is working on it. You'll see updates here as each part is finished." // one-phase projects have no road to launch
                    : "Thank you for working with us."}
            </p>
          </div>
          {steps.length ? <Badge tone="warning">{steps.length} waiting on you</Badge> : <Badge tone="success">Nothing waiting on you</Badge>}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <div className="space-y-6">
          <section id="steps" className="scroll-mt-20">
            <h2 className="mb-3 text-base font-semibold text-ink">{onboarding ? "Your onboarding steps" : "Waiting on you"}</h2>
            <ClientSteps steps={steps} done={doneSteps} onSet={setStepAction.bind(null, subAccountId)} />
          </section>

          {journey ? (
            <section id="progress" className="scroll-mt-20">
              <Card>
                <CardHeader title="Road to launch" description={journey.current ? `You're here: ${journey.current.title}` : "Everything is done 🎉"} />
                <CardBody>
                  <RoadToLaunch journey={journey} audience="client" />
                </CardBody>
                <ul className="divide-y divide-line border-t border-line">
                  {summary.phases.map((p) => {
                    const [label, tone] = PHASE_BADGE[p.status];
                    return (
                      <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm">
                        <span className={cn("min-w-0 flex-1 font-medium", p.status === "upcoming" ? "text-muted" : "text-ink")}>{p.name}</span>
                        <span className="text-xs text-muted">{p.done}/{p.total}</span>
                        {p.status === "done" && p.completedAt ? <span className="text-xs text-muted">Finished {formatProjectDate(p.completedAt)}</span> : p.dueDate && p.dueKind === "due" && p.status !== "awaiting" ? <span className="text-xs text-muted">Due {formatProjectDate(p.dueDate)}</span> : null}
                        <Badge tone={tone}>{label}</Badge>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </section>
          ) : null}
        </div>

        <div className="space-y-6">
          <IntakeCard href={intakeHref} completion={intake.completion} status={intake.status} />
          <section id="updates" className="scroll-mt-20">
            <Card>
              <CardHeader title="Updates" description={unread ? `${unread} new` : "You're all caught up"} />
              <ul className="max-h-[520px] divide-y divide-line overflow-y-auto">
                {updates.map((u) => {
                  const isNew = !readAt || u.at > new Date(readAt).toISOString();
                  return (
                    <li key={u.id} className={cn("px-5 py-3 text-sm", isNew && "bg-brand-soft/60")}>
                      <div className="flex items-start gap-2">
                        {u.kind === "live" ? <Rocket className="mt-0.5 size-4 shrink-0 text-brand" /> : u.kind === "nudge" ? <Bell className="mt-0.5 size-4 shrink-0 text-warning" /> : <CheckCircle2 className={cn("mt-0.5 size-4 shrink-0", u.kind === "review" ? "text-warning" : "text-success")} />}
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-ink">{u.title}{isNew ? <span className="ml-2 text-[10px] font-semibold tracking-wide text-brand uppercase">New</span> : null}</p>
                          {u.body ? <p className="text-muted">{u.body}</p> : null}
                          {u.items ? <ul className="mt-1 list-disc pl-4 text-muted">{u.items.map((i) => <li key={i}>{i}</li>)}</ul> : null}
                          <p className="mt-1 flex items-center gap-3 text-xs text-subtle">
                            {formatProjectDate(u.at)}
                            {u.action && u.action.target !== "results" ? <a href={`#${u.action.target}`} className="font-medium text-brand hover:underline">{u.action.label}</a> : null}
                          </p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </section>

          {fileLinks.length ? (
            <Card>
              <CardHeader title="Your links" />
              <CardBody className="space-y-2 text-sm">
                {fileLinks.map((l) => (
                  <a key={l.label} href={l.url!} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-ink hover:text-brand">
                    <l.icon className="size-4 text-muted" /> {l.label} <ExternalLink className="ml-auto size-3.5 text-muted" />
                  </a>
                ))}
              </CardBody>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
