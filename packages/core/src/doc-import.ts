import { docComments, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import JSZip from "jszip";
import mammoth from "mammoth";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { DOC_COMMENT_MAX, DOC_COMMENT_QUOTE_MAX } from "./doc-comments";
import { decodeEntities, DOC_MAX_HTML_BYTES, sanitizeDocHtml } from "./doc-format";
import { DOC_IMAGES_BUCKET, docImageFolder, prepareDocImage } from "./doc-images";
import { createDoc, type DocScope } from "./docs";
import { UserFacingError } from "./errors";
import { downloadPublicFile } from "./media-import";

/**
 * Importing Word (.docx) files and Google Docs into native docs (docs/DOCS.md "Import and export"). The file becomes
 * an editable doc in the editor's own format (headings, bold/italic/underline, lists, tables, links, images, quotes);
 * the original is kept in the private "docs" Storage bucket for download. Comments in the file come in as doc
 * comments on the same text, with their replies, and resolved ones stay resolved. Google Docs are imported through
 * their Word export ("File → Download → .docx"), which carries their comments too.
 */

export const DOCS_BUCKET = "docs";
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const DOCX_MAX_BYTES = 10 * 1024 * 1024;
/** Images are kept inside the doc (like images pasted into the editor), re-encoded, up to this much in total. */
const IMAGE_BUDGET = 1_200_000;
/** With Storage, at most this many of a file's images are stored; any more are kept inside the doc while they fit. */
const STORED_IMAGES_MAX = 200;
const IMAGE_MAX_WIDTH = 1400;
/** A zip that unpacks to more than this isn't a document someone wrote (zip bombs). */
const UNPACKED_MAX = 150 * 1024 * 1024;
const COMMENTS_MAX = 500;

export type ImportedReply = { author: string | null; date: Date | null; text: string };
export type ImportedComment = ImportedReply & { id: string; quote: string | null; resolved: boolean; replies: ImportedReply[] };
export type ConvertedDoc = { title: string | null; html: string; comments: ImportedComment[]; warnings: string[] };

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const xmlText = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return XML_ENTITIES[e.toLowerCase()] ?? m;
  });
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? xmlText(m[1]!) : null;
};

/** A Word paragraph's text (runs, tabs and line breaks). */
function paragraphText(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\b[^>]*\/>/g)) out += m[1] !== undefined ? xmlText(m[1]) : m[0].startsWith("<w:tab") ? "\t" : "\n";
  return out;
}

type WordComment = { wordId: string; author: string | null; date: Date | null; text: string; paraId: string | null };

function readComments(xml: string): WordComment[] {
  const out: WordComment[] = [];
  for (const m of xml.matchAll(/<w:comment\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:comment>)/g)) {
    const head = m[1]!;
    const wordId = attr(head, "w:id");
    if (wordId === null) continue;
    const paras = [...(m[2] ?? "").matchAll(/<w:p\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:p>)/g)];
    const date = attr(head, "w:date");
    out.push({
      wordId,
      author: attr(head, "w:author")?.trim() || null,
      date: date && !Number.isNaN(Date.parse(date)) ? new Date(date) : null,
      text: paras.map((p) => paragraphText(p[2] ?? "")).join("\n").trim(),
      paraId: paras.length ? attr(paras[paras.length - 1]![1]!, "w14:paraId") : null,
    });
  }
  return out;
}

/** Replies and resolved state (Word 2013+, Google Docs): commentsExtended.xml, keyed by each comment's last paragraph. */
function readCommentsExtended(xml: string | null): Map<string, { parent: string | null; done: boolean }> {
  const out = new Map<string, { parent: string | null; done: boolean }>();
  for (const m of (xml ?? "").matchAll(/<w15:commentEx\b([^>]*)\/?>/g)) {
    const paraId = attr(m[1]!, "w15:paraId");
    if (paraId) out.set(paraId, { parent: attr(m[1]!, "w15:paraIdParent"), done: attr(m[1]!, "w15:done") === "1" });
  }
  return out;
}

