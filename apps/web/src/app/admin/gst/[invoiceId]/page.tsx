import { getAgencyInvoice, isPlatformOwner } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { InvoiceView } from "@/components/invoice/invoice-view";
import { AppShell } from "@/components/shell/app-shell";
import { asUser, requireSuperAdmin } from "@/lib/session";

export const metadata = { title: "Invoice" };

export default async function PlatformInvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  await requireSuperAdmin();
  const invoice = await asUser(async (tx) => ((await isPlatformOwner(tx)) ? getAgencyInvoice(tx, invoiceId) : null));
  if (!invoice) notFound();
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <Link href="/admin/gst" className="mb-4 inline-block text-sm text-muted hover:underline print:hidden">← GST invoices</Link>
      <div className="overflow-hidden rounded-2xl ring-1 ring-black/5">
        <InvoiceView invoice={invoice} />
      </div>
    </AppShell>
  );
}
