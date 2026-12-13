import { listBuildSessions } from "@asr/core";
import { Sparkles } from "lucide-react";
import Link from "next/link";
import { Badge, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { StartBuild } from "./start-build";

export const metadata = { title: "Build with AI" };

/** Build with AI (docs/AI-BUILDER.md): start a build, or open one of the account's earlier builds. */
export default async function BuildsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "funnels");
  const builds = await asUser((tx) => listBuildSessions(tx, subAccountId, { limit: 50 }));
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Build with AI"
        description="Describe a funnel, website or page. The AI builds it with your account's AI key while you watch the preview: pages, forms, calendars and products, all as drafts until you publish."
      />
      <StartBuild subAccountId={subAccountId} />
      {builds.length ? (
        <div className="mt-8">
          <h2 className="mb-2 text-sm font-semibold">Earlier builds</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {builds.map((b) => (
              <li key={b.id}>
                <Link href={`/s/${subAccountId}/build/${b.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-muted">
                  <Sparkles className="size-4 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1 truncate text-sm">{b.title}</span>
                  {b.targetKind ? <Badge>{b.targetKind}</Badge> : null}
                  {b.version ? <span className="text-xs text-muted">v{b.version}</span> : null}
                  <span className="text-xs text-muted">{b.updatedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
