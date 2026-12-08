import { calendarChoices, canManage, courseChoices, formChoices, listScoreRules, listTags, listTriggerLinks, oneByOne, pageChoices, productChoices, webinarChoices } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { ButtonLink, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { ScoreRules } from "./score-rules";

export const metadata = { title: "Lead scoring" };

/**
 * docs/CONTACTS.md "Scoring rules": "when a contact does X, add / take away N points". Each rule is an automation in
 * the "Lead scoring" folder; this page is the quick way to set them up.
 */
export default async function LeadScoringPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "automations");
  const [{ rules, other }, forms, calendars, products, pages, links, webinars, courses, tags] = await asUser((tx) =>
    oneByOne(
      () => listScoreRules(tx, subAccountId),
      () => formChoices(tx, subAccountId).catch(() => []),
      () => calendarChoices(tx, subAccountId).catch(() => []),
      () => productChoices(tx, subAccountId).catch(() => []),
      () => pageChoices(tx, subAccountId).catch(() => []),
      () => listTriggerLinks(tx, subAccountId).catch(() => []),
      () => webinarChoices(tx, subAccountId).catch(() => []),
      () => courseChoices(tx, subAccountId).catch(() => []),
      () => listTags(tx, subAccountId).catch(() => []),
    ),
  );
  const opt = (id: string, name: string) => ({ id, name });
  return (
    <>
      <PageHeader
        title="Lead scoring"
        description="Points for what contacts do: a form, a booking, a payment, an email opened. Each rule is an automation in the “Lead scoring” folder."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/automations`} variant="ghost">
              <ArrowLeft /> Automations
            </ButtonLink>
          </>
        }
      />
      <ScoreRules
        subAccountId={subAccountId}
        canEdit={canManage(ctx.level)}
        rules={rules}
        other={other}
        refs={{
          form: forms.map((f) => opt(f.id, f.name)),
          calendar: calendars.map((c) => opt(c.id, c.name)),
          product: products.map((p) => opt(p.id, p.name)),
          page: pages.map((p) => opt(p.id, `${p.title || "Untitled"} (/${p.slug})`)),
          link: links.map((l) => opt(l.id, l.name)),
          webinar: webinars.map((w) => opt(w.id, w.title)),
          course: courses.map((c) => opt(c.id, c.title)),
          tag: tags.map((t) => opt(t.tag, t.tag)),
        }}
      />
    </>
  );
}
