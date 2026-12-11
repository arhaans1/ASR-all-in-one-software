import { ChevronRight, CircleHelp } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Set-up instructions folded behind one line ("How to get a token"), opened in place as numbered steps, so a form
 * shows its fields first and the explainer only when someone asks for it.
 */
export function SetupSteps({ title, steps, footer }: { title: string; steps: ReactNode[]; footer?: ReactNode }) {
  return (
    <details className="group rounded-lg border border-line bg-surface-muted/50 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-ink [&::-webkit-details-marker]:hidden">
        <CircleHelp className="size-4 text-brand" aria-hidden />
        <span className="flex-1 font-medium">{title}</span>
        <ChevronRight className="size-4 text-muted transition group-open:rotate-90" aria-hidden />
      </summary>
      <div className="border-t border-line px-3 py-3">
        <ol className="space-y-2">
          {steps.map((step, i) => (
            <li key={i} className="flex gap-3">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand/10 text-[11px] font-semibold text-brand">{i + 1}</span>
              <span className="text-muted">{step}</span>
            </li>
          ))}
        </ol>
        {footer ? <p className="mt-3 text-xs text-muted">{footer}</p> : null}
      </div>
    </details>
  );
}
