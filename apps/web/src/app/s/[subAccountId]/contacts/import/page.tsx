import { canManage, fieldSections, listCustomFieldGroups, listCustomFields } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { normalizePhonesAction } from "../actions";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { ImportWizard } from "./import-wizard";

export const metadata = { title: "Import contacts" };

export default async function ImportPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  // Fields in group order, named with their group; read-only (tracking) fields aren't imported.
  const fields = await asUser(async (tx) => {
    const [defs, groups] = await Promise.all([listCustomFields(tx, subAccountId), listCustomFieldGroups(tx, subAccountId)]);
    return fieldSections(defs, groups).flatMap((s) => s.fields.filter((f) => !f.readOnly).map((f) => ({ key: f.key, label: f.label, group: s.group?.name ?? null })));
  });
  return (
    <div className="max-w-3xl">
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader title="Import contacts" description={`Bring contacts into ${ctx.subAccount.name} from a spreadsheet.`} />
      <ImportWizard subAccountId={subAccountId} customFields={fields} />
      {canManage(ctx.level) ? (
        <Card className="mt-8">
          <CardHeader title="Fix phone number formats" description="Numbers saved without a country code (like 98765 43210) are changed to +91 98765 43210 so WhatsApp works. Numbers that already start with + keep their digits; only spaces and dashes are removed." />
          <CardBody className="flex flex-wrap gap-2">
            <ActionForm action={normalizePhonesAction.bind(null, subAccountId)}>
              <input type="hidden" name="mode" value="check" />
              <SubmitButton variant="secondary">Check first</SubmitButton>
            </ActionForm>
            <ActionForm action={normalizePhonesAction.bind(null, subAccountId)}>
              <input type="hidden" name="mode" value="apply" />
              <SubmitButton>Fix numbers</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
