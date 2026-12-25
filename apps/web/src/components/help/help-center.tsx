import { KB_AUDIENCE_LABELS, kbLinksUnder, type KbArticle, type KbAudience, type KbSearchResult } from "@asr/core";
import { Search } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Fragment, type ReactNode } from "react";
import "../docs/doc-prose.css";
import { Badge, Card, EmptyState, Input, PageHeader } from "@/components/ui";


/** A search snippet: matched words come back wrapped in [[…]]. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/\[\[|\]\]/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded bg-yellow-100 px-0.5 text-inherit dark:bg-yellow-500/30">
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

const AREA_LABELS: Record<string, string> = {
  general: "Getting started",
  agency: "Getting started",
  admin: "Super admin",
  meta_ads: "Meta Ads",
  google_ads: "Google Ads",
  project_studio: "Project Studio",
  client_accounts: "Client accounts",
  client_delivery: "Client delivery",
  ai: "AI",
  mcp: "AI apps (MCP)",
};
/** The help index's sections, in the same groups (and order) as the menus. Areas not listed go under "More". */
const SECTIONS: Record<KbAudience, [string, string[]][]> = {
  account: [
    ["Getting started", ["general", "dashboard"]],
    ["Customers", ["contacts", "opportunities", "conversations", "calendars"]],
    ["Sites", ["funnels"]],
    ["Campaigns", ["broadcasts", "email_templates", "automations", "social", "meta_ads", "webinars", "reputation"]],
    ["Sell & teach", ["payments", "courses", "community"]],
    ["Workspace", ["onboarding", "project_studio", "library", "docs", "goals", "reporting"]],
    ["Settings", ["settings", "team", "activity", "mcp"]],
    ["Help", ["support"]],
  ],
  agency: [
    ["Getting started", ["agency", "client_accounts", "plans", "templates"]],
    ["Sell & deliver", ["client_delivery", "prospecting", "saas", "meta_ads", "team_workspace"]],
    ["Insights", ["reporting", "activity"]],
    ["Team", ["team"]],
    ["Support", ["support"]],
    ["Settings", ["ai", "billing", "email", "white_label"]],
  ],
  admin: [],
};

/** Articles (already in position order) split into the audience's sections; empty sections are left out. */
export function helpSections(audience: KbAudience, articles: KbSearchResult[]): { label: string; articles: KbSearchResult[] }[] {
  const out = SECTIONS[audience].map(([label, areas]) => ({ label, articles: articles.filter((a) => areas.includes(a.area)) }));
  const known = new Set(SECTIONS[audience].flatMap(([, areas]) => areas));
  out.push({ label: SECTIONS[audience].length ? "More" : "", articles: articles.filter((a) => !known.has(a.area)) });
  return out.filter((s) => s.articles.length);
}

export const areaLabel = (area: string) => AREA_LABELS[area] ?? area.charAt(0).toUpperCase() + area.slice(1).replace(/_/g, " ");

/**
 * The help center (docs/SUPPORT.md): search, then every article grouped by who it's for and by the menu's sections. `base` is where articles open
 * (/s/<id>/help, /agency/<id>/help or /admin/help/a).
 */
export function HelpCenter({ base, query, results, audiences, actions, searchAction }: { base: string; query: string; results: KbSearchResult[]; audiences: KbAudience[]; actions?: ReactNode; searchAction: string }) {
  return (
    <>
      <PageHeader title="Help" description="Guides for every part of the app. Search, or browse by topic." actions={actions} />
      <form method="get" action={searchAction} className="relative mb-6 max-w-xl" role="search">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
        <Input name="q" type="search" defaultValue={query} placeholder="Search help, e.g. import contacts" aria-label="Search help" className="pl-9" autoFocus={!!query} />
      </form>
      {query ? (
        results.length ? (
          <div className="space-y-2">
            <p className="text-sm text-muted">
              {results.length} result{results.length === 1 ? "" : "s"} for “{query}”
            </p>
            {results.map((r) => (
              <Card data-click-row="" key={r.id} className="p-4">
                <RowLink href={`${base}/${r.slug}`} className="font-medium text-ink hover:underline">
                  {r.title}
                </RowLink>
                {!r.published ? <Badge className="ml-2">Draft</Badge> : null}
                {audiences.length > 1 ? <span className="ml-2 text-xs text-muted">{KB_AUDIENCE_LABELS[r.audience]}</span> : null}
                <p className="mt-1 text-sm text-muted">
                  <Snippet text={r.snippet} />
                </p>
              </Card>
            ))}
          </div>
        ) : (
          <EmptyState title="No articles match">Try other words, or browse the topics below.</EmptyState>
        )
      ) : null}
      {!query ? <ArticleIndex base={base} results={results} audiences={audiences} /> : null}
    </>
  );
}

function ArticleIndex({ base, results, audiences }: { base: string; results: KbSearchResult[]; audiences: KbAudience[] }) {
  if (!results.length) return <EmptyState title="No articles yet">Help articles will appear here.</EmptyState>;
  return (
    <div className="space-y-8">
      {audiences
        .filter((a) => results.some((r) => r.audience === a))
        .map((audience) => (
          <section key={audience}>
            {audiences.length > 1 ? <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">{KB_AUDIENCE_LABELS[audience]}</h2> : null}
            <div className="space-y-6">
              {helpSections(
                audience,
                results.filter((r) => r.audience === audience),
              ).map((section) => (
                <div key={section.label || "all"}>
                  {section.label ? <h3 className="mb-2 text-sm font-semibold text-ink">{section.label}</h3> : null}
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {section.articles.map((r) => (
                      <Link key={r.id} href={`${base}/${r.slug}`} className="rounded-lg border border-line bg-surface p-4 transition hover:border-line-strong hover:bg-surface-muted">
                        <div className="font-medium text-ink">
                          {r.title}
                          {!r.published ? <Badge className="ml-2">Draft</Badge> : null}
                        </div>
                        <p className="mt-1 line-clamp-2 text-sm text-muted">{r.summary}</p>
                      </Link>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}

/** One article, with links to other articles opening under the same account. */
export function HelpArticle({ article, base, back = base, actions }: { article: KbArticle; base: string; back?: string; actions?: ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl">
      <nav className="mb-3 text-sm">
        <Link href={back} className="text-muted hover:underline">
          ← Help
        </Link>
      </nav>
      <PageHeader title={article.title} description={article.summary} actions={actions} />
      <div className="doc-prose" dangerouslySetInnerHTML={{ __html: kbLinksUnder(article.bodyHtml, base) }} />
      <p className="mt-10 border-t border-line pt-4 text-xs text-muted">Updated {article.updatedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</p>
    </article>
  );
}
