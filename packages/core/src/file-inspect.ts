import { dimensions } from "./ai-gen/images";
import { UNKNOWN_MIME, type FileType } from "./file-types";

/**
 * Looks inside a stored file without reading all of it (docs/R2.md "Checking files"): the first bytes, the end, and an
 * archive's list of contents, a few hundred KB at most, so a 20 GB file is checked as quickly as a small one.
 */
export type FileReader = {
  size: number;
  /** Bytes from `start` up to (not including) `end`. */
  read: (start: number, end: number) => Promise<Uint8Array>;
};

/** A reader over bytes already here (small files, tests). */
export const bytesReader = (data: Uint8Array): FileReader => ({ size: data.length, read: async (a, b) => data.subarray(a, b) });

const HEAD_BYTES = 64 * 1024;
const IMAGE_HEAD_BYTES = 512 * 1024;
/** Photos whose size isn't in the first part of the file are read whole up to this. */
const IMAGE_WHOLE_BYTES = 40 * 1024 * 1024;
/** The longest list of contents read from an archive. */
const ZIP_LIST_BYTES = 16 * 1024 * 1024;

const clampRead = (r: FileReader, start: number, end: number) => {
  const a = Math.max(0, Math.min(start, r.size));
  const b = Math.max(a, Math.min(end, r.size));
  return a === b ? Promise.resolve(new Uint8Array()) : r.read(a, b);
};
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const starts = (b: Uint8Array, sig: readonly number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const text = (b: Uint8Array, a: number, z: number) => String.fromCharCode(...b.subarray(a, z));

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** The names inside a ZIP (DOCX, XLSX and PPTX are ZIPs), from the list at its end; null when it can't be read. ZIP64 too. */
export async function zipNames(r: FileReader): Promise<string[] | null> {
  const tailStart = Math.max(0, r.size - 65_577);
  const tail = await clampRead(r, tailStart, r.size);
  if (tail.length < 22) return null;
  const tv = viewOf(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--)
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) return null;
  let count = tv.getUint16(eocd + 10, true);
  let size = tv.getUint32(eocd + 12, true);
  let offset = tv.getUint32(eocd + 16, true);
  if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && eocd >= 20 && tv.getUint32(eocd - 20, true) === 0x07064b50) {
    const at = Number(tv.getBigUint64(eocd - 12, true));
    const rec = await clampRead(r, at, at + 56);
    if (rec.length < 56 || viewOf(rec).getUint32(0, true) !== 0x06064b50) return null;
    count = Number(viewOf(rec).getBigUint64(32, true));
    size = Number(viewOf(rec).getBigUint64(40, true));
    offset = Number(viewOf(rec).getBigUint64(48, true));
  }
  if (size > ZIP_LIST_BYTES || offset + size > r.size) return null;
  const list = await clampRead(r, offset, offset + size);
  const v = viewOf(list);
  const names: string[] = [];
  const decoder = new TextDecoder();
  for (let n = 0, at = 0; n < count; n++) {
    if (at + 46 > list.length || v.getUint32(at, true) !== 0x02014b50) return null;
    const nameLen = v.getUint16(at + 28, true);
    names.push(decoder.decode(list.subarray(at + 46, at + 46 + nameLen)));
    at += 46 + nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return names;
}

/** The names of the parts of an old Office file (DOC, XLS, PPT), from its directory; null when it can't be read. */
export async function oleNames(r: FileReader): Promise<string[] | null> {
  const head = await clampRead(r, 0, 512);
  if (head.length < 512 || !starts(head, OLE)) return null;
  const hv = viewOf(head);
  const shift = hv.getUint16(30, true);
  if (shift !== 9 && shift !== 12) return null;
  const sector = 1 << shift;
  const perSector = sector / 4;
  const readSector = (n: number) => clampRead(r, (n + 1) * sector, (n + 2) * sector);
  const cache = new Map<number, DataView>();
  const sectorView = async (n: number) => {
    let v = cache.get(n);
    if (!v) cache.set(n, (v = viewOf(await readSector(n))));
    return v;
  };
  // Where the n-th sector of the allocation table is: 109 in the header, then a chain of sectors.
  const fatSector = async (i: number): Promise<number | null> => {
    if (i < 109) return hv.getUint32(76 + i * 4, true);
    let at = hv.getUint32(68, true);
    let left = i - 109;
    for (let hops = 0; hops < 10_000; hops++) {
      const v = await sectorView(at);
      if (v.byteLength < sector) return null;
      if (left < perSector - 1) return v.getUint32(left * 4, true);
      left -= perSector - 1;
      at = v.getUint32(sector - 4, true);
    }
    return null;
  };
  const names: string[] = [];
  let at = hv.getUint32(48, true);
  for (let hops = 0; at < 0xfffffffa && hops < 2000; hops++) {
    const dir = await readSector(at);
    if (dir.length < sector) return names.length ? names : null;
    for (let e = 0; e + 128 <= dir.length; e += 128) {
      const len = viewOf(dir).getUint16(e + 64, true);
      if (len >= 2 && len <= 64 && dir[e + 66] !== 0) names.push(new TextDecoder("utf-16le").decode(dir.subarray(e, e + len - 2)));
    }
    const table = await fatSector(Math.floor(at / perSector));
    if (table === null || table >= 0xfffffffa) break;
    const v = await sectorView(table);
    if (v.byteLength < sector) break;
    at = v.getUint32((at % perSector) * 4, true);
  }
  return names;
}

