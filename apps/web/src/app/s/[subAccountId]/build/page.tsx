import { buildSubjectForPage, listBuildSessions } from "@asr/core";
import { Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { StartBuild } from "./start-build";

export const metadata = { title: "Build with AI" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Build with AI (docs/AI-BUILDER.md): start a build, or open one of the account's earlier builds. The Funnels and
 * Websites lists link here with ?target=funnel|website; "Edit with AI" on a funnel step or a website with ?page=<id>
 * (a build about that page, or about the whole website from its home page), listing earlier builds about it.
 */
export default async function BuildsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ target?: string; page?: string }> }) {
  const { subAccountId } = await params;
  const query = await searchParams;
  await requireModule(subAccountId, "funnels");
  const subject = query.page && UUID.test(query.page) ? await asUser((tx) => buildSubjectForPage(tx, subAccountId, query.page!)) : null;
  const focus = query.target === "funnel" || query.target === "website" ? query.target : null;
  const builds = await asUser((tx) => listBuildSessions(tx, subAccountId, { limit: 50, targetId: subject?.id }));
  const what = subject ? (subject.kind === "website" ? "website" : "page") : focus;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={subject ? `Edit “${subject.name}” with AI` : focus === "funnel" ? "Build a funnel with AI" : focus === "website" ? "Build a website with AI" : "Build with AI"}
        description={
          subject
            ? `Say what to change on this ${what}. The AI edits the drafts with your account's AI key while you watch the preview; nothing goes live until you publish.`
            : "Describe a funnel, website or page. The AI builds it with your account's AI key while you watch the preview: pages, forms, calendars and products, all as drafts until you publish."
        }
      />
      <StartBuild subAccountId={subAccountId} focus={focus} subject={subject} />
      {builds.length ? (
        <div className="mt-8">
          <h2 className="mb-2 text-sm font-semibold">{subject ? `Earlier builds of this ${what}` : "Earlier builds"}</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {builds.map((b) => (
              <li key={b.id}>
                <Link href={`/s/${subAccountId}/build/${b.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-muted">
                  <Sparkles className="size-4 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1 truncate text-sm">{b.title}</span>
                  {b.targetKind ? <Badge>{b.targetKind}</Badge> : null}
                  {b.version ? <span className="text-xs text-muted">v{b.version}</span> : null}
                  <span className="text-xs text-muted">
                    {b.updatedAt.toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                    })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
