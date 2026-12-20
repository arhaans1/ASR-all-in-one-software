import { contentToText, getStudioItem, listCalendars, listCourses, listForms, listProducts, listStudioVersions, canManage, visibleModules } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { DeleteDraft } from "./delete-draft";
import { StudioItemView } from "./item-view";
import { NurtureAutomations } from "./nurture-automations";
import { Versions } from "./versions";

export const metadata = { title: "Project Studio" };

export default async function StudioItemPage({ params }: { params: Promise<{ subAccountId: string; itemId: string }> }) {
  const { subAccountId, itemId } = await params;
  const ctx = await requireModule(subAccountId, "project_studio");
  if (!/^[0-9a-f-]{36}$/i.test(itemId)) notFound();
  const [data, versions] = await asUser(async (tx) => [await getStudioItem(tx, subAccountId, itemId), await listStudioVersions(tx, itemId)] as const);
  if (!data) notFound();
  const has = (k: string) => ctx.level === "platform_admin" || ctx.permissions.includes(`project_studio.${k}`);
  // Nurture documents: "Create draft automations" for people who can use Automations here.
  const automations = data.item.itemType === "nurture_sequence" && canManage(ctx.level) && visibleModules(ctx.level, ctx.modules).some((m) => m.key === "automations");
  const pick = automations
    ? await asUser(async (tx) => ({
        forms: (await listForms(tx, subAccountId)).map((f) => ({ id: f.id, name: f.name })),
        products: (await listProducts(tx, subAccountId)).map((x) => ({ id: x.id, name: x.name })),
        courses: (await listCourses(tx, subAccountId)).map((x) => ({ id: x.id, name: x.title })),
        calendars: (await listCalendars(tx, subAccountId)).map((x) => ({ id: x.id, name: x.name })),
      }))
    : null;
  return (
    <>
      <Link href={`/s/${subAccountId}/project-studio`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Project Studio</Link>
      <PageHeader title={data.item.title} description={ctx.subAccount.name} actions={has("edit") ? <DeleteDraft subAccountId={subAccountId} itemId={itemId} title={data.item.title} reviewed={!!data.current} /> : null} />
      <StudioItemView
        subAccountId={subAccountId}
        itemId={itemId}
        title={data.item.title}
        status={data.item.status}
        draftText={contentToText(data.item.content)}
        review={data.current ? { id: data.current.id, status: data.current.status, content: data.current.content, message: data.current.message, decidedByGuest: data.current.decidedByGuest, decisionNote: data.current.decisionNote } : null}
        reviewText={data.current ? contentToText(data.current.content) : ""}
        notes={data.comments.map((c) => ({ ...c, at: c.at.toISOString() }))}
        timeZone={ctx.subAccount.timezone}
        links={data.links.map((l) => ({ id: l.id, expiresAt: l.expiresAt.toISOString(), revoked: !!l.revokedAt, hasPassword: l.hasPassword, older: l.older, lastUsedAt: l.lastUsedAt?.toISOString() ?? null }))}
        can={{ edit: has("edit"), send: has("send_for_review"), comment: has("comment"), approve: has("approve"), editCopy: has("edit_copy") || has("edit") }}
      />
      {pick ? <NurtureAutomations subAccountId={subAccountId} itemId={itemId} {...pick} /> : null}
      <Versions subAccountId={subAccountId} itemId={itemId} versions={versions.map((v) => ({ ...v, created_at: String(v.created_at) }))} canRestore={has("edit")} timeZone={ctx.subAccount.timezone} />
    </>
  );
}
