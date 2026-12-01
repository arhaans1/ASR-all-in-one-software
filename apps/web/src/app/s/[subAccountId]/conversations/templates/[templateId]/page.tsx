import { canManage, getTemplate } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";
import { TemplateEditor } from "./editor";

export const metadata = { title: "WhatsApp template" };

export default async function TemplatePage({ params }: { params: Promise<{ subAccountId: string; templateId: string }> }) {
  const { subAccountId, templateId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  const isNew = templateId === "new";
  if (!isNew && !/^[0-9a-f-]{36}$/i.test(templateId)) notFound();
  const t = isNew ? null : await asUser((tx) => getTemplate(tx, subAccountId, templateId));
  if (!isNew && !t) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/conversations/templates`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> WhatsApp templates
      </Link>
      <TemplateEditor
        subAccountId={subAccountId}
        canEdit={canManage(ctx.level)}
        template={
          t
            ? { id: t.id, status: t.status, rejectionReason: t.rejectionReason, name: t.name, language: t.language, category: t.category as "UTILITY", headerText: t.headerText ?? "", headerExample: t.headerExample ?? "", body: t.body, bodyExamples: t.bodyExamples, footer: t.footer ?? "", buttons: t.buttons as never }
            : null
        }
      />
    </>
  );
}
