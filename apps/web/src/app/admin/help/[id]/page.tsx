import { getKbArticleById } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, Card, PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asSupportStaff } from "@/lib/session";
import { deleteKbArticleAction, updateKbArticleAction } from "../actions";
import { ArticleForm } from "../article-form";

export const metadata = { title: "Edit help article" };

export default async function EditKbArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const article = await asSupportStaff((tx) => getKbArticleById(tx, id));
  if (!article) notFound();
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <nav className="mb-3 text-sm">
        <Link href="/admin/help" className="text-muted hover:underline">
          ← Help articles
        </Link>
      </nav>
      <PageHeader
        title={article.title}
        description={article.edited ? "Edited here: “Update built-in articles” leaves it as it is." : article.published ? "Published" : "Draft"}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!article.published ? <Badge>Draft</Badge> : null}
            <Link href={`/admin/help/a/${article.slug}`} className={buttonClass("secondary")}>
              View
            </Link>
            <ConfirmDialog trigger="Delete" triggerVariant="secondary" triggerSize="md" title="Delete this article?" description="It's removed for everyone. A built-in article comes back the next time built-in articles are updated." action={deleteKbArticleAction.bind(null, article.id)} confirmLabel="Delete" />
          </div>
        }
      />
      <Card className="p-5">
        <ArticleForm action={updateKbArticleAction.bind(null, article.id)} article={article} submit="Save" />
      </Card>
    </AppShell>
  );
}
