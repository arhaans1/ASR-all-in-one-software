"use client";

import "@/components/docs/doc-prose.css";
import type { LibraryFile } from "@asr/core/library-client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import { openInDocsAction, previewDocxAction } from "@/app/library-docx-actions";

/**
 * Word files in the Library (docs/ONBOARDING-REVAMP.md §4 "Word files"). The file is converted on the server (the
 * converters never load with the Library page); this only shows the sanitized HTML it sends back.
 */

type Preview = { id: string; html?: string; error?: string };

/** The formatted preview of a .docx file, or why it can't be shown (the dialog's Download stays below it). */
export function DocxPreview({ subAccountId, item }: { subAccountId: string; item: LibraryFile }) {
  const [state, setState] = useState<Preview>({ id: "" });
  useEffect(() => {
    let live = true;
    void previewDocxAction(subAccountId, item.id)
      .catch(() => ({ error: "This Word file couldn't be shown here." }))
      .then((res) => {
        if (!live) return;
        setState("error" in res ? { id: item.id, error: res.error } : { id: item.id, html: res.data.html });
      });
    return () => {
      live = false;
    };
  }, [item.id, subAccountId]);
  const mine = state.id === item.id ? state : null;
  // Links in the file open in a new tab, not inside the dialog.
  const openLink = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a[href]");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^(https?:|mailto:|tel:)/i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
  };
  if (!mine) return <p className="p-8 text-center text-sm text-muted">Loading preview…</p>;
  if (mine.error || mine.html === undefined) {
    return (
      <p role="alert" className="max-w-md p-8 text-center text-sm text-muted">
        {mine.error ?? "This Word file couldn't be shown here."} Download it to open it in Word.
      </p>
    );
  }
  return (
    <div className="h-[70vh] w-full overflow-auto p-3 sm:p-6" data-testid="docx-preview">
      <article className="doc-page mx-auto max-w-3xl px-6 py-8 text-left sm:px-12">
        {mine.html.trim() ? (
          // Sanitized on the server (@asr/core doc-format, sanitizeDocHtml) like every stored doc.
          <div className="doc-prose" onClick={openLink} dangerouslySetInnerHTML={{ __html: mine.html }} />
        ) : (
          <p className="text-sm text-muted">This Word file is empty.</p>
        )}
      </article>
    </div>
  );
}

/**
 * "Open in Docs": makes an editable doc of the Word file in the same folder, then opens it. One at a time; a toast says
 * it's working (the conversion takes a few seconds), and why if it was refused.
 */
export function useOpenInDocs(subAccountId: string) {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const busy = useRef(false);
  const open = useCallback(
    async (item: LibraryFile) => {
      if (busy.current) return;
      busy.current = true;
      setOpening(item.id);
      const t = toast.loading(`Opening ${item.name} in Docs…`);
      const res = await openInDocsAction(subAccountId, item.id).catch(() => ({ error: "Couldn't open it in Docs. Please try again." }));
      if ("error" in res) {
        toast.error(res.error, { id: t });
        busy.current = false;
        setOpening(null);
        return;
      }
      toast.success("Opened in Docs", { id: t });
      // Stays "opening" until the doc's page replaces this one.
      router.push(res.data.url);
    },
    [router, subAccountId],
  );
  return { opening, open };
}
