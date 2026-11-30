import { listCustomFields } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { ImportWizard } from "./import-wizard";

export const metadata = { title: "Import contacts" };

export default async function ImportPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const fields = await asUser((tx) => listCustomFields(tx, subAccountId));
  return (
    <div className="max-w-3xl">
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader title="Import contacts" description={`Bring contacts into ${ctx.subAccount.name} from a spreadsheet.`} />
      <ImportWizard subAccountId={subAccountId} customFields={fields.map((f) => ({ key: f.key, label: f.label }))} />
    </div>
  );
}
