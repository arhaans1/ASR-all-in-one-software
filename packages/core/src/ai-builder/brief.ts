import mammoth from "mammoth";
import { UserFacingError } from "../errors";

/** The most of a brief that goes into a Build with AI message (characters). */
export const BRIEF_MAX_CHARS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * The text of a Word document (.docx) attached to a Build with AI message as a brief (docs/AI-BUILDER.md "The builder
 * screen"): paragraphs as lines, nothing run or kept. The file is read in memory only; the text goes into the message.
 */
export async function docxBriefText(bytes: Uint8Array): Promise<{ text: string; truncated: boolean }> {
  if (bytes.byteLength > MAX_BYTES) throw new UserFacingError("That document is too big: attach one under 5 MB.");
  // A .docx is a zip file ("PK\x03\x04").
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) throw new UserFacingError("That isn't a Word document (.docx).");
  let raw: string;
  try {
    raw = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
  } catch {
    throw new UserFacingError("That Word document couldn't be read.");
  }
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) throw new UserFacingError("That document has no text.");
  return { text: text.slice(0, BRIEF_MAX_CHARS), truncated: text.length > BRIEF_MAX_CHARS };
}
