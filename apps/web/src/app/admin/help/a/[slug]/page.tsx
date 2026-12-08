import { getKbArticle } from "@asr/core";
import Link from "next/link";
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
          <Link href={`/admin/help/${article.id}`} className={buttonClass("secondary")}>
            Edit
          </Link>
        }
      />
    </AppShell>
  );
}
