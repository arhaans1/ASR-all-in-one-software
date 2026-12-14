import { getKbArticle, BUILT_IN_KB_ID_PREFIX } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { HelpArticle } from "@/components/help/help-center";
import { AppShell } from "@/components/shell/app-shell";
import { buttonClass } from "@/components/ui/button";
import { asSupportStaff } from "@/lib/session";

export const metadata = { title: "Help" };

export default async function AdminHelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const article = await asSupportStaff((tx) => getKbArticle(tx, slug));
  if (!article) notFound();
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <HelpArticle
        article={article}
        base="/admin/help/a"
        back="/admin/help"
        actions={
          // A built-in guide shown before "Update built-in articles" has been run can't be edited yet.
          article.id.startsWith(BUILT_IN_KB_ID_PREFIX) ? (
            <span className="text-sm text-muted">Built-in guide · run &quot;Update built-in articles&quot; on Help articles to edit it</span>
          ) : (
            <Link href={`/admin/help/${article.id}`} className={buttonClass("secondary")}>
              Edit
            </Link>
          )
        }
      />
    </AppShell>
  );
}
