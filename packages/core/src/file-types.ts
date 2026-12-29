/**
 * Every kind of file the Library, contacts, onboarding, lessons, the AI connector and Drive imports take, and how each
 * is kept and shown (docs/R2.md "File types"). Browser-safe: the upload tray and the servers read the same table.
 *
 * The rule: any file is welcome except programs and installers. What a browser would run or draw as a page (HTML, SVG,
 * scripts, code), archives and every type we don't know are private, stored as application/octet-stream, and only ever
 * downloaded, so nothing uploaded can run on the app's address.
 */

export type FileKind = "image" | "video" | "audio" | "document" | "design" | "archive" | "code" | "font" | "other";

/** 20 GiB: the most one file can be, everywhere, once R2 is set up. */
export const MAX_FILE_BYTES = 20 * 1024 ** 3;

type TypeInfo = { mime: string; kind: FileKind; label: string };

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const t = (mime: string, kind: FileKind, label: string): TypeInfo => ({ mime, kind, label });

/** By extension. The first extension of a MIME type is the one it's saved with when a name has none. */
export const FILE_TYPES: Readonly<Record<string, TypeInfo>> = {
  // Images
  png: t("image/png", "image", "PNG"),
  jpg: t("image/jpeg", "image", "JPG"),
  jpeg: t("image/jpeg", "image", "JPG"),
  webp: t("image/webp", "image", "WebP"),
  gif: t("image/gif", "image", "GIF"),
  heic: t("image/heic", "image", "HEIC"),
  heif: t("image/heif", "image", "HEIF"),
  svg: t("image/svg+xml", "image", "SVG"),
  tif: t("image/tiff", "image", "TIFF"),
  tiff: t("image/tiff", "image", "TIFF"),
  avif: t("image/avif", "image", "AVIF"),
  bmp: t("image/bmp", "image", "BMP"),
  ico: t("image/x-icon", "image", "ICO"),
  cr3: t("image/x-canon-cr3", "image", "RAW photo"),
  cr2: t("image/x-canon-cr2", "image", "RAW photo"),
  nef: t("image/x-nikon-nef", "image", "RAW photo"),
  arw: t("image/x-sony-arw", "image", "RAW photo"),
  raf: t("image/x-fuji-raf", "image", "RAW photo"),
  orf: t("image/x-olympus-orf", "image", "RAW photo"),
  rw2: t("image/x-panasonic-rw2", "image", "RAW photo"),
  dng: t("image/x-adobe-dng", "image", "RAW photo"),
  raw: t("image/x-raw", "image", "RAW photo"),
  // Videos
  mp4: t("video/mp4", "video", "MP4"),
  mov: t("video/quicktime", "video", "MOV"),
  m4v: t("video/x-m4v", "video", "M4V"),
  webm: t("video/webm", "video", "WebM"),
  avi: t("video/x-msvideo", "video", "AVI"),
  mkv: t("video/x-matroska", "video", "MKV"),
  // Audio
  mp3: t("audio/mpeg", "audio", "MP3"),
  m4a: t("audio/mp4", "audio", "M4A"),
  wav: t("audio/wav", "audio", "WAV"),
  aac: t("audio/aac", "audio", "AAC"),
  ogg: t("audio/ogg", "audio", "OGG"),
  oga: t("audio/ogg", "audio", "OGG"),
  opus: t("audio/ogg", "audio", "OGG"),
  weba: t("audio/webm", "audio", "WebM audio"),
  // Documents
  pdf: t("application/pdf", "document", "PDF"),
  docx: t(DOCX, "document", "Word"),
  doc: t("application/msword", "document", "Word"),
  pptx: t(PPTX, "document", "PowerPoint"),
  ppt: t("application/vnd.ms-powerpoint", "document", "PowerPoint"),
  xlsx: t(XLSX, "document", "Excel"),
  xls: t("application/vnd.ms-excel", "document", "Excel"),
  csv: t("text/csv", "document", "CSV"),
  txt: t("text/plain", "document", "Text"),
  rtf: t("application/rtf", "document", "RTF"),
  md: t("text/markdown", "document", "Markdown"),
  // Design
  psd: t("image/vnd.adobe.photoshop", "design", "Photoshop"),
  ai: t("application/illustrator", "design", "Illustrator"),
  eps: t("application/postscript", "design", "EPS"),
  cdr: t("application/vnd.corel-draw", "design", "CorelDRAW"),
  indd: t("application/x-indesign", "design", "InDesign"),
  // Archives
  zip: t("application/zip", "archive", "ZIP"),
  rar: t("application/vnd.rar", "archive", "RAR"),
  // Code and captions
  html: t("text/html", "code", "HTML"),
  htm: t("text/html", "code", "HTML"),
  json: t("application/json", "code", "JSON"),
  css: t("text/css", "code", "CSS"),
  js: t("text/javascript", "code", "JavaScript"),
  srt: t("application/x-subrip", "other", "Subtitles"),
  vtt: t("text/vtt", "other", "Subtitles"),
  // Fonts
  woff: t("font/woff", "font", "Font"),
  woff2: t("font/woff2", "font", "Font"),
  ttf: t("font/ttf", "font", "Font"),
  otf: t("font/otf", "font", "Font"),
  eot: t("application/vnd.ms-fontobject", "font", "Font"),
};

