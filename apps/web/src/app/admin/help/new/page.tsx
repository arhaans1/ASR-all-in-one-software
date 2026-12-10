import { AppShell } from "@/components/shell/app-shell";
import { Card, PageHeader } from "@/components/ui";
import { asSupportStaff } from "@/lib/session";
import { createKbArticleAction } from "../actions";
import { ArticleForm } from "../article-form";

export const metadata = { title: "New help article" };

export default async function NewKbArticlePage() {
  await asSupportStaff(async () => null);
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <PageHeader title="New help article" description="Drafts are visible to support staff only until you publish them." />
      <Card className="p-5">
        <ArticleForm action={createKbArticleAction} submit="Create article" />
      </Card>
    </AppShell>
  );
}
