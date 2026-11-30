import { AI_PROVIDER_KEYS, AI_PROVIDERS, canManage, listAiCredentials } from "@asr/core";
import { ArrowLeft, KeyRound } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { deleteAiKeyAction, saveAiKeyAction } from "../actions";

export const metadata = { title: "AI settings" };

export default async function AiSettingsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) notFound();
  const keys = await asUser((tx) => listAiCredentials(tx, subAccountId));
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
      <div className="grid gap-6 lg:grid-cols-3">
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
                <ActionForm action={saveAiKeyAction.bind(null, subAccountId)} successMessage={`${info.label} key saved.`} resetOnSuccess className="space-y-4">
                  <input type="hidden" name="provider" value={provider} />
                  <SelectField label="Model" name="model" defaultValue={saved?.model ?? info.defaultModel}>
                    {info.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    {saved && !info.models.some((m) => m.id === saved.model) ? <option value={saved.model}>{saved.model}</option> : null}
                  </SelectField>
                  <Field label={saved ? "Replace key" : "API key"} name="apiKey" type="password" autoComplete="off" required placeholder={info.keyHint} />
                  <SubmitButton size="sm">
                    <KeyRound /> {saved ? "Replace key" : "Save key"}
                  </SubmitButton>
                </ActionForm>
                {saved ? (
                  <ActionForm action={deleteAiKeyAction.bind(null, subAccountId, provider)} successMessage="Key removed." className="mt-3">
                    <SubmitButton size="sm" variant="ghost" className="text-danger">
                      Remove key
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </CardBody>
            </Card>
          );
        })}
      </div>
      <p className="mt-6 text-sm text-muted">
        When more than one key is saved, the most recently saved one is used. Prefer building with your own AI app? An MCP connection for Claude, ChatGPT and
        Grok is coming next.
      </p>
    </>
  );
}
