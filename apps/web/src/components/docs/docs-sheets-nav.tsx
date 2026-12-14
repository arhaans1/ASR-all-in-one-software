import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui/cn";

/** Docs and Sheets share the Docs module (docs/SHEETS.md "Access"): a switch at the top of both lists. */
export function DocsSheetsNav({ subAccountId, current }: { subAccountId: string; current: "docs" | "sheets" }) {
  const item = (key: "docs" | "sheets", label: string) => (
    <Link
      href={`/s/${subAccountId}/${key}`}
      aria-current={current === key ? "page" : undefined}
      className={cn("rounded-md px-3 py-1 text-sm font-medium", current === key ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink")}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Docs and sheets" className="mb-4 inline-flex gap-1 rounded-lg bg-surface-muted p-1">
      {item("docs", "Docs")}
      {item("sheets", "Sheets")}
    </nav>
  );
}
