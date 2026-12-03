/**
 * Signature fields on forms (browser-safe). The visitor draws with a finger or mouse; we keep the
 * strokes as vector data in the response's answer, "signature:v1:" followed by an SVG path of
 * straight segments in a 600 x 200 box ("M12,40L15,42…M…"). No file is uploaded or stored.
 */
export const SIGNATURE_PREFIX = "signature:v1:";
export const SIGNATURE_WIDTH = 600;
export const SIGNATURE_HEIGHT = 200;
/** The whole answer stays under the 5000 characters an answer may have. */
export const SIGNATURE_MAX_LENGTH = 4800;

const PATH = /^(?:M\d{1,3},\d{1,3}(?:L\d{1,3},\d{1,3})*)+$/;

export const isSignatureValue = (v: unknown): v is string => typeof v === "string" && v.startsWith(SIGNATURE_PREFIX);

/** The path of a well-formed signature with at least a little drawing in it, else null. */
export function signaturePath(value: unknown): string | null {
  if (!isSignatureValue(value) || value.length > SIGNATURE_MAX_LENGTH) return null;
  const d = value.slice(SIGNATURE_PREFIX.length);
  if (!PATH.test(d)) return null;
  const nums = d.match(/\d+/g)!.map(Number);
  for (let i = 0; i < nums.length; i += 2) if (nums[i]! > SIGNATURE_WIDTH || nums[i + 1]! > SIGNATURE_HEIGHT) return null;
  // At least 3 points in all, so a single tap isn't a signature.
  return nums.length >= 6 ? d : null;
}

/**
 * Turns strokes (points already in the 600 x 200 box) into the stored value, dropping points closer
 * than `minStep` to the last one kept, and thinning further until it fits. Null if nothing is drawn.
 */
export function encodeSignature(strokes: { x: number; y: number }[][], minStep = 2): string | null {
  const clamp = (n: number, max: number) => Math.min(max, Math.max(0, Math.round(n)));
  for (let step = minStep; step <= 64; step *= 2) {
    let d = "";
    let points = 0;
    for (const s of strokes) {
      let last: { x: number; y: number } | null = null;
      let part = "";
      for (const p of s) {
        const q = { x: clamp(p.x, SIGNATURE_WIDTH), y: clamp(p.y, SIGNATURE_HEIGHT) };
        if (last && Math.hypot(q.x - last.x, q.y - last.y) < step) continue;
        part += `${last ? "L" : "M"}${q.x},${q.y}`;
        last = q;
        points++;
      }
      // A stroke that is a single dot still draws: repeat the point.
      if (part && !part.includes("L") && last) part += `L${last.x},${last.y}`;
      d += part;
    }
    if (!d || points < 1) return null;
    const value = SIGNATURE_PREFIX + d;
    if (value.length <= SIGNATURE_MAX_LENGTH) return value;
  }
  return null;
}

/** An answer as plain text for notes and emails (signatures don't print their data). */
export const answerText = (value: string) => (isSignatureValue(value) ? "Signed (drawn signature)" : value);
