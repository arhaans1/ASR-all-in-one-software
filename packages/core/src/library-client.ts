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

/** The MIME type for a document by its file name, when the browser didn't say (it often leaves PPT / DOCX empty). */
export function libraryDocMime(fileName: string, given: string): LibraryDocMime | null {
  if (isLibraryDocMime(given)) return given;
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  const hit = Object.entries(LIBRARY_DOC_MIMES).find(([, v]) => v.ext === ext);
  return hit ? (hit[0] as LibraryDocMime) : null;
}

/** The accept list for the Library's file input. */
export const LIBRARY_ACCEPT = ["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", ".pdf", ".docx", ".pptx", ".ppt", ".xlsx"].join(",");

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