/** The type of a file we don't know: kept and downloaded as it is. */
export const UNKNOWN_MIME = "application/octet-stream";

const BY_MIME = new Map<string, TypeInfo & { ext: string }>();
for (const [ext, info] of Object.entries(FILE_TYPES)) if (!BY_MIME.has(info.mime)) BY_MIME.set(info.mime, { ...info, ext });
/** Other names browsers and services use for the same types. */
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-aac": "audio/aac",
  "video/avi": "video/x-msvideo",
  "video/m4v": "video/x-m4v",
  "text/rtf": "application/rtf",
  "text/x-markdown": "text/markdown",
  "application/x-zip-compressed": "application/zip",
  "application/x-rar-compressed": "application/vnd.rar",
  "application/x-javascript": "text/javascript",
  "application/javascript": "text/javascript",
  "application/x-photoshop": "image/vnd.adobe.photoshop",
};
export const canonicalMime = (mime: string): string => {
  const m = mime.split(";")[0]!.trim().toLowerCase();
  return MIME_ALIASES[m] ?? m;
};

// Programs, installers, scripts Windows or macOS run on a double-click, and Office files with macros.
const BLOCKED: Record<"program" | "macro", readonly string[]> = {
  program: [
    "exe", "msi", "msp", "msix", "msixbundle", "appx", "appxbundle", "bat", "cmd", "com", "scr", "pif", "cpl", "vb", "vbs", "vbe", "jse", "wsf", "wsh", "hta", "ps1", "psm1", "psd1",
    "sh", "bash", "zsh", "csh", "command", "run", "app", "dmg", "pkg", "mpkg", "deb", "rpm", "appimage", "dll", "sys", "drv", "ocx", "so", "dylib", "apk", "aab", "xapk", "jar", "jnlp",
    "reg", "lnk", "scf", "gadget", "msc",
  ],
  macro: ["docm", "dotm", "xlsm", "xltm", "xlam", "pptm", "potm", "ppsm", "ppam", "sldm"],
};
const PROGRAM = new Set(BLOCKED.program);
const MACRO = new Set(BLOCKED.macro);

/** A name's extension in lower case ("" when it has none). Trailing dots and spaces, which Windows ignores, don't hide it. */
export function fileExtension(name: string): string {
  // eslint-disable-next-line no-control-regex -- control and direction characters can make "exe" look like something else
  const base = (name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").split(/[\\/]/).pop() ?? "").replace(/[. ]+$/, "");
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).trim().toLowerCase() : "";
}

/** An Office file with macros, by its name. */
export const isMacroFile = (name: string) => MACRO.has(fileExtension(name));

/** Why a file can't be kept, from its name, or null. */
export function blockedFileReason(name: string): string | null {
  const ext = fileExtension(name);
  if (MACRO.has(ext)) return "Office files with macros can't be added. Save it without macros and try again.";
  if (PROGRAM.has(ext)) return `Programs and installers (.${ext}) can't be added, to keep everyone safe.`;
  return null;
}

