import { emptyEmailDesign, getEmailTemplate, STARTER_EMAIL_TEMPLATES } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { asUser } from "@/lib/session";
import { requireEmailSender } from "../access";
import { TemplateEditor } from "./template-editor";

export const metadata = { title: "Email template" };

export default async function EmailTemplatePage({ params, searchParams }: { params: Promise<{ subAccountId: string; templateId: string }>; searchParams: Promise<{ starter?: string }> }) {
  const { subAccountId, templateId } = await params;
  const { canEdit } = await requireEmailSender(subAccountId);
  const back = <Link href={`/s/${subAccountId}/broadcasts/templates`} className="hover:underline">Email templates</Link>;
  if (templateId === "new") {
    if (!canEdit) notFound();
    const key = (await searchParams).starter;
    const starter = STARTER_EMAIL_TEMPLATES.find((s) => s.key === key);
    return (
      <>
        <PageHeader eyebrow={back} title="New email template" />
        <TemplateEditor subAccountId={subAccountId} canEdit initial={{ id: null, name: starter?.name ?? "", subject: starter?.subject ?? "", design: starter?.design ?? emptyEmailDesign() }} />
      </>
    );
  }
  const t = await asUser((tx) => getEmailTemplate(tx, subAccountId, templateId));
  if (!t) notFound();
  return (
    <>
      <PageHeader eyebrow={back} title={t.name} />
      <TemplateEditor subAccountId={subAccountId} canEdit={canEdit} initial={{ id: t.id, name: t.name, subject: t.subject, design: t.design }} />
    </>
  );
}