// Where a comment's text starts and ends, written into the document as private-use characters that survive the
// conversion: \uE000<id>\uE001 starts, \uE002<id>\uE001 ends.
const startMark = (id: string) => `\uE000${id}\uE001`;
const endMark = (id: string) => `\uE002${id}\uE001`;
const markRun = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

/**
 * Turns comment range tags into marker text. Inside a paragraph a marker is a run of its own; a range that starts
 * (or ends) between paragraphs moves into the next (or previous) one.
 */
function markCommentRanges(xml: string, threads: Set<string>): string {
  const out: string[] = [];
  let depth = 0;
  let pendingStarts = "";
  let lastClose = -1;
  const re = /<w:p\b[^>]*?\/>|<w:p\b[^>]*>|<\/w:p>|<w:commentRange(Start|End)\b[^>]*?\/>/g;
  let at = 0;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    out.push(xml.slice(at, m.index));
    at = m.index + m[0].length;
    const tag = m[0];
    if (m[1]) {
      const id = attr(tag, "w:id");
      if (id === null || !threads.has(id)) continue; // replies' own ranges: the thread's highlight is enough
      const mark = m[1] === "Start" ? startMark(id) : endMark(id);
      if (depth > 0) out.push(markRun(mark));
      else if (m[1] === "Start") pendingStarts += mark;
      else if (lastClose >= 0) out[lastClose] = `${markRun(mark)}</w:p>`;
      continue;
    }
    if (tag.endsWith("/>")) {
      out.push(tag);
      continue;
    }
    if (tag === "</w:p>") {
      depth = Math.max(0, depth - 1);
      out.push(tag);
      if (depth === 0) lastClose = out.length - 1;
      continue;
    }
    depth++;
    out.push(tag);
    if (pendingStarts) {
      out.push(markRun(pendingStarts));
      pendingStarts = "";
    }
  }
  out.push(xml.slice(at));
  return out.join("");
}

const INLINE = new Set(["strong", "em", "u", "s", "code", "a", "mark", "sub", "sup", "span", "br", "img"]);
const MARKER = /\uE000([^\uE001]{1,20})\uE001|\uE002([^\uE001]{1,20})\uE001/g;

/**
 * Replaces comment markers in the converted HTML with comment highlights (`<span data-comment>` around each piece of
 * text in the range, so highlights never cross tags) and collects each comment's quoted text.
 */
export function applyCommentMarkers(html: string, ids: Map<string, string>): { html: string; quotes: Map<string, string> } {
  const quotes = new Map<string, string>();
  const open: string[] = [];
  const out: string[] = [];
  for (const tok of html.match(/<[^>]*>|[^<]+/g) ?? []) {
    if (tok.startsWith("<")) {
      const name = /^<\/?([a-z0-9]+)/i.exec(tok)?.[1]?.toLowerCase() ?? "";
      if (!INLINE.has(name)) for (const id of open) quotes.set(id, `${quotes.get(id) ?? ""}\n`);
      out.push(tok);
      continue;
    }
    let at = 0;
    const piece = (raw: string) => {
      if (!raw) return;
      const text = decodeEntities(raw);
      if (!open.length || !text.trim()) return void out.push(raw);
      for (const id of open) quotes.set(id, `${quotes.get(id) ?? ""}${text}`);
      out.push(open.map((id) => `<span data-comment="${id}">`).join("") + raw + "</span>".repeat(open.length));
    };
    for (const m of tok.matchAll(MARKER)) {
      piece(tok.slice(at, m.index));
      at = m.index! + m[0].length;
      const id = ids.get((m[1] ?? m[2])!);
      if (!id) continue;
      if (m[1] !== undefined && !open.includes(id)) open.push(id);
      if (m[2] !== undefined && open.includes(id)) open.splice(open.indexOf(id), 1);
    }
    piece(tok.slice(at));
  }
  const clean = new Map<string, string>();
  for (const [id, q] of quotes) {
    const v = q.replace(/\s+/g, " ").trim().slice(0, DOC_COMMENT_QUOTE_MAX);
    if (v) clean.set(id, v);
  }
  return { html: out.join(""), quotes: clean };
}

