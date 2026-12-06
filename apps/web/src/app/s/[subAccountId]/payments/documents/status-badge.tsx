import { STATUS_LABEL, type DocumentStatus } from "@asr/core/document-math";
import { Badge } from "@/components/ui";

const TONE: Record<DocumentStatus, "neutral" | "brand" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  sent: "brand",
  viewed: "brand",
  accepted: "success",
  signed: "success",
  paid: "success",
  declined: "danger",
  void: "neutral",
};

export function StatusBadge({ status, paid, partlyPaid, overdue }: { status: string; paid?: boolean; partlyPaid?: boolean; overdue?: boolean }) {
  const s = status as DocumentStatus;
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={TONE[s] ?? "neutral"}>{STATUS_LABEL[s] ?? status}</Badge>
      {paid && s !== "paid" ? <Badge tone="success">Paid</Badge> : null}
      {!paid && partlyPaid && s !== "void" ? <Badge tone="warning">Part paid</Badge> : null}
      {!paid && overdue ? <Badge tone="danger">Overdue</Badge> : null}
    </span>
  );
}
