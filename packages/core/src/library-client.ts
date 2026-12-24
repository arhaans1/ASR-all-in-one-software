/** Browser-safe Library types and helpers (docs/ONBOARDING-REVAMP.md §4). */

/** One folder of an agency's Library folder template (Client delivery). Same shape as agency_delivery.library_folders. */
export type LibraryTemplateFolder = {
  /** Stable key: lower-case letters, digits and _. An account folder's system_key is "<tab>" or "<tab>/<inner>". */
  key: string;
  name: string;
  /** Media categories filed here automatically (media_assets.folder values). */
  files?: string[];
  /** Top-level only: the funnels' home (a folder per funnel inside it). */
  funnels?: boolean;
  /** Top-level only: shows the onboarding form's answers (a read-only page, not a stored file). */
  responses?: boolean;
  children?: LibraryTemplateFolder[];
};

/** A folder of an account's Library. */
/**
 * What a field takes from the Library ("Add from Library"): images, videos, or either; or "download", a lesson's
 * downloads (docs/COURSES.md "Library files as downloads"): any file but the videos lessons play
 * themselves, picked by id rather than by address; or "link", any file at all, for a link that opens it (its public link:
 * docs/ONBOARDING-REVAMP.md §4 "Public links").
 */
export type LibraryPickKind = "image" | "video" | "media" | "download" | "link";

export type LibraryFolder = {
  id: string;
  parentId: string | null;
  name: string;
  /** Set for the agency's fixed folders: can't be deleted or moved; only agency people rename or hide them. */
  systemKey: string | null;
  funnelId: string | null;
  position: number;
  hidden: boolean;
};

/** One item on the right side: a folder, a file or (later) a doc. */
export type LibraryFile = {
  id: string;
  name: string;
  /** The file's category (media_assets.folder). */
  category: string;
  folderId: string | null;
  bucket: "media" | "library";
  /** Where the file is kept: Supabase Storage or Cloudflare R2 (docs/R2.md). */
  storage: "supabase" | "r2";
  path: string;
  /** Public address for media-bucket files; null for private documents (opened through a signed link). */
  url: string | null;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  generated: boolean;
  archived: boolean;
  createdBy: string | null;
  createdAt: string;
  /** An iPhone photo's WebP preview is stored (docs/R2.md "Previews"). */
  hasPreview?: boolean;
  /** Widths of an image's stored WebP copies for published pages (null: not made yet; empty: it has none). */
  copies?: number[] | null;
  /** A private document whose public link is on: anyone with the link can open it. */
  publicLink?: boolean;
};

export const LIBRARY_DOC_MIMES = {
  "application/pdf": { label: "PDF", ext: "pdf" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { label: "Word", ext: "docx" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { label: "PowerPoint", ext: "pptx" },
  "application/vnd.ms-powerpoint": { label: "PowerPoint", ext: "ppt" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { label: "Excel", ext: "xlsx" },
} as const;
export type LibraryDocMime = keyof typeof LIBRARY_DOC_MIMES;
export const isLibraryDocMime = (m: string): m is LibraryDocMime => m in LIBRARY_DOC_MIMES;
export const LIBRARY_DOC_MAX_BYTES = 50 * 1024 * 1024;

/** Word (.docx) files: the Library previews them and opens them in Docs (by type, or by name when the type is generic). */
export const WORD_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const GENERIC_MIMES = new Set(["", "application/octet-stream", "application/zip", "binary/octet-stream"]);
export function isDocxFile(file: { mime: string; name: string }): boolean {
  return file.mime === WORD_DOCX_MIME || (GENERIC_MIMES.has(file.mime) && /\.docx$/i.test(file.name));
}
/** Old Word files (.doc): download only (nothing here reads them). */
export function isLegacyWordFile(file: { mime: string; name: string }): boolean {
  return file.mime === "application/msword" || (GENERIC_MIMES.has(file.mime) && /\.doc$/i.test(file.name));
}
/** The biggest Word file the Library previews or opens in Docs (Docs' own import limit, DOCX_MAX_BYTES). */
export const LIBRARY_DOCX_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

/** The MIME type for a document by its file name, when the browser didn't say (it often leaves PPT / DOCX empty). */
export function libraryDocMime(fileName: string, given: string): LibraryDocMime | null {
  if (isLibraryDocMime(given)) return given;
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  const hit = Object.entries(LIBRARY_DOC_MIMES).find(([, v]) => v.ext === ext);
  return hit ? (hit[0] as LibraryDocMime) : null;
}

/** Folder ids from the top tab down to `id` (inclusive). */
export function folderTrail(folders: LibraryFolder[], id: string | null): LibraryFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: LibraryFolder[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur && out.length < 50) {
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** "05 Strategy and Copy/Landing page copy" for a folder. */
export const folderPath = (folders: LibraryFolder[], id: string | null) =>
  folderTrail(folders, id)
    .map((f) => f.name)
    .join("/");

/** Sorted children of a folder (null: the top tabs). */
export const childFolders = (folders: LibraryFolder[], parentId: string | null) =>
  folders.filter((f) => f.parentId === parentId).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, undefined, { numeric: true }));

/** Folders `id` may move into: not itself or anything inside it. */
export function moveTargets(folders: LibraryFolder[], id: string): LibraryFolder[] {
  const blocked = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parentId && blocked.has(f.parentId) && !blocked.has(f.id)) (blocked.add(f.id), (grew = true));
  }
  return folders.filter((f) => !blocked.has(f.id));
}

