import { getKbArticle } from "@asr/core";
import { notFound, redirect } from "next/navigation";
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
  const ctx = await requireSubAccount(subAccountId);
  const article = await load();
  if (!article || article.audience === "admin") notFound();
  // Agency guides aren't for client accounts (and name things a client shouldn't see). The agency's own team is sent to
  // the same guide in the agency's help; everyone else gets "not found", as if it didn't exist.
  if (article.audience !== "account") {
    if (ctx.agencyMember) redirect(`/agency/${ctx.agency.id}/help/${article.slug}`);
    notFound();
  }
  return <HelpArticle article={article} base={`/s/${subAccountId}/help`} />;
}
