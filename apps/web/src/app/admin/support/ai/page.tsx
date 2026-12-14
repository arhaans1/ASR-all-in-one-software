import { AI_PROVIDER_KEYS, AI_PROVIDERS, getPlatformSupportAi, listSupportStaff } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { clearSupportAiAction, setSupportAiAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { formatWhen } from "@/components/support/tickets";
import { Card, Field, PageHeader, SelectField } from "@/components/ui";
import { asSupportStaff } from "@/lib/session";

export const metadata = { title: "Help chat AI" };

/**
 * Super admin: the AI key and model ASR's help chat answers agencies with (docs/SUPPORT.md "Support chat"). The key is
 * stored encrypted and never shown again; only the platform owner or an admin changes it. Client accounts' chats never
 * use it: they run on their agency's own key.
 */
export default async function SupportAiPage() {
  const { ai, canEdit } = await asSupportStaff(async (tx, user) => {
    const staff = await listSupportStaff(tx);
    const me = staff.find((s) => s.userId === user.sub);
    return { ai: await getPlatformSupportAi(tx), canEdit: me?.role === "owner" || me?.role === "admin" };
  });
  const envFallback = !ai && !!process.env.SUPPORT_AI_API_KEY;
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Support" }} currentHref="/admin/support">
      <nav className="mb-3 text-sm">
        <Link href="/admin/support" className="text-muted hover:underline">
          ← Support inbox
        </Link>
      </nav>
      <PageHeader
        title="Help chat AI"
        description="The key and model the help chat uses to answer agencies from the help articles. ASR pays for these answers (50 per person a day). Client accounts never use this key: an agency can give its clients a chat on its own key."
      />
      <div className="max-w-2xl space-y-4">
        <Card className="space-y-1 p-5 text-sm" data-support-ai>
          <h2 className="font-medium text-ink">Now</h2>
          {ai ? (
            <p className="text-muted">
              {AI_PROVIDERS[ai.provider]?.label ?? ai.provider} · {ai.model} · key ending {ai.keyHint} · changed {formatWhen(ai.updatedAt)}
            </p>
          ) : envFallback ? (
            <p className="text-muted">Using the server's key (SUPPORT_AI_API_KEY). Save a key here to manage it from this page.</p>
          ) : (
            <p className="text-muted">No key: the chat lists matching help articles and offers a person or a ticket.</p>
          )}
        </Card>
        {canEdit ? (
          <Card className="p-5">
            <ActionForm action={setSupportAiAction} className="space-y-4">
              <SelectField label="Provider" name="provider" defaultValue={ai?.provider ?? "anthropic"}>
                {AI_PROVIDER_KEYS.map((p) => (
                  <option key={p} value={p}>
                    {AI_PROVIDERS[p].label}
                  </option>
                ))}
              </SelectField>
              <Field label="Model" name="model" defaultValue={ai?.model ?? AI_PROVIDERS.anthropic.defaultModel} maxLength={100} hint="Leave empty for the provider's default" />
              <Field
                label="API key"
                name="api_key"
                type="password"
                autoComplete="off"
                maxLength={500}
                hint={ai ? "Leave empty to keep the saved key (same provider only)" : "Stored encrypted; never shown again"}
              />
              <div className="flex justify-end">
                <SubmitButton>Save</SubmitButton>
              </div>
            </ActionForm>
            {ai ? (
              <ActionForm action={clearSupportAiAction} className="mt-4 border-t border-line pt-4">
                <SubmitButton variant="ghost">Remove the key</SubmitButton>
              </ActionForm>
            ) : null}
          </Card>
        ) : (
          <p className="text-sm text-muted">Only the platform owner or an admin can change this.</p>
        )}
      </div>
    </AppShell>
  );
}