const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => h2:fresh",
  "p[style-name='heading 1'] => h1:fresh",
  "p[style-name='heading 2'] => h2:fresh",
  "p[style-name='heading 3'] => h3:fresh",
  "p[style-name='heading 4'] => h4:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  "p[style-name='Block Text'] => blockquote > p:fresh",
  "r[style-name='Strong'] => strong",
  "r[style-name='Emphasis'] => em",
  "u => u",
  "strike => s",
];

/** Reads a Word file, checking it's one (and not a disguised zip bomb). */
async function openDocx(data: Buffer): Promise<JSZip> {
  if (data.length > DOCX_MAX_BYTES) throw new UserFacingError("Word files can be up to 10 MB.");
  if (data.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new UserFacingError("That's an old Word file (.doc). Open it in Word or Google Docs and save it as .docx, then import that.");
  }
  if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new UserFacingError("That file isn't a Word document (.docx).");
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new UserFacingError("That Word file couldn't be read. Is it damaged?");
  }
  if (!zip.file("word/document.xml")) throw new UserFacingError("That file isn't a Word document (.docx).");
  let unpacked = 0;
  zip.forEach((_, f) => (unpacked += (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0));
  if (unpacked > UNPACKED_MAX) throw new UserFacingError("That Word file is too big to import.");
  return zip;
}

/**
 * A Word file as a doc: its title, HTML in the editor's format, its comments, and anything that couldn't come in.
 * With `storeImage` (saves a prepared WebP image in the doc-images bucket and returns its link), images are stored
 * there; without it, or if storing one fails, they're kept inside the doc while they fit.
 */
