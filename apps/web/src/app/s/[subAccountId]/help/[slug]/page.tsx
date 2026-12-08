import { getKbArticle } from "@asr/core";
import { notFound } from "next/navigation";
import { HelpArticle } from "@/components/help/help-center";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const article = await asUser((tx) => getKbArticle(tx, slug)).catch(() => null);
  return { title: article ? `${article.title} · Help` : "Help" };
}

export default async function SubAccountHelpArticlePage({ params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const { subAccountId, slug } = await params;
  const load = startLoading(asUser((tx) => getKbArticle(tx, slug)));
  await requireSubAccount(subAccountId);
  const article = await load();
  if (!article || article.audience === "admin") notFound();
  return <HelpArticle article={article} base={`/s/${subAccountId}/help`} />;
}
