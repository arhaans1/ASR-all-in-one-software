import { getPublishedPage } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PageRenderer } from "@/components/page/page-renderer";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";

type Params = Promise<{ subAccountId: string; slug: string }>;

export const dynamic = "force-dynamic"; // booking slots must be fresh

// Read as an anonymous visitor: only published content is reachable.
const load = cache((subAccountId: string, slug: string) => withAnon(getDatabase(), (tx) => getPublishedPage(tx, subAccountId, slug)));

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  if (!page) return {};
  return {
    title: { absolute: page.content.seo.title || `${page.title} · ${page.businessName}` },
    description: page.content.seo.description || undefined,
    openGraph: { title: page.content.seo.title || page.title, description: page.content.seo.description || undefined },
  };
}

export default async function PublicPage({ params }: { params: Params }) {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  if (!page) notFound();
  const [forms, calendars] = await Promise.all([loadPageForms(subAccountId, page.content), loadPageCalendars(subAccountId, page.content)]);
  return <PageRenderer content={page.content} businessName={page.businessName} forms={forms} calendars={calendars} />;
}
