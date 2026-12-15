import type { ComparedSide, PageDiff, PageVersionKind } from "@asr/core";
import { X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Card, CardBody } from "@/components/ui";

const KIND_LABEL: Record<PageVersionKind | "draft" | "live", string> = { save: "Draft", publish: "Published", restore: "Before a restore", draft: "Current draft", live: "Live page" };

export const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

export function sideLabel(s: ComparedSide) {
  return s.kind === "draft" || s.kind === "live" ? KIND_LABEL[s.kind] : `${KIND_LABEL[s.kind]} · ${s.at ? when(s.at) : ""}`;
}

const quote = (t: string | undefined) => (t ? `“${t}”` : "(no words)");

/**
 * What changed between two versions of a page (docs/FUNNELS.md "Version history" → "What changed"): parts added,
 * removed, moved and changed, and the page's own settings.
 */
export function CompareView({ from, to, diff, closeHref }: { from: ComparedSide; to: ComparedSide; diff: PageDiff; closeHref: string }) {
  const rows: { key: string; tone: "success" | "danger" | "brand" | "neutral"; tag: string; label: string; detail?: string }[] = [];
  for (const p of diff.page) rows.push({ key: `page:${p}`, tone: "neutral", tag: "Page", label: p });
  for (const p of diff.added) rows.push({ key: `a:${p.id}`, tone: "success", tag: "Added", label: p.label, detail: p.text ? quote(p.text) : undefined });
  for (const p of diff.removed) rows.push({ key: `r:${p.id}`, tone: "danger", tag: "Removed", label: p.label, detail: p.text ? quote(p.text) : undefined });
  for (const p of diff.moved) rows.push({ key: `m:${p.id}`, tone: "brand", tag: "Moved", label: p.label, detail: `${p.text ? `${quote(p.text)}, ` : ""}${p.from === p.to ? `to another place in its ${p.to ?? "page"}` : `from ${p.from ?? "the top of the page"} to ${p.to ?? "the top of the page"}`}` });
  for (const p of diff.changed)
    rows.push({
      key: `c:${p.id}`,
      tone: "neutral",
      tag: "Changed",
      label: p.label,
      detail: `${p.keys.join(", ")}${p.before !== undefined ? ` · ${quote(p.before)} → ${quote(p.after)}` : p.text ? ` · ${quote(p.text)}` : ""}`,
    });
  return (
    <Card className="mb-4" data-testid="page-compare">
      <CardBody className="space-y-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-ink">What changed</h2>
            <p className="text-xs text-muted">
              From <span className="font-medium text-ink">{sideLabel(from)}</span> to <span className="font-medium text-ink">{sideLabel(to)}</span>
            </p>
          </div>
          <Link href={closeHref} aria-label="Close the comparison" className="rounded p-1 text-muted hover:text-ink">
            <X className="size-4" />
          </Link>
        </div>
        {diff.same ? (
          <p className="text-sm text-muted">No changes: the two versions are the same.</p>
        ) : diff.kind === "html" && diff.html ? (
          <p className="text-sm text-ink">
            {diff.page.includes("HTML") ? `The page's HTML changed (${diff.html.before.toLocaleString("en-IN")} → ${diff.html.after.toLocaleString("en-IN")} characters).` : "The HTML is the same."}
            {diff.page.filter((p) => p !== "HTML").length ? ` Also changed: ${diff.page.filter((p) => p !== "HTML").join(", ")}.` : ""}
          </p>
        ) : (
          <ul className="divide-y divide-line text-sm" data-testid="page-compare-rows">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-baseline gap-2 py-1.5">
                <Badge tone={r.tone}>{r.tag}</Badge>
                <span className="font-medium text-ink">{r.label}</span>
                {r.detail ? <span className="min-w-0 break-words text-xs text-muted">{r.detail}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
