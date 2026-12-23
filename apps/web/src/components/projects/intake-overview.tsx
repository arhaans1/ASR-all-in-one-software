import type { IntakeOverview } from "@asr/core";
import { INTAKE_UPLOAD_KINDS, INTAKE_UPLOADS, type IntakeCamField, type IntakeSecretKind } from "@asr/core/client-intake-form";
import { CheckCircle2, Circle, ExternalLink, FileText, FileVideo, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";
import { OpenQuestionFile } from "./intake-question-files";
import { CamFromIntake, SecretReveal, SendFormLink, TeamActionButton } from "./intake-team";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };

const SECRET_LABELS: Record<IntakeSecretKind, string> = {
  domain_login: "Domain registrar login",
  domain_password: "Domain registrar password",
  gateway_login: "Payment gateway login",
  gateway_password: "Payment gateway password",
  gateway_key_secret: "Razorpay Key Secret",
};
const STATUS_LABEL = { not_started: "Not started", in_progress: "In progress", submitted: "Submitted" } as const;
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

/** The team's Intake tab on a project: how far the client got, their answers, files and logins, and what's left for the team. */
export function IntakeOverviewView({
  subAccountId,
  intake,
  funnels,
  defaultFunnelId,
  recipients,
  actions,
}: {
  subAccountId: string;
  intake: IntakeOverview;
  funnels: { id: string; name: string }[];
  defaultFunnelId: string | null;
  /** The client's people who can be emailed a sign-in link to the form; null when the viewer can't send one. */
  recipients: { userId: string; name: string | null; email: string }[] | null;
  actions: {
    sendLink: (userId: string) => Promise<Result<null>>;
    reveal: (kind: IntakeSecretKind) => Promise<Result<string>>;
    applyTax: () => Promise<Result<null>>;
    connectGateway: () => Promise<Result<null>>;
    toCam: (funnelId: string) => Promise<Result<{ filled: IntakeCamField[]; kept: IntakeCamField[] }>>;
    /** A 10-minute link to a document on one of the form's file questions. */
    fileLink?: (id: string) => Promise<Result<{ url: string }>>;
  };
}) {
  const answered = intake.sections.reduce((n, s) => n + s.items.length, 0);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
      <div className="space-y-6">
        {intake.status === "not_started" && !answered ? (
          <Card>
            <CardBody className="text-sm text-muted">
              The client hasn&apos;t started the onboarding form yet. They find it on the Dashboard&apos;s Onboarding tab, or you can{" "}
              <Link href={`/s/${subAccountId}/dashboard/onboarding`} className="font-medium text-brand hover:underline">open it for them</Link>.
            </CardBody>
          </Card>
        ) : null}
        <IntakeAnswerSections sections={intake.sections} />
      </div>

      <div className="space-y-6">
        <Card>
          <CardHeader title="Onboarding form" description={intake.submittedAt ? `Submitted ${date(intake.submittedAt)}` : intake.updatedAt ? `Last saved ${date(intake.updatedAt)}` : undefined} />
          <CardBody className="space-y-3 text-sm">
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-bold text-ink tabular-nums">{intake.completion}%</span>
              <Badge tone={intake.status === "submitted" ? "success" : "neutral"}>{STATUS_LABEL[intake.status]}</Badge>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Completion" aria-valuenow={intake.completion} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-brand" style={{ width: `${intake.completion}%` }} />
            </div>
            <ul className="space-y-1">
              {intake.sections.map((s) => (
                <li key={s.key} className="flex items-center gap-2 text-ink">
                  {s.complete ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : <Circle className="size-4 shrink-0 text-subtle" />}
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                </li>
              ))}
            </ul>
            <Link href={`/s/${subAccountId}/dashboard/onboarding`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
              Open the form <ExternalLink className="size-3.5" />
            </Link>
            {recipients && intake.status !== "submitted" ? <SendFormLink recipients={recipients} onSend={actions.sendLink} /> : null}
          </CardBody>
        </Card>

        {intake.pending.taxProfile || intake.pending.gatewayKey ? (
          <Card>
            <CardHeader title="For the team to finish" description="The client shared these but couldn't apply them." />
            <CardBody className="space-y-4 text-sm">
              {intake.pending.taxProfile ? (
                <div className="space-y-2">
                  <p className="text-ink">GST details are waiting to go into the business profile (used on GST invoices).</p>
                  <TeamActionButton label="Add to business profile" done="GST details saved" onRun={actions.applyTax} />
                </div>
              ) : null}
              {intake.pending.gatewayKey ? (
                <div className="space-y-2">
                  <p className="text-ink">Razorpay keys were sent. Connecting checks them with Razorpay and saves them in Payments.</p>
                  {intake.canViewSecrets ? (
                    <TeamActionButton label="Connect Razorpay" done="Razorpay is connected" onRun={actions.connectGateway} />
                  ) : (
                    <p className="text-xs text-muted">An agency owner or admin can connect it.</p>
                  )}
                </div>
              ) : null}
            </CardBody>
          </Card>
        ) : null}

        <Card>
          <CardHeader title="Shared logins" description={intake.canViewSecrets ? "Encrypted. Shown only when you ask." : "Only agency owners and admins can see these."} />
          <CardBody className="text-sm">
            {intake.secretsSaved.length ? (
              <ul className="space-y-2">
                {intake.secretsSaved.map((s) => (
                  <li key={s.kind}>
                    <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><Lock className="size-3" /> {SECRET_LABELS[s.kind]}</p>
                    {intake.canViewSecrets ? <SecretReveal kind={s.kind} onReveal={actions.reveal} /> : <p className="text-xs text-muted">Saved {date(s.updatedAt)}</p>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">No logins shared.</p>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Files" description="In the Library: Logos, Coach Images and Testimonials." actions={<Link href={`/s/${subAccountId}/media`} className="text-sm font-medium text-brand hover:underline">Open the Library</Link>} />
          <CardBody className="space-y-3 text-sm">
            {INTAKE_UPLOAD_KINDS.map((k) => {
              const files = intake.uploads.filter((u) => u.kind === k);
              return (
                <div key={k}>
                  <p className="mb-1 text-xs font-medium text-muted">{INTAKE_UPLOADS[k].title} ({files.length})</p>
                  {files.length ? (
                    <ul className="grid grid-cols-4 gap-1.5">
                      {files.slice(0, 8).map((u) => (
                        <li key={u.id}>
                          <a href={u.url ?? `/s/${subAccountId}/media`} target="_blank" rel="noreferrer" title={u.source === "library" ? `${u.name} (added in the Library)` : u.name} className="block overflow-hidden rounded-md border border-line bg-surface-muted">
                            {u.mime.startsWith("image/") && u.url ? (
                              // eslint-disable-next-line @next/next/no-img-element -- public library files
                              <img src={u.url} alt={u.name} className="aspect-square w-full object-contain" loading="lazy" />
                            ) : (
                              <span className="flex aspect-square items-center justify-center text-muted">{u.mime.startsWith("video/") ? <FileVideo className="size-5" /> : <FileText className="size-5" />}</span>
                            )}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-subtle">None yet</p>
                  )}
                </div>
              );
            })}
            {intake.questionFiles.length ? (
              <div data-testid="intake-question-files">
                <p className="mb-1 text-xs font-medium text-muted">From the form&apos;s questions ({intake.questionFiles.length})</p>
                <ul className="space-y-1">
                  {intake.questionFiles.map((f) => (
                    <li key={f.id} className="truncate">
                      {f.url ? (
                        <a href={f.url} target="_blank" rel="noreferrer" className="text-brand hover:underline">{f.name}</a>
                      ) : actions.fileLink ? (
                        <OpenQuestionFile id={f.id} name={f.name} onLink={actions.fileLink} />
                      ) : (
                        <span className="text-ink">{f.name}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="CAM inputs" description="Copies the founder's name, story, credentials, guarantee, buyer notes, logo and photos into the CAM inputs. Only empty fields are filled." />
          <CardBody>
            <CamFromIntake subAccountId={subAccountId} funnels={funnels} defaultFunnelId={defaultFunnelId} onApply={actions.toCam} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

/** The client's answers, section by section (pillar map as a table). Also Space's "Onboarding responses". */
export function IntakeAnswerSections({ sections }: { sections: IntakeOverview["sections"] }) {
  return (
    <>
    {sections.map((s) => (
      <Card key={s.key}>
        <CardHeader
          title={s.title}
          actions={s.total ? <Badge tone={s.complete ? "success" : "neutral"}>{s.answered}/{s.total}</Badge> : null}
        />
        <CardBody>
          {s.items.length ? (
            <dl className="space-y-3 text-sm">
              {s.items.map((it) => (
                <div key={it.key}>
                  <dt className="text-xs font-medium text-muted">{it.label}</dt>
                  {"value" in it ? (
                    <dd className="mt-0.5 break-words whitespace-pre-wrap text-ink">{/^https?:\/\//.test(it.value) && !/\s/.test(it.value) ? <a href={it.value} target="_blank" rel="noreferrer" className="text-brand hover:underline">{it.value}</a> : it.value}</dd>
                  ) : (
                    <dd className="mt-1 overflow-x-auto">
                      <table className="w-full min-w-[560px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-line text-muted">{it.columns.map((c) => <th key={c.key} className="py-1.5 pr-3 font-medium">{c.label}</th>)}</tr>
                        </thead>
                        <tbody>
                          {it.rows.map((r, i) => (
                            <tr key={i} className="border-b border-line last:border-0">{it.columns.map((c) => <td key={c.key} className="py-1.5 pr-3 align-top text-ink">{r[c.key]}</td>)}</tr>
                          ))}
                        </tbody>
                      </table>
                    </dd>
                  )}
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted">Nothing answered yet.</p>
          )}
        </CardBody>
      </Card>
    ))}
    </>
  );
}
