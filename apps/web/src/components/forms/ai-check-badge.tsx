import { AI_CHECK_LABELS } from "@asr/core/form-schema";
import { Badge } from "@/components/ui";

const TONES = { approved: "success", rejected: "danger", skipped: "neutral", pending: "neutral" } as const;

/** The AI answer check's verdict on a response (docs/FORMS.md "AI answer check"). */
export function AiCheckBadge({ status, className, title }: { status: string; className?: string; title?: string }) {
  return (
    <span title={title} className={className}>
      <Badge tone={TONES[status as keyof typeof TONES] ?? "neutral"}>{AI_CHECK_LABELS[status] ?? status}</Badge>
    </span>
  );
}