export async function convertDocx(data: Buffer, opts: { storeImage?: (webp: Buffer) => Promise<string> } = {}): Promise<ConvertedDoc> {
  const zip = await openDocx(data);
  const read = (name: string) => zip.file(name)?.async("string") ?? Promise.resolve(null);
  const warnings: string[] = [];

  // Comments: threads (with replies) and where they are.
  const wordComments = readComments((await read("word/comments.xml")) ?? "").slice(0, COMMENTS_MAX * 4);
  const extended = readCommentsExtended(await read("word/commentsExtended.xml"));
  const byPara = new Map(wordComments.filter((c) => c.paraId).map((c) => [c.paraId!, c]));
  const parentOf = (c: WordComment) => {
    const parent = c.paraId ? extended.get(c.paraId)?.parent : null;
    const p = parent ? byPara.get(parent) : undefined;
    return p && p !== c ? p : null;
  };
  const threads = wordComments.filter((c) => !parentOf(c)).slice(0, COMMENTS_MAX);
  const ids = new Map(threads.map((c) => [c.wordId, randomUUID()]));
  let xml = (await read("word/document.xml"))!;
  if (threads.length) xml = markCommentRanges(xml, new Set(ids.keys()));
  zip.file("word/document.xml", xml);

  // Images: stored in the doc-images bucket, else re-encoded (WebP, at most 1400 px wide) and kept inside the doc
  // while they fit.
  let imageBytes = 0;
  let skipped = 0;
  let stored = 0;
  const convertImage = mammoth.images.imgElement(async (image) => {
    let raw: Buffer;
    try {
      raw = await image.readAsBuffer();
    } catch {
      skipped++;
      return { src: "" };
    }
    if (opts.storeImage && stored++ < STORED_IMAGES_MAX) {
      try {
        return { src: await opts.storeImage(await prepareDocImage(raw)) };
      } catch (error) {
        if (!(error instanceof UserFacingError)) console.error("doc import image store failed", error);
      }
    }
    try {
      const out = await sharp(raw, { limitInputPixels: 50_000_000 })
        .rotate()
        .resize({ width: IMAGE_MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const src = `data:image/webp;base64,${out.toString("base64")}`;
      if (imageBytes + src.length > IMAGE_BUDGET) throw new Error("over budget");
      imageBytes += src.length;
      return { src };
    } catch {
      skipped++;
      return { src: "" };
    }
  });

  const converted = await mammoth.convertToHtml({ buffer: await zip.generateAsync({ type: "nodebuffer" }) }, { styleMap: STYLE_MAP, convertImage });
  if (skipped) warnings.push(`${skipped} image${skipped === 1 ? " was" : "s were"} too big or in a format that can't be shown (they're in the original file).`);

  const marked = applyCommentMarkers(sanitizeDocHtml(converted.value), ids);
  const html = marked.html.replace(MARKER, "").replace(/[\uE000-\uE002]/g, "");
  if (Buffer.byteLength(html) > DOC_MAX_HTML_BYTES) throw new UserFacingError("That document is too long to import (over 2 MB of text and images).");

  const comments: ImportedComment[] = threads.map((t) => ({
    id: ids.get(t.wordId)!,
    author: t.author,
    date: t.date,
    text: t.text,
    quote: marked.quotes.get(ids.get(t.wordId)!) ?? null,
    resolved: !!(t.paraId && extended.get(t.paraId)?.done),
    replies: wordComments.filter((c) => parentOf(c) === t).map((c) => ({ author: c.author, date: c.date, text: c.text })),
  }));
  const title = xmlText(/<dc:title>([^<]*)<\/dc:title>/.exec((await read("docProps/core.xml")) ?? "")?.[1] ?? "").trim() || null;
  return { title, html, comments, warnings };
}

/** "Report v3.docx" → "Report v3". */
export function titleFromFileName(name: string | null | undefined): string | null {
  const t = (name ?? "").replace(/\.(docx?|gdoc)$/i, "").replace(/[_]+/g, " ").trim();
  return t ? t.slice(0, 200) : null;
}

/** Where an imported file is kept: "<sub_account_id>/<random>/<safe file name>.docx". */
export function docOriginalPath(subAccountId: string, fileName: string): string {
  const base = (titleFromFileName(fileName) ?? "")
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return `${subAccountId}/${randomUUID()}/${base || "document"}.docx`;
}

const commentBody = (c: ImportedReply, from: string) => {
  const text = c.text.trim() || "(empty comment)";
  const by = c.author ? `${c.author} (${from}): ` : "";
  return `${by}${text}`.slice(0, DOC_COMMENT_MAX);
};

export type CreateImportedDocInput = {
  /** A new id chosen beforehand (see CreateDocInput). */
  id?: string;
  title?: string | null;
  fileName: string;
  source: "docx" | "google_doc";
  folderId?: string | null;
  libraryFolder?: string | null;
  original?: { path: string; name: string } | null;
};

/**
 * Saves a converted file as a new doc (as the person: docs.edit) with its comments (written by the person who
 * imported it, each starting with its author's name). Returns the doc's id and how many comments came in.
 */
export async function createImportedDoc(tx: UserTx, scope: DocScope, doc: ConvertedDoc, input: CreateImportedDocInput): Promise<{ id: string; comments: number }> {
  const title = input.title?.trim() || doc.title || titleFromFileName(input.fileName);
  const { id } = await createDoc(tx, scope, {
    id: input.id,
    title,
    content: doc.html,
    format: "html",
    source: input.source,
    folderId: input.folderId ?? null,
    libraryFolder: input.libraryFolder ?? null,
    original: input.original ?? null,
  });
  if (!doc.comments.length) return { id, comments: 0 };
  const from = input.source === "google_doc" ? "Google Docs" : "Word";
  const base = { agencyId: scope.agencyId, subAccountId: scope.subAccountId, docId: id, createdBy: scope.userId };
  // In the file's order (a millisecond apart, so they list in that order).
  let at = Date.now();
  const next = () => new Date(at++);
  await tx.insert(docComments).values(doc.comments.map((c) => ({ ...base, id: c.id, body: commentBody(c, from), quote: c.quote, createdAt: next() })));
  const replies = doc.comments.flatMap((c) => c.replies.map((r) => ({ ...base, parentId: c.id, body: commentBody(r, from), createdAt: next() })));
  if (replies.length) await tx.insert(docComments).values(replies);
  const resolved = doc.comments.filter((c) => c.resolved).map((c) => c.id);
  if (resolved.length) await tx.update(docComments).set({ resolvedAt: new Date() }).where(and(eq(docComments.docId, id), inArray(docComments.id, resolved)));
  return { id, comments: doc.comments.length + replies.length };
}

/** A Google Docs link → the address of its Word export (the doc must be shared as "Anyone with the link"). */
export function googleDocExportUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.hostname !== "docs.google.com") return null;
  const id = /^\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(url.pathname)?.[1];
  return id ? `https://docs.google.com/document/d/${id}/export?format=docx` : null;
}

