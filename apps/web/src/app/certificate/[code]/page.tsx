import { formatCertificateCode, getCertificate } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PrintButton } from "@/components/invoice/print-button";
import { requestOrigin } from "@/lib/actions";

export const dynamic = "force-dynamic";

const load = cache((code: string) => withAnon(getDatabase(), (tx) => getCertificate(tx, decodeURIComponent(code))));
const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "Asia/Kolkata" });

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const cert = await load((await params).code);
  return { title: { absolute: cert ? `${cert.name}: ${cert.course_title}` : "Certificate" }, robots: { index: false } };
}

/** A certificate of completion (docs/COURSES.md "Certificates"): public, so anyone with the link can check it. */
export default async function CertificatePage({ params }: { params: Promise<{ code: string }> }) {
  const cert = await load((await params).code);
  if (!cert) notFound();
  const color = cert.color && /^#[0-9a-f]{6}$/i.test(cert.color) ? cert.color : "#4f46e5";
  const code = formatCertificateCode(cert.code);
  const issued = new Date(cert.issued_at);
  // LinkedIn's issue month and year: the same India date the certificate shows (the server runs in UTC).
  const [issueYear, issueMonth] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric" }).format(issued).split("-");
  const url = `${await requestOrigin()}/certificate/${code}`;
  const linkedIn = new URL("https://www.linkedin.com/profile/add");
  for (const [k, v] of Object.entries({
    startTask: "CERTIFICATION_NAME",
    name: cert.course_title,
    organizationName: cert.business_name,
    issueYear: issueYear!,
    issueMonth: String(Number(issueMonth)),
    certUrl: url,
    certId: code,
  }))
    linkedIn.searchParams.set(k, v);

  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-8 text-[#14141a] print:bg-white print:p-0">
      <style>{"@page { size: A4 landscape; margin: 0 } @media print { html, body { background: #fff } }"}</style>
      <div className="mx-auto mb-4 flex max-w-4xl flex-wrap items-center justify-end gap-2 print:hidden">
        <a href={linkedIn.toString()} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-black/10 bg-white px-4 py-2 text-sm font-medium">
          Add to LinkedIn
        </a>
        <PrintButton />
      </div>
      <article
        className="mx-auto aspect-[1.414] w-full max-w-4xl bg-white p-3 shadow-sm ring-1 ring-black/5 print:h-screen print:max-w-none print:shadow-none print:ring-0"
        aria-label={`Certificate of completion for ${cert.name}`}
      >
        <div className="flex h-full flex-col items-center justify-between border-4 border-double px-6 py-8 text-center sm:px-12 sm:py-12" style={{ borderColor: color }}>
          <div className="flex flex-col items-center gap-3">
            {cert.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={cert.logo_url} alt="" className="h-10 w-auto max-w-[200px] object-contain sm:h-12" />
            ) : null}
            <p className="text-sm font-semibold tracking-wide sm:text-base">{cert.business_name}</p>
          </div>
          <div className="space-y-2 sm:space-y-4">
            <p className="text-xs font-semibold tracking-[0.3em] uppercase sm:text-sm" style={{ color }}>Certificate of completion</p>
            <p className="text-sm text-black/60 sm:text-base">This certifies that</p>
            <h1 className="font-serif text-3xl font-bold sm:text-5xl">{cert.name}</h1>
            <p className="text-sm text-black/60 sm:text-base">has completed</p>
            <p className="text-lg font-semibold sm:text-2xl">{cert.course_title}</p>
          </div>
          <div className="grid w-full grid-cols-2 items-end gap-6 text-xs sm:text-sm">
            <div className="text-left">
              <p className="font-medium">{DATE.format(issued)}</p>
              <p className="border-t border-black/20 pt-1 text-black/55">Date</p>
            </div>
            <div className="text-right">
              <p className="font-medium">{cert.signer ?? cert.business_name}</p>
              <p className="border-t border-black/20 pt-1 text-black/55">Signed</p>
            </div>
          </div>
          <p className="text-[10px] text-black/45 sm:text-xs">Certificate {code} · Check it at {url}</p>
        </div>
      </article>
    </main>
  );
}
