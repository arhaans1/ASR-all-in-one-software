import { AI_PROVIDER_KEYS, AI_PROVIDERS, canManage, listAiCredentials, listApiTokens } from "@asr/core";
import { ArrowLeft, KeyRound } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, formatDate, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { connectOpenRouterAction, createMcpKeyAction, deleteAiKeyAction, revokeMcpKeyAction, saveAiKeyAction } from "../actions";

export const metadata = { title: "AI settings" };

export default async function AiSettingsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ openrouter?: string }> }) {
  const { subAccountId } = await params;
  const { openrouter } = await searchParams;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) notFound();
  const { keys, connections } = await asUser(async (tx) => ({
    keys: await listAiCredentials(tx, subAccountId),
    connections: await listApiTokens(tx, subAccountId),
  }));
  const byProvider = new Map(keys.map((k) => [k.provider, k]));

  return (
    <>
      <Link href={`/s/${subAccountId}/pages`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Pages
      </Link>
      <PageHeader
        title="AI settings"
        description="Bring your own AI key. Page writing uses it, so AI costs are billed by your provider to your account. Keys are encrypted and never shown again."
      />
      {openrouter ? (
        <p className={`mb-4 rounded-lg p-3 text-sm ${openrouter === "connected" ? "bg-success/10 text-success" : "bg-warning/10 text-warning"}`}>
          {openrouter === "connected" ? "OpenRouter connected. Page writing now uses your OpenRouter account." : openrouter === "expired" ? "The OpenRouter connection timed out. Try again." : "OpenRouter didn't connect. Try again, or paste a key instead."}
        </p>
      ) : null}
      <Card className="mb-6">
        <CardBody className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>
            <p className="font-medium text-ink">One click: connect with OpenRouter</p>
            <p className="text-muted">Sign in to OpenRouter and approve; no key to copy. Usage is paid from your own OpenRouter credits, and you can set a spending limit there.</p>
          </div>
          <form action={connectOpenRouterAction.bind(null, subAccountId)}>
            <SubmitButton size="sm">Connect AI with OpenRouter</SubmitButton>
          </form>
        </CardBody>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-4">
        {AI_PROVIDER_KEYS.map((provider) => {
          const info = AI_PROVIDERS[provider];
          const saved = byProvider.get(provider);
          return (
            <Card key={provider}>
              <CardHeader
                title={info.label}
                description={
                  saved ? (
                    <span className="inline-flex items-center gap-2">
                      <Badge tone="success">Connected</Badge> key ending …{saved.keyHint}
                    </span>
                  ) : (
                    <>
                      Get a key at{" "}
                      <a href={info.keyUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                        {new URL(info.keyUrl).host}
                      </a>
                    </>
                  )
                }
              />
              <CardBody>
                <ActionForm action={saveAiKeyAction.bind(null, subAccountId)} resetOnSuccess className="space-y-4">
                  <input type="hidden" name="provider" value={provider} />
                  {saved ? <input type="hidden" name="keepKey" value="1" /> : null}
                  <SelectField label="Model" id={`${provider}-model`} aria-label={`${info.label} model`} name="model" defaultValue={saved?.model ?? info.defaultModel}>
                    {info.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    {saved && !info.models.some((m) => m.id === saved.model) ? <option value={saved.model}>{saved.model}</option> : null}
                  </SelectField>
                  <Field
                    label={saved ? "Replace key" : "API key"}
                    id={`${provider}-key`}
                    aria-label={`${info.label} ${saved ? "replacement key" : "API key"}`}
                    hint={saved ? "leave blank to keep it" : undefined}
                    name="apiKey"
                    type="password"
                    autoComplete="off"
                    required={!saved}
                    placeholder={info.keyHint}
                  />
                  <SubmitButton size="sm" aria-label={`Save ${info.label}${saved ? "" : " key"}`}>
                    <KeyRound /> {saved ? "Save" : "Save key"}
                  </SubmitButton>
                </ActionForm>
                {saved ? (
                  <ActionForm action={deleteAiKeyAction.bind(null, subAccountId, provider)} successMessage={`${info.label} key removed.`} className="mt-3">
                    <SubmitButton
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      aria-label={`Remove ${info.label} key`}
                      confirm={`Remove the ${info.label} key? AI features that use it stop until a key is added again.`}
                    >
                      Remove key
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </CardBody>
            </Card>
          );
        })}
      </div>
      <p className="mt-4 text-sm text-muted">When more than one key is saved, the most recently saved one is used.</p>

      <Card className="mt-8">
        <CardHeader
          title="Build pages from your own AI app (MCP)"
          description="Recommended: connect Claude, ChatGPT or Grok with sign-in (account menu → Connected AI apps) to use every feature as yourself. The keys below are the older option: one client account, pages only."
          actions={
            <FormDialog
              trigger="New connection"
              title="New AI app connection"
              description="Creates a private link. Anyone with the link can edit pages in this client account, so keep it secret."
              action={createMcpKeyAction.bind(null, subAccountId)}
              submitLabel="Create link"
              keepOpenOnSuccess
            >
              <Field label="Name" name="name" required autoFocus placeholder="e.g. Priya's Claude" />
            </FormDialog>
          }
        />
        <CardBody className="space-y-4 text-sm">
          <ol className="list-decimal space-y-1.5 pl-5 text-muted">
            <li>
              <strong className="text-ink">Claude</strong>: Settings → Connectors → Add custom connector, paste the link.
            </li>
            <li>
              <strong className="text-ink">ChatGPT</strong>: Settings → Connectors (developer mode) → Create, paste the link, no authentication.
            </li>
            <li>
              <strong className="text-ink">Grok and other MCP apps</strong>: add a remote MCP server with the link. Apps that take a header can use the
              address <code className="rounded bg-surface-muted px-1">/api/mcp</code> with <code className="rounded bg-surface-muted px-1">Authorization: Bearer &lt;key&gt;</code>.
            </li>
          </ol>
          <p className="text-muted">Then ask, for example: “Build a landing page for our teeth whitening offer using our brand kit.”</p>
          {connections.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {connections.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div>
                    <p className="font-medium text-ink">{c.name}</p>
                    <p className="text-xs text-muted">
                      Created by {c.ownerName ?? "someone"} on {formatDate(c.createdAt)} · {c.lastUsedAt ? `last used ${formatDate(c.lastUsedAt)}` : "not used yet"}
                    </p>
                  </div>
                  <ActionForm action={revokeMcpKeyAction.bind(null, subAccountId, c.id)} successMessage={`${c.name} revoked.`}>
                    <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Revoke ${c.name}`}>
                      Revoke
                    </SubmitButton>
                  </ActionForm>
                </li>
              ))}
            </ul>
          ) : null}
        </CardBody>
      </Card>
    </>
  );
}
