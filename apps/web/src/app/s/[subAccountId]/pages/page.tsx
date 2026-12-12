import { canManage, getAiConnection, listPages } from "@asr/core";
import { Activity, ExternalLink, FileText, Globe, KeyRound } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { QrButton } from "@/components/qr-code";
import { Badge, ButtonLink, EmptyState, formatDate, Input, Label, PageHeader, table, Textarea } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { createHtmlPageAction, createPageAction } from "./actions";
import { NewPageFields } from "./new-page-fields";

export const metadata = { title: "Pages" };

export default async function PagesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  const { list, ai } = await asUser(async (tx) => ({
    list: await listPages(tx, subAccountId),
    // The account's AI connection (Settings → AI): its own key, else its agency's. Admins only.
    ai: canManage(ctx.level) ? await getAiConnection(tx, subAccountId) : null,
  }));
  const origin = await requestOrigin();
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
        title="Pages"
        description="Landing pages and websites. Write them with AI, then click any text to edit it."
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
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Page</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Last edited</th>
                <th className={`${table.th} text-right`}>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/pages/${p.id}`} className="font-medium text-ink hover:underline">
                      {p.title}
                    </Link>
                    <div className="text-xs text-muted">/{p.slug}{p.isHtml ? " · HTML" : ""}</div>
                  </td>
                  <td className={table.td}>
                    {p.publishedAt ? (
                      <Badge tone={p.hasUnpublishedChanges ? "warning" : "success"}>{p.hasUnpublishedChanges ? "Live · unpublished edits" : "Live"}</Badge>
                    ) : (
                      <Badge>Draft</Badge>
                    )}
                  </td>
                  <td className={`${table.td} text-muted`}>{formatDate(p.updatedAt)}</td>
                  <td className={`${table.td} text-right`}>
                    {p.publishedAt ? (
                      <span className="inline-flex items-center gap-3 text-sm">
                        <QrButton url={`${origin}/p/${subAccountId}/${p.slug}`} name={p.title} iconOnly />
                        <a href={`/p/${subAccountId}/${p.slug}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                          View <ExternalLink className="size-3.5" />
                        </a>
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