/** Turns a name into a template key ("05 Strategy and Copy" → "strategy_and_copy"), unique among `taken`. */
export function templateKey(folderName: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    folderName
      .toLowerCase()
      .replace(/^[0-9]+\s+/, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 34) || "folder";
  let k = base;
  for (let n = 2; used.has(k); n++) k = `${base}_${n}`;
  return k;
}

/** What the Library's right side shows: a folder, the Unfiled files, the archived files, or the onboarding answers. */
/**
 * A doc or sheet shown as a file in a Library folder (docs/SHEETS.md "In the Library"). They live in their own tables
 * (docs, sheets: docs.* permissions) and open in their own editors.
 */
export type LibraryNative = {
  kind: "doc" | "sheet";
  id: string;
  title: string;
  snippet: string;
  folderId: string | null;
  updatedAt: string;
  updatedByName: string | null;
  archivedAt: string | null;
};

/** Where a doc or sheet opens (the editor). */
export const libraryNativeHref = (subAccountId: string, n: Pick<LibraryNative, "kind" | "id">) => `/s/${subAccountId}/${n.kind === "doc" ? "docs" : "sheets"}/${n.id}`;

export type LibraryView = { kind: "folder"; id: string } | { kind: "unfiled" } | { kind: "archived" } | { kind: "responses" };

/** The template's "02 Client Assets" tab (its fixed key; agencies may rename the folder or leave it out). */
export const CLIENT_ASSETS_KEY = "client_assets";

/** The Library's address query (?f=<folder id> | ?f=unfiled | ?archived=1 | ?responses=1). */
export type LibrarySearch = { f?: string | null; archived?: string | null; responses?: string | null };

/**
 * The view an address asks for (the server page and the browser both use this). No folder, or one that doesn't
 * exist: the tab with `startKey` (a client held on onboarding starts in {@link CLIENT_ASSETS_KEY}) if the person sees
 * it, else the first tab they see (hidden tabs only for agency people), else the Unfiled files.
 */
export function libraryView(search: LibrarySearch, folders: LibraryFolder[], opts: { agency: boolean; responsesTabId: string | null; startKey?: string | null }): LibraryView {
  if (search.archived === "1") return { kind: "archived" };
  if (search.responses === "1" && opts.responsesTabId) return { kind: "responses" };
  if (search.f === "unfiled") return { kind: "unfiled" };
  if (search.f && folders.some((f) => f.id === search.f)) return { kind: "folder", id: search.f };
  const tabs = childFolders(folders, null).filter((f) => opts.agency || !f.hidden);
  const first = (opts.startKey ? tabs.find((f) => f.systemKey === opts.startKey) : undefined) ?? tabs[0];
  return first ? { kind: "folder", id: first.id } : { kind: "unfiled" };
}

/** The address of a view on a Library page (`base`: "/s/<id>/media"). */
export function libraryHref(base: string, v: LibraryView | null): string {
  if (!v) return base;
  // A base with its own query (the Library inside the Client Hub: "/agency/<id>/chat?c=<sub>&tab=library").
  const j = base.includes("?") ? "&" : "?";
  if (v.kind === "folder") return `${base}${j}f=${v.id}`;
  if (v.kind === "unfiled") return `${base}${j}f=unfiled`;
  return v.kind === "archived" ? `${base}${j}archived=1` : `${base}${j}responses=1`;
}

/** A stable key for a view (the browser's cache of loaded files). */
export const libraryViewKey = (v: LibraryView) => (v.kind === "folder" ? `f:${v.id}` : v.kind);
