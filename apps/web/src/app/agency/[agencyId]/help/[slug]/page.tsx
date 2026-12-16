import { getKbArticle } from "@asr/core";
import { notFound } from "next/navigation";
import { HelpArticle } from "@/components/help/help-center";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const article = await asUser((tx) => getKbArticle(tx, slug)).catch(() => null);
  return { title: article ? `${article.title} · Help` : "Help" };
}

export default async function AgencyHelpArticlePage({ params }: { params: Promise<{ agencyId: string; slug: string }> }) {
  const { agencyId, slug } = await params;
  const load = startLoading(asUser((tx) => getKbArticle(tx, slug)));
  await requireAgencySection(agencyId, "help");
  const article = await load();
  if (!article || article.audience === "admin") notFound();
  return <HelpArticle article={article} base={`/agency/${agencyId}/help`} />;
}
