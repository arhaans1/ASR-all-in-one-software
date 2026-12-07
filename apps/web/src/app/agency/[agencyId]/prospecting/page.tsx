import { auditGrade, listProspectAudits } from "@asr/core";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, EmptyState, Field, PageHeader, formatDate, table } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { deleteProspectAuditAction, runProspectAuditAction } from "./actions";

export const metadata = { title: "Prospecting" };
/** Reading a slow website can take a while. */
export const maxDuration = 60;

const tone = (score: number): "success" | "warning" | "danger" => (score >= 80 ? "success" : score >= 50 ? "warning" : "danger");

/**
 * Prospecting (docs/PROSPECTING.md; GoHighLevel's prospecting tool): audit a business's website and hand them a report
 * of what the agency can fix. Audits are shared with the agency's team.
 */
export default async function ProspectingPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  const audits = await asUser((tx) => listProspectAudits(tx, agencyId));
  const admin = ctx.permissions.includes("team.manage");
  const dialog = (
    <FormDialog trigger="New audit" title="Audit a website" description="We read the site's home page and score how well it gets found on Google, turns visitors into leads, tracks ads and earns trust." action={runProspectAuditAction.bind(null, agencyId)} submitLabel="Run audit">
      <div className="space-y-4">
        <Field label="Business name" name="businessName" required maxLength={120} placeholder="Green Leaf Yoga Studio" />
        <Field label="Website" name="url" required maxLength={2000} placeholder="greenleafyoga.in" inputMode="url" hint="Public websites only" />
      </div>
    </FormDialog>
  );
  return (
    <>
      <PageHeader title="Prospecting" description="Audit a business's website and share a report of what you can fix for them." actions={dialog} />
      {audits.length === 0 ? (
        <EmptyState title="No audits yet">Run an audit on a prospect's website, then print the report or save it as a PDF to send them.</EmptyState>
      ) : (
        <Card className="overflow-x-auto" data-prospect-list="">
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Business</th>
                <th className={table.th}>Website</th>
                <th className={`${table.th} text-right`}>Score</th>
                <th className={table.th}>Run on</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id} className={table.row} data-audit={a.businessName}>
                  <td className={table.td}>
                    <Link href={`/agency/${agencyId}/prospecting/${a.id}`} className="font-medium text-ink hover:underline">{a.businessName}</Link>
                  </td>
                  <td className={`${table.td} max-w-xs truncate text-muted`} title={a.finalUrl}>{a.finalUrl.replace(/^https:\/\//, "").replace(/\/$/, "")}</td>
                  <td className={`${table.td} text-right`}>
                    <Badge tone={tone(a.score)}>{a.score} · {auditGrade(a.score)}</Badge>
                  </td>
                  <td className={`${table.td} text-muted`}>{formatDate(a.createdAt)}</td>
                  <td className={`${table.td} text-right`}>
                    {a.createdBy === ctx.userId || admin ? (
                      <ActionForm action={deleteProspectAuditAction.bind(null, agencyId, a.id)} successMessage="Audit deleted">
                        <SubmitButton size="sm" variant="ghost" className="text-danger" confirm={`Delete the audit of ${a.businessName}?`} aria-label={`Delete the audit of ${a.businessName}`}>
                          Delete
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
