"use client";

import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";

/**
 * A small live picture of a page (its draft, through the signed-in preview route), for funnel and website lists and the
 * step panel. The page is drawn at desktop width in an iframe and scaled down; it only loads once it scrolls into view,
 * can't be clicked or focused, and is never shown to visitors.
 */
export function PageThumb({ subAccountId, pageId, title, className, width = 1280, html = false }: { subAccountId: string; pageId: string | null; title: string; className?: string; width?: number; /** Website (HTML) pages preview only through signed links: a plain tile. */ html?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setScale(el.clientWidth / width);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && (setVisible(true), io.disconnect()), { rootMargin: "200px" });
    io.observe(el);
    return () => (ro.disconnect(), io.disconnect());
  }, [width]);
  return (
    <div ref={box} className={cn("relative aspect-[16/10] overflow-hidden rounded-lg border border-line bg-surface-muted", className)} aria-hidden>
      {pageId && !html && visible && scale > 0 ? (
        <iframe
          src={`/preview/${subAccountId}/${pageId}?thumb=1`}
          title={`Preview of ${title}`}
          tabIndex={-1}
          loading="lazy"
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white"
          style={{ width, height: width * 0.625, transform: `scale(${scale})` }}
        />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-1 text-subtle">
          <FileText className="size-5" />
          {html ? <span className="text-[10px] font-medium tracking-wide uppercase">HTML</span> : null}
        </div>
      )}
    </div>
  );
}
