import { getRouting, getSpend, isPlatformOwner, listAgencyAiKeys, listBudgets, listPrices, listSubAccounts } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { AiSettings } from "./ai-settings";

export const metadata = { title: "AI settings" };

export default async function AgencyAiPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      keys: await listAgencyAiKeys(tx, agencyId),
      routing: await getRouting(tx, agencyId),
      prices: await listPrices(tx, agencyId),
      spend: await getSpend(tx, { agencyId }),
      subs: await listSubAccounts(tx, agencyId),
      caps: await listBudgets(tx, agencyId),
    })),
  );
  const ctx = await requireAgencySection(agencyId, "ai_settings");
  const data = await load();
  // The database lets the agency's people with this permission and the platform owner change these; other super admins
  // (support) can look but not save, so the page says so instead of letting a save fail.
  const canEdit = ctx.permissions.includes("ai_settings.manage") || (ctx.role === "platform_admin" && (await asUser((tx) => isPlatformOwner(tx))));
  return (
    <>
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <a href={`/agency/${agencyId}/ai/agents`} className="inline-flex h-9 items-center rounded-lg border border-control-border px-3 text-sm font-medium text-ink hover:border-brand">AI agents</a>
            {ctx.permissions.includes("ai_settings.manage") ? <a href={`/agency/${agencyId}/settings#ai-lead-check`} className="inline-flex h-9 items-center rounded-lg border border-control-border px-3 text-sm font-medium text-ink hover:border-brand">AI answer check</a> : null}
            <a href={`/agency/${agencyId}/ai/spend`} className="inline-flex h-9 items-center rounded-lg border border-control-border px-3 text-sm font-medium text-ink hover:border-brand">AI spend</a>
            <a href={`/agency/${agencyId}/ai/skills`} className="inline-flex h-9 items-center rounded-lg border border-control-border px-3 text-sm font-medium text-ink hover:border-brand">AI skills</a>
          </div>
        }
        title="AI settings"
        description="Your agency's AI provider keys and which client accounts may use them (they can always add their own; providers bill you directly), which model each job uses, prices, and monthly caps per client account."
      />
      {canEdit ? null : (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm text-muted">
          View only: only the platform owner and this agency&apos;s people with the AI settings permission can change these.
        </p>
      )}
      <fieldset disabled={!canEdit} className="min-w-0">
      <AiSettings
        agencyId={agencyId}
        keys={data.keys.map((k) => ({ provider: k.provider, keyHint: k.keyHint, model: k.model }))}
        routing={data.routing}
        prices={data.prices.map((p) => ({ provider: p.provider, model: p.model, version: p.version, overridden: p.overridden, input: Number(p.input_per_mtok), output: Number(p.output_per_mtok), cacheRead: Number(p.cache_read_per_mtok), cacheWrite: Number(p.cache_write_per_mtok), perImage: p.per_image, batch: Number(p.batch_multiplier) }))}
        accounts={data.subs.map((s) => {
          const row = data.spend.bySubAccount.find((r) => r.sub_account_id === s.id);
          // The cap comes from the budgets themselves: an account with no AI use this month still shows its cap.
          return { id: s.id, name: s.name, spend: row?.cost ?? 0, cap: data.caps.get(s.id) ?? null, agencyAi: s.agencyAi };
        })}
      />
      </fieldset>
    </>
  );
}
