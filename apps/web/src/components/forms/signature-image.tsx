import { SIGNATURE_HEIGHT, SIGNATURE_WIDTH, signaturePath } from "@asr/core/form-signature";

/** A stored drawn signature as an inline SVG (the path is checked: only M/L commands and numbers). */
export function SignatureImage({ value, className }: { value: string; className?: string }) {
  const d = signaturePath(value);
  if (!d) return <span className="text-muted">Signed</span>;
  return (
    <svg viewBox={`0 0 ${SIGNATURE_WIDTH} ${SIGNATURE_HEIGHT}`} role="img" aria-label="Drawn signature" className={className ?? "h-10 w-30 rounded border border-line bg-white"}>
      <path d={d} fill="none" stroke="#111827" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