/** What a browser shows from a public address: the only types in the public bucket (media_assets_bucket_check). */
export const PUBLIC_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "video/webm", "video/x-m4v"] as const;
const PUBLIC = new Set<string>(PUBLIC_MIMES);
export const isPublicMime = (mime: string) => PUBLIC.has(mime);

const INLINE = new Set<string>([...PUBLIC_MIMES, "application/pdf", "audio/mpeg", "audio/mp4", "audio/wav", "audio/aac", "audio/ogg", "audio/webm"]);
/** Types a browser may open in place. Everything else is only downloaded. */
export const opensInline = (mime: string) => INLINE.has(mime);

/**
 * The type a file is stored under. Office documents keep theirs (as before; browsers download them); anything else that
 * isn't shown in place is plain bytes, so no browser guesses at it.
 */
const KEEP_TYPE = new Set<string>([DOCX, XLSX, PPTX, "application/vnd.ms-powerpoint"]);
export const storedContentType = (mime: string) => (INLINE.has(mime) || KEEP_TYPE.has(mime) ? mime : UNKNOWN_MIME);

/** Photos browsers can't show: the server makes a WebP of them once (docs/R2.md "Previews"). */
export const isHeic = (mime: string) => mime === "image/heic" || mime === "image/heif";

export type FileType = {
  ext: string;
  mime: string;
  kind: FileKind;
  label: string;
  /** "media": the public bucket. "library": the private one. */
  bucket: "media" | "library";
};

const make = (ext: string, info: TypeInfo): FileType => ({ ext, mime: info.mime, kind: info.kind, label: info.label, bucket: PUBLIC.has(info.mime) ? "media" : "library" });

/**
 * What a file is, from its name, else the type the browser gave. The name wins: it's what people see and what their
 * computer opens it with. An extension we don't know is kept as it is.
 */
export function fileTypeOf(name: string, givenMime = ""): FileType {
  const ext = fileExtension(name);
  const known = FILE_TYPES[ext];
  if (known && Object.hasOwn(FILE_TYPES, ext)) return make(ext, known);
  const byMime = BY_MIME.get(canonicalMime(givenMime));
  // Only for a name without an extension: "report" sent as application/pdf. "notes.xyz" sent as text/html stays unknown.
  if (byMime && !ext) return make(byMime.ext, byMime);
  return { ext: /^[a-z0-9]{1,12}$/.test(ext) ? ext : "bin", mime: UNKNOWN_MIME, kind: "other", label: ext && ext.length <= 6 ? ext.toUpperCase() : "File", bucket: "library" };
}

/** The label and kind of a stored file, from its type, else its name (files we don't know are all octet-stream). */
export function storedFileType(file: { mime: string; name: string }): { kind: FileKind; label: string } {
  const byMime = BY_MIME.get(file.mime);
  if (byMime) return { kind: byMime.kind, label: byMime.label };
  const f = fileTypeOf(file.name);
  return f.mime === UNKNOWN_MIME ? { kind: "other", label: f.label } : { kind: f.kind, label: f.label };
}
export const extensionOfMime = (mime: string): string | null => BY_MIME.get(mime)?.ext ?? null;

/** A name to download under: with its type's extension when it has none. */
export function withExtension(name: string, mime: string): string {
  if (fileExtension(name) || mime === UNKNOWN_MIME) return name;
  const ext = extensionOfMime(mime);
  return ext ? `${name}.${ext}` : name;
}

/** Files computers add on their own; folder uploads and Drive imports leave them out. */
export const isJunkFile = (name: string) => /^(\.ds_store|thumbs\.db|desktop\.ini|\.localized|icon\r)$/i.test(name) || name.startsWith("._") || name.startsWith("~$");

/** "4 KB", "12.5 MB", "1.25 GB" (binary units, as computers show them). */
export function bytesLabel(bytes: number): string {
  if (!(bytes > 0)) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${Number(v.toFixed(digits))} ${units[i]}`;
}

/** The kinds people see listed when a file is refused, and on the help page. */
export const FILE_KINDS_TEXT = "Images, videos, audio, documents, design files, archives, fonts and most other files work; programs and installers don't.";
