import { formatMoney, getPlatformTaxProfile, isPlatformOwner, listAllAgencyInvoices, stateName } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { homeSections } from "@/components/shell/home-sections";
import { Badge, Card, CardBody, CardHeader, Field, formatDate, Label, PageHeader, table, Textarea } from "@/components/ui";
import { asSuperAdmin } from "@/lib/session";
import { savePlatformTaxAction } from "../actions";

export const metadata = { title: "ASR GST invoices" };

/** The platform owner's GST details for invoices to agencies, and every invoice issued so far. */
export default async function PlatformGstPage() {
  const data = await asSuperAdmin(async (tx) => {
    if (!(await isPlatformOwner(tx))) return null;
    const [profile, invoices] = await Promise.all([getPlatformTaxProfile(tx), listAllAgencyInvoices(tx)]);
    return { profile, invoices };
  });
  if (!data) notFound();
  const { profile, invoices } = data;

  return (
    <AppShell sections={homeSections(true)} current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <Link href="/admin" className="mb-4 inline-block text-sm text-muted hover:underline">← All agencies</Link>
      <PageHeader title="GST invoices to agencies" description="ASR issues a tax invoice for every plan payment, billed to the agency with the state and GSTIN it gave at checkout." />
      <Card className="mb-6 max-w-3xl">
        <CardHeader
          title="ASR's GST details"
          description="The seller on every invoice. Invoices are issued only once GSTIN, legal name and address are filled in."
          actions={profile.complete ? <Badge tone="success">Invoices on</Badge> : <Badge tone="warning">Invoices off</Badge>}
        />
        <CardBody>
          <ActionForm action={savePlatformTaxAction} className="space-y-4" successMessage="Saved.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="GSTIN" name="gstin" defaultValue={profile.gstin ?? ""} maxLength={15} hint={profile.gstin ? stateName(profile.gstin.slice(0, 2)) : "15 characters"} autoComplete="off" />
              <Field label="Legal name" name="legalName" defaultValue={profile.legalName ?? ""} maxLength={200} />
            </div>
            <div>
              <Label htmlFor="asr-address">Registered address</Label>
              <Textarea id="asr-address" name="address" defaultValue={profile.address ?? ""} rows={3} maxLength={500} />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="SAC" name="hsnSac" defaultValue={profile.hsnSac ?? ""} pattern="[0-9]{4,8}" hint="for the plan" />
              <Field label="GST rate (%)" name="gstRate" type="number" min={1} max={40} defaultValue={profile.gstRate} required />
              <Field label="Invoice prefix" name="invoicePrefix" defaultValue={profile.invoicePrefix} required maxLength={3} pattern="[A-Za-z0-9]{1,3}" hint={`next: ${profile.nextNumber}`} />
            </div>
            <p className="text-xs text-muted">
              Plan prices charged by Razorpay or Stripe are treated as GST-inclusive. Agencies in your state get CGST + SGST, others IGST. Only INR payments get a GST invoice.
            </p>
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>

      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Invoice</th>
              <th className={table.th}>Date</th>
              <th className={table.th}>Agency</th>
              <th className={table.th}>GSTIN</th>
              <th className={table.th}>Place of supply</th>
              <th className={`${table.th} text-right`}>Taxable</th>
              <th className={`${table.th} text-right`}>GST</th>
              <th className={`${table.th} text-right`}>Total</th>
            </tr>
          </thead>
          <tbody>
            {invoices.length === 0 ? (
              <tr className={table.row}>
                <td className={`${table.td} text-muted`} colSpan={8}>No invoices yet.</td>
              </tr>
            ) : (
              invoices.map((i) => (
                <tr key={i.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/admin/gst/${i.id}`} className="font-medium text-ink hover:underline">{i.number}</Link>
                  </td>
                  <td className={`${table.td} text-muted`}>{formatDate(i.issuedAt)}</td>
                  <td className={table.td}>{i.buyer.name ?? i.agencyName}</td>
                  <td className={table.td}>{i.buyer.gstin ?? "—"}</td>
                  <td className={table.td}>{stateName(i.placeOfSupply)}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{formatMoney(i.taxable, "INR")}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{formatMoney(i.cgst + i.sgst + i.igst, "INR")}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{formatMoney(i.total, "INR")}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
