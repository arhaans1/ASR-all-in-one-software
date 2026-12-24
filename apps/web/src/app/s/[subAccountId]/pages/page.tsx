import { clientPageUrl, canManage, getAiConnection, listPages, listWebsites, pageFunnels, pageWebsites } from "@asr/core";
import { Activity, FileText, Globe, KeyRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, EmptyState, Input, Label, PageHeader, Textarea } from "@/components/ui";
import { audienceOrigins } from "@/lib/audience-origin";
import { asUser, requireModule } from "@/lib/session";
import { createHtmlPageAction, createPageAction } from "./actions";
import { NewPageFields } from "./new-page-fields";
import { AllPages } from "./all-pages";

export const metadata = { title: "All pages" };

export default async function PagesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  const { list, funnels, websites, sites, ai } = await asUser(async (tx) => ({
    list: await listPages(tx, subAccountId),
    funnels: await pageFunnels(tx, subAccountId),
    websites: await pageWebsites(tx, subAccountId),
    sites: canManage(ctx.level) ? (await listWebsites(tx, subAccountId)).map((w) => ({ id: w.id, name: w.name })) : [],
    // The account's AI connection (Settings → AI): its own key, else its agency's. Admins only.
    ai: canManage(ctx.level) ? await getAiConnection(tx, subAccountId) : null,
  }));
  const origins = await audienceOrigins(subAccountId);
  // Non-admins can't see the keys; they find out when they try AI.
  const hasAiKey = ai === null ? true : ai.inUse !== null;
  const aiHref = `/s/${subAccountId}/settings/ai`;

  const newPage = (
    <FormDialog
      trigger="New page"
      title="New page"
      description="Describe it and AI writes the whole page, or start from a simple template."
      action={createPageAction.bind(null, subAccountId)}
      submitLabel="Create page"
      wide
    >
      <NewPageFields hasAiKey={hasAiKey} />
    </FormDialog>
  );

  const newHtmlPage = (
    <FormDialog
      trigger="New HTML page"
      triggerVariant="secondary"
      title="New HTML page"
      description="Paste a whole HTML page (yours or one an AI app wrote). AI apps connected through MCP can also build these for you."
      action={createHtmlPageAction.bind(null, subAccountId)}
      submitLabel="Create page"
      wide
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="html-title">Page name</Label>
          <Input id="html-title" name="title" placeholder="Home" required />
        </div>
        <div>
          <Label htmlFor="html-slug">Web address (optional)</Label>
          <Input id="html-slug" name="slug" placeholder="home" pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?" title="Lowercase letters, numbers and dashes" />
        </div>
        <div>
          <Label htmlFor="html-code">HTML</Label>
          <Textarea id="html-code" name="html" rows={10} required className="font-mono text-xs" placeholder={'<!doctype html>\n<html>…</html>'} />
        </div>
      </div>
    </FormDialog>
  );

  return (
    <>
      <PageHeader
        title="All pages"
        description="Every page of this account, by the funnel or website it belongs to. Write them with AI, then click any text to edit it."
        actions={
          <div className="flex flex-wrap gap-2">
            {ai !== null ? (
              <>
                <ButtonLink href={`/s/${subAccountId}/pages/domains`} variant="secondary">
                  <Globe /> Domains
                </ButtonLink>
                <ButtonLink href={`/s/${subAccountId}/pages/tracking`} variant="secondary">
                  <Activity /> Tracking
                </ButtonLink>
                <ButtonLink href={aiHref} variant="secondary">
                  <KeyRound /> AI connection
                </ButtonLink>
              </>
            ) : null}
            {newHtmlPage}
            {newPage}
          </div>
        }
      />
      {ai?.inUse ? (
        <p className="mb-6 text-sm text-muted">
          Using your AI connection: {ai.inUse.source === "agency" ? "your agency's AI" : `${ai.inUse.label} (your own key)`}.{" "}
          <Link href={aiHref} className="font-medium text-brand hover:underline">
            Change in Settings → AI
          </Link>
        </p>
      ) : ai ? (
        <div className="mb-6 rounded-xl border border-brand/20 bg-brand-soft px-4 py-3 text-sm text-ink">
          <strong>Connect your AI.</strong> Add a Claude, ChatGPT, Grok or OpenRouter key once in Settings → AI and every AI feature uses it.
          Usage is billed by your AI provider to the key&apos;s owner.{" "}
          <Link href={aiHref} className="font-medium text-brand hover:underline">
            Connect AI →
          </Link>
        </div>
      ) : null}
      {list.length === 0 ? (
        <EmptyState icon={FileText} title="No pages yet" action={newPage}>
          Describe the page you want and AI will write it in under a minute.
        </EmptyState>
      ) : (
        <AllPages
          subAccountId={subAccountId}
          pageOrigin={clientPageUrl(origins, subAccountId, "")}
          edit={canManage(ctx.level)}
          sites={sites}
          pages={list.map((p) => ({
            id: p.id,
            title: p.title,
            slug: p.slug,
            updatedAt: p.updatedAt.toISOString(),
            publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
            hasUnpublishedChanges: p.hasUnpublishedChanges,
            isHtml: p.isHtml,
            funnel: funnels.get(p.id) ?? null,
            website: websites.get(p.id) ?? null,
          }))}
        />
      )}
    </>
  );
}
