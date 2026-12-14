import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui/cn";

const TABS = [
  ["", "Build"],
  ["/submissions", "Submissions"],
  ["/analytics", "Analytics"],
] as const;

/** The form's three views (builder, submissions, analytics), the same strip on each. */
export function FormTabs({ subAccountId, formId, current }: { subAccountId: string; formId: string; current: "" | "/submissions" | "/analytics" }) {
  return (
    <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Form sections">
      {TABS.map(([path, label]) => (
        <Link
          key={label}
          href={`/s/${subAccountId}/forms/${formId}${path}`}
          aria-current={current === path ? "page" : undefined}
          className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", current === path ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