/**
 * A Word file from a link: a Google Docs link (its Word export; the doc must be shared as "Anyone with the link"), a
 * Google Drive or Dropbox share link to a .docx file, or a direct public link. Links are checked like any outside
 * download (public https addresses only, redirects checked again).
 */
export async function downloadDocFile(link: string, download: typeof downloadPublicFile = downloadPublicFile): Promise<{ data: Buffer; name: string; source: "docx" | "google_doc" }> {
  const google = !!googleDocExportUrl(link);
  const got = await download(google ? googleDocExportUrl(link)! : link);
  const name = /\.docx$/i.test(got.name) ? got.name : `${titleFromFileName(got.name) ?? (google ? "Google Doc" : "Document")}.docx`;
  return { data: got.data, name, source: google ? "google_doc" : "docx" };
}

/** The person may add files to this account's docs bucket (its insert rule: docs.edit); runs as them. */
export async function canAddDocFiles(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, 'docs.edit') as ok`);
  return row?.ok === true;
}

/** The docs and doc-images buckets with the server key, for the MCP endpoint only (no Supabase session; CLAUDE.md exception). */
export function docsStorageAsServer(f: typeof fetch = fetch) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  if (!key || !base) throw new UserFacingError("Importing files isn't set up on this server.");
  const auth = { apikey: key, authorization: `Bearer ${key}` };
  const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
  async function put(bucket: string, path: string, data: Buffer, contentType: string) {
    const res = await f(`${base}/storage/v1/object/${bucket}/${encoded(path)}`, {
      method: "POST",
      headers: { ...auth, "content-type": contentType, "x-upsert": "false", ...(bucket === DOC_IMAGES_BUCKET ? { "cache-control": "max-age=31536000" } : {}) },
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Storage upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  async function remove(bucket: string, paths: string[]) {
    if (!paths.length) return;
    await f(`${base}/storage/v1/object/${bucket}`, {
      method: "DELETE",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: paths }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
  }
  return {
    /** The imported Word file (docs bucket). */
    put: (path: string, data: Buffer) => put(DOCS_BUCKET, path, data, DOCX_MIME),
    remove: (path: string) => remove(DOCS_BUCKET, [path]),
    /** An image of a doc (doc-images bucket, public): returns its link. */
    async putImage(path: string, data: Buffer) {
      await put(DOC_IMAGES_BUCKET, path, data, "image/webp");
      return `${base}/storage/v1/object/public/${DOC_IMAGES_BUCKET}/${encoded(path)}`;
    },
    removeImages: (paths: string[]) => remove(DOC_IMAGES_BUCKET, paths),
    /** Every image of one doc. */
    async removeDocImages(subAccountId: string, docId: string) {
      const folder = docImageFolder(subAccountId, docId);
      for (let round = 0; round < 20; round++) {
        const res = await f(`${base}/storage/v1/object/list/${DOC_IMAGES_BUCKET}`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ prefix: folder, limit: 1000 }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) return;
        const files = ((await res.json()) as { name: string; id: string | null }[]).filter((x) => x.id !== null);
        if (!files.length) return;
        await remove(DOC_IMAGES_BUCKET, files.map((x) => `${folder}/${x.name}`));
        if (files.length < 1000) return;
      }
    },
  };
}

export type DocsServerStorage = ReturnType<typeof docsStorageAsServer>;
