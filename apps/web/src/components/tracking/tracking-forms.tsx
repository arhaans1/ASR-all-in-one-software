import type { MetaDatasetRow, TrackingHealth, TrackingSettings } from "@asr/core";
import { AUTO_META_EVENT_KEYS, AUTO_META_EVENTS, autoMetaEventName, autoMetaEventOn, RENAMABLE_AUTO_EVENTS, type AutoMetaSettings } from "@asr/core/meta-event-schema";
import { Activity, AlertTriangle, CheckCircle2, KeyRound, Pencil, Star, Trash2, XCircle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { AutoEventNameField } from "@/components/tracking/meta-event-picker";
import { Badge, Card, CardBody, CardHeader, Checkbox, Field, formatDate, Label, SelectField, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import {
  checkMetaTokenAction,
  deleteMetaDatasetAction,
  saveMetaDatasetAction,
  sendMetaTestEventAction,
  setDefaultMetaDatasetAction,
  setMetaDatasetEnabledAction,
} from "@/app/s/[subAccountId]/pages/tracking/actions";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

function DatasetFields({ d }: { d?: MetaDatasetRow }) {
  return (
    <>
      <Field label="Name" name="name" required maxLength={60} defaultValue={d?.name} placeholder="Main pixel" autoFocus />
      <Field label="Dataset ID" name="pixelId" required inputMode="numeric" pattern="[0-9]{5,20}" defaultValue={d?.pixelId} placeholder="123456789012345" hint="Events Manager → your dataset → Settings" />
      <Field
        label="Conversions API token"
        name="token"
        type="password"
        autoComplete="off"
        placeholder={d?.hasToken ? `Saved (ends in ${d.tokenHint}). Leave blank to keep it.` : "Paste the token"}
        hint="Settings → Conversions API → Generate access token"
      />
      <Field label="Test event code (optional)" name="testEventCode" defaultValue={d?.testEventCode ?? ""} placeholder="TEST12345" hint="Events Manager → Test events" />
      <p className="text-xs text-muted">The token is stored encrypted and is never shown again, here or anywhere else.</p>
    </>
  );
}

/** Problems Meta reported that stop events: a rejected token, sends that keep failing (Pages → Tracking). */
export function TrackingAlerts({ alerts }: { alerts: string[] }) {
  if (!alerts.length) return null;
  return (
    <div role="alert" className="space-y-1 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-ink">
      {alerts.map((a) => (
        <p key={a} className="flex gap-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" /> {a}
        </p>
      ))}
    </div>
  );
}

/** Tracking health: is Meta getting this account's events, and what to fix before ads run. Changes nothing itself. */
export function TrackingHealthCard({ health }: { health: TrackingHealth }) {
  return (
    <Card>
      <CardHeader title="Tracking health" description="Checked from the last events sent. Fix what's crossed out before ads run." />
      <CardBody>
        <ul className="space-y-2.5">
          {health.checks.map((c) => (
            <li key={c.key} className="flex gap-2.5 text-sm">
              {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="OK" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Needs attention" />}
              <span className="min-w-0">
                <span className="font-medium text-ink">{c.label}</span>
                <span className="block text-xs text-muted">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}

/** The client account's Meta datasets: add, edit, test, check the token, make one the default, switch off, remove. Admins only. */
export function MetaDatasetsCard({
  subAccountId,
  datasets,
  lastEvents = {},
  health,
}: {
  subAccountId: string;
  datasets: MetaDatasetRow[];
  lastEvents?: Record<string, Date>;
  /** Pages → Tracking: the default, failures and the token's state for each dataset. */
  health?: TrackingHealth;
}) {
  const healthOf = new Map((health?.datasets ?? []).map((h) => [h.id, h]));
  const add = (
    <FormDialog trigger="Add dataset" title="Add a Meta dataset" description="The dataset (pixel) your pages and automations send events to." action={saveMetaDatasetAction.bind(null, subAccountId, null)} submitLabel="Add dataset">
      <DatasetFields />
    </FormDialog>
  );
  return (
    <Card>
      <CardHeader title="Meta datasets" description="Pages load the dataset's Pixel; the Conversions API token lets the server send events too." actions={add} />
      <CardBody className="p-0">
        {datasets.length === 0 ? (
          <p className="px-5 py-4 text-sm text-muted">No datasets yet. Add one with its ID from Meta Events Manager.</p>
        ) : (
          <ul className="divide-y divide-line">
            {datasets.map((d) => {
              const h = healthOf.get(d.id);
              const last = h ? h.lastSentAt : (lastEvents[d.id] ?? null);
              return (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                    {d.name} <span className="font-mono text-xs font-normal text-muted">{d.pixelId}</span>
                    {h?.isDefault ? (
                      <Badge tone="brand">
                        <Star className="size-3" /> Default for all pages
                      </Badge>
                    ) : null}
                    {d.enabled ? null : <Badge>Off</Badge>}
                    {d.hasToken ? (h?.tokenRejected ? <Badge tone="danger">Token rejected</Badge> : <Badge tone="success">Token ···{d.tokenHint}</Badge>) : <Badge tone="warning">No token</Badge>}
                    {d.testEventCode ? <Badge tone="warning">Test code on</Badge> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {d.testEventCode ? `Test code ${d.testEventCode}` : "No test code"}
                    {d.lastTestAt ? ` · Last test ${formatDate(d.lastTestAt, "short")}: ${d.lastTestStatus ?? ""}` : ""}
                    {` · ${last ? `Last event received ${formatDate(last, "short")}` : "No events received yet"}`}
                  </p>
                  {h && h.failuresSinceSent > 0 ? (
                    <p className="text-xs text-danger">
                      {h.failuresSinceSent} failed since the last accepted event{h.lastError ? `: ${h.lastError}` : ""}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {health && !h?.isDefault ? (
                    <ActionForm action={setDefaultMetaDatasetAction.bind(null, subAccountId, d.id)}>
                      <SubmitButton variant="ghost" size="sm">
                        <Star /> Make default
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                  {d.hasToken ? (
                    <ActionForm action={checkMetaTokenAction.bind(null, subAccountId, d.id)}>
                      <SubmitButton variant="ghost" size="sm">
                        <KeyRound /> Check token
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                  <ActionForm action={sendMetaTestEventAction.bind(null, subAccountId, d.id)}>
                    <SubmitButton variant="secondary" size="sm">
                      <Activity /> Send test event
                    </SubmitButton>
                  </ActionForm>
                  <FormDialog trigger={<Pencil className="size-4" />} triggerLabel={`Edit ${d.name}`} triggerVariant="ghost" plusIcon={false} title={`Edit ${d.name}`} action={saveMetaDatasetAction.bind(null, subAccountId, d.id)} submitLabel="Save">
                    <DatasetFields d={d} />
                  </FormDialog>
                  <ActionForm action={setMetaDatasetEnabledAction.bind(null, subAccountId, d.id, !d.enabled)}>
                    <SubmitButton variant="ghost" size="sm">
                      {d.enabled ? "Switch off" : "Switch on"}
                    </SubmitButton>
                  </ActionForm>
                  <FormDialog
                    trigger={<Trash2 className="size-4" />}
                    triggerLabel={`Remove ${d.name}`}
                    triggerVariant="ghost"
                    plusIcon={false}
                    title={`Remove ${d.name}?`}
                    description="Pages and funnels using it stop loading its Pixel. The dataset itself stays in Meta."
                    action={deleteMetaDatasetAction.bind(null, subAccountId, d.id)}
                    submitLabel="Remove"
                    submitVariant="danger"
                  >
                    <span />
                  </FormDialog>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

/**
 * Where tracking runs, said plainly: the Pixel on every published page with a dataset; head / body code only on the
 * client's own connected domain. On the app's addresses built pages run no custom code (people are signed in there).
 */
export function TrackingDomainNote({ subAccountId, hasDomain }: { subAccountId: string; hasDomain: boolean }) {
  return (
    <div className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
      <p className="font-medium">Custom code runs on your own domain only</p>
      <p className="mt-1 text-muted">
        The Meta Pixel loads on every published page with a dataset, on your connected domain and on this app&apos;s own page links (/p/…). The head and body code below
        loads only on your connected domain: on this app&apos;s links built pages leave it out, and website (HTML) pages run it in a locked-down frame where cookies
        don&apos;t stick, for the safety of everyone signed in here. Use your own domain for ads: the Pixel&apos;s cookies (fbp, fbc) then belong to your site.{" "}
        {hasDomain ? null : (
          <>
            You haven&apos;t connected a domain yet:{" "}
            <Link href={`/s/${subAccountId}/pages/domains`} className="text-brand hover:underline">
              connect one under Pages → Domains
            </Link>
            .
          </>
        )}
      </p>
      <p className="mt-1 text-muted">For Meta, also verify the domain in Business Settings → Brand safety → Domains, so events from it can be used for ads.</p>
    </div>
  );
}

/**
 * Automatic Meta events (Conversions API, no automation needed): one switch each. A switch nobody
 * has touched shows on; nothing is sent without a dataset. PageView (and ViewContent, if on) fire in the
 * Pixel with an event id, and published pages send the same ids to the Conversions API (docs/FUNNELS.md).
 */
function AutoEventSwitches({ settings, disabled, scope }: { settings: AutoMetaSettings | undefined; disabled: boolean; scope: "site" | "funnel" }) {
  return (
    <fieldset className="space-y-2 rounded-lg border border-line p-3">
      <input type="hidden" name="autoEventsShown" value="1" />
      <legend className="px-1 text-sm font-semibold text-ink">Automatic Meta events</legend>
      <p className="text-xs text-muted">
        Sent to the {scope === "funnel" ? "funnel's" : "site's"} dataset by the server (Conversions API), with the same event id as the Pixel, so Meta counts each once.{" "}
        {scope === "site" ? "These apply to things outside funnels; a funnel has its own switches." : "Things in this funnel use these switches, not the site's."} Nothing is sent
        without a dataset.
      </p>
      {AUTO_META_EVENT_KEYS.map((k) => (
        <div key={k}>
          <Checkbox name={`auto.${k}`} label={AUTO_META_EVENTS[k].label} defaultChecked={autoMetaEventOn(settings, k, true)} disabled={disabled} />
          <p className="ml-6 text-xs text-muted">{AUTO_META_EVENTS[k].events}</p>
          {k !== "lead"
            ? RENAMABLE_AUTO_EVENTS[k].map((d) => <AutoEventNameField key={d} defaultName={d} initial={autoMetaEventName(settings, d)} disabled={disabled} />)
            : <p className="ml-6 text-xs text-muted">Each form picks its own event name (form settings → Meta event).</p>}
        </div>
      ))}
      <div>
        <Checkbox name="auto.viewContent" label="ViewContent on every page" defaultChecked={autoMetaEventOn(settings, "viewContent", true)} disabled={disabled} />
        <p className="ml-6 text-xs text-muted">PageView is always sent by the Pixel. Both run only where the Pixel runs (your own domain).</p>
      </div>
      <p className="text-xs text-muted">
        An automation with a &quot;Send Meta event&quot; step for the same thing (same event name) sends with the same event id; the second copy is skipped and shows in the
        Events log. A renamed event is a custom event to Meta unless you pick another standard one.
      </p>
    </fieldset>
  );
}

/** Dataset choice, automatic events and head / body code, for the site or a funnel (one page: code only). */
export function TrackingCodeForm({
  action,
  datasets,
  initial,
  canCode,
  canSave,
  datasetChoice = "site",
  submitLabel = "Save tracking",
}: {
  action: Action;
  datasets: MetaDatasetRow[] | null;
  initial: Omit<TrackingSettings, "autoEvents"> & { autoEvents?: AutoMetaSettings };
  /** May add or change head / body code ("Custom code on pages (head/body scripts)", on unless their role has it turned off). */
  canCode: boolean;
  canSave: boolean;
  /** "site": blank means none; "funnel": blank means the site's dataset. */
  datasetChoice?: "site" | "funnel";
  submitLabel?: string;
}) {
  return (
    <ActionForm action={action} className="space-y-4">
      {datasets ? (
        <SelectField
          label={datasetChoice === "site" ? "Default Meta dataset (all published pages)" : "Meta dataset"}
          name="metaDatasetId"
          defaultValue={initial.metaDatasetId}
          disabled={!canSave}
        >
          <option value="">{datasetChoice === "funnel" ? "Use the site's dataset" : "None"}</option>
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} ({d.pixelId}){d.enabled ? "" : " · off"}
            </option>
          ))}
        </SelectField>
      ) : null}
      {datasets && datasetChoice === "site" ? <p className="-mt-2 text-xs text-muted">Every published page loads its Pixel and sends its events here, unless its funnel picks another dataset.</p> : null}
      {datasets ? <AutoEventSwitches settings={initial.autoEvents} disabled={!canSave} scope={datasetChoice} /> : null}
      <div>
        <Label htmlFor="headCode" hint="Added inside <head>">
          Head code
        </Label>
        <Textarea id="headCode" name="headCode" rows={6} maxLength={20000} defaultValue={initial.headCode} readOnly={!canCode || !canSave} className="font-mono text-xs" spellCheck={false} placeholder="<!-- e.g. Microsoft Clarity or Google tag -->" />
      </div>
      <div>
        <Label htmlFor="bodyCode" hint="Added before </body>">
          Body code
        </Label>
        <Textarea id="bodyCode" name="bodyCode" rows={4} maxLength={20000} defaultValue={initial.bodyCode} readOnly={!canCode || !canSave} className="font-mono text-xs" spellCheck={false} />
      </div>
      {canCode ? null : (
        <p className="text-xs text-muted">Adding or changing code needs the &quot;Custom code on pages (head/body scripts)&quot; permission. Ask an admin to turn it on for your role.</p>
      )}
      {canSave ? (
        <div className="flex justify-end">
          <SubmitButton>{submitLabel}</SubmitButton>
        </div>
      ) : null}
    </ActionForm>
  );
}
