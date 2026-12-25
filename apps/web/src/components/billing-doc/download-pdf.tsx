/** The document as a PDF file (docs/DOCUMENTS.md "PDF files"): `href` is the page's own /pdf address. */
export function DownloadPdfLink({ href }: { href: string }) {
  return (
    <a href={href} download className="rounded-lg border border-black/15 bg-white px-4 py-2 text-sm font-medium text-[#0b0b10] hover:bg-black/5">
      Download PDF
    </a>
  );
}