const MACHO = [
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
];

/** Whether the bytes are a program or installer, whatever the file is called. */
async function isProgram(r: FileReader, head: Uint8Array): Promise<boolean> {
  if (starts(head, [0x4d, 0x5a]) && head.length >= 64) {
    // Windows: "MZ", then "PE" where the header says.
    const at = viewOf(head).getUint32(60, true);
    if (at + 4 <= r.size && starts(await clampRead(r, at, at + 4), [0x50, 0x45, 0, 0])) return true;
  }
  if (starts(head, [0x7f, 0x45, 0x4c, 0x46]) || MACHO.some((m) => starts(head, m))) return true;
  if (text(head, 0, 4) === "xar!" || text(head, 0, 21) === "!<arch>\ndebian-binary" || starts(head, [0xed, 0xab, 0xee, 0xdb])) return true;
  if (r.size > 1024 && text(await clampRead(r, r.size - 512, r.size - 508), 0, 4) === "koly") return true;
  return false;
}

const MACROS = "Files with macros can't be added. Save it without macros (DOCX, PPTX or XLSX) and try again.";
const PROGRAM = "Programs and installers can't be added, to keep everyone safe.";
const MAIN_PART: Record<string, { part: string; label: string }> = {
  docx: { part: "word/document.xml", label: "Word" },
  pptx: { part: "ppt/presentation.xml", label: "PowerPoint" },
  xlsx: { part: "xl/workbook.xml", label: "Excel" },
};
const OLD_OFFICE: Record<string, string> = { doc: "Word (DOC)", xls: "Excel (XLS)", ppt: "PowerPoint (PPT)" };
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

/** Whether the first bytes are an iPhone (HEIC / HEIF) photo. */
export const isHeicBytes = (head: Uint8Array) => text(head, 4, 8) === "ftyp" && HEIC_BRANDS.has(text(head, 8, 12));

function pictureOf(head: Uint8Array): string | null {
  if (starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (/^GIF8[79]a/.test(text(head, 0, 6))) return "image/gif";
  if (text(head, 0, 4) === "RIFF" && text(head, 8, 12) === "WEBP") return "image/webp";
  return null;
}

export type Inspected = { problem: string; width?: undefined; height?: undefined } | { problem: null; width: number | null; height: number | null };

/**
 * Checks a stored file is what its name says where that matters: never a program under another name, pictures and PDFs
 * readable, Office files real and without macros. Returns what's wrong in plain words, or a picture's size.
 */
export async function inspectFile(r: FileReader, type: Pick<FileType, "ext" | "mime">): Promise<Inspected> {
  const ok = { problem: null, width: null, height: null } as const;
  if (r.size <= 0) return { problem: "That file is empty." };
  const head = await clampRead(r, 0, HEAD_BYTES);
  if (await isProgram(r, head)) return { problem: PROGRAM };

  if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type.mime)) {
    if (!pictureOf(head)) return { problem: isHeicBytes(head) ? "That's an iPhone (HEIC) photo with another ending. Rename it to end in .heic and add it again." : "That file isn't a readable image." };
    const part = r.size <= HEAD_BYTES ? head : await clampRead(r, 0, IMAGE_HEAD_BYTES);
    let size = await dimensions(Buffer.from(part)).catch(() => null);
    if (!size?.width && r.size > part.length && r.size <= IMAGE_WHOLE_BYTES) size = await dimensions(Buffer.from(await clampRead(r, 0, r.size))).catch(() => null);
    if (!size?.width && r.size <= IMAGE_WHOLE_BYTES) return { problem: "That file isn't a readable image." };
    return { problem: null, width: size?.width ?? null, height: size?.height ?? null };
  }
  if (type.mime === "application/pdf") return text(head, 0, 1024).includes("%PDF-") ? ok : { problem: "That file isn't a readable PDF." };

  const main = MAIN_PART[type.ext];
  if (main) {
    const names = starts(head, ZIP) ? await zipNames(r) : null;
    if (!names?.includes("[Content_Types].xml") || !names.includes(main.part)) return { problem: `That file isn't a readable ${main.label} file. If it has a password, remove it and try again.` };
    return hasMacros(names) ? { problem: MACROS } : ok;
  }
  if (OLD_OFFICE[type.ext]) {
    // Some programs save a web page, text or a new Office file under the old ending: kept as it is, once it has no macros.
    if (starts(head, OLE)) return (await oleNames(r))?.some((n) => /^_VBA_PROJECT/i.test(n)) ? { problem: MACROS } : ok;
    if (type.ext === "ppt") return { problem: "That file isn't a readable PowerPoint (PPT) file." };
  }
  // A ZIP under any other name: an Android or Java program, or an Office file with macros.
  if (starts(head, ZIP)) {
    const names = await zipNames(r);
    if (names?.includes("[Content_Types].xml") && hasMacros(names)) return { problem: MACROS };
    if (names?.includes("AndroidManifest.xml") || (names?.includes("META-INF/MANIFEST.MF") && names.some((n) => n.endsWith(".class")))) return { problem: PROGRAM };
  } else if (type.mime === UNKNOWN_MIME && starts(head, OLE) && (await oleNames(r))?.some((n) => /^_VBA_PROJECT/i.test(n))) return { problem: MACROS };
  return ok;
}

const hasMacros = (names: string[]) => names.some((n) => /vbaProject\.bin$/i.test(n) || /^(word|ppt|xl)\/activeX\//i.test(n));
