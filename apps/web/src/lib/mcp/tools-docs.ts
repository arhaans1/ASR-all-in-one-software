import "server-only";
import {
  addDocComment,
  appendToDoc,
  canAddDocFiles,
  convertDocx,
  createImportedDoc,
  decodeBase64File,
  docOriginalPath,
  DOC_EXPORT_TYPES,
  docExportFileName,
  docToDocx,
  docToPdf,
  docsStorageAsServer,
  docImagePath,
  storeInlineDocImages,
  type DocsServerStorage,
  downloadDocFile,
  downloadPublicFile,
  serverStorageConfigured,
  cleanDocTitle,
  createDoc,
  deleteDocComment,
  deleteDocForever,
  docOfComment,
  editDocComment,
  docHtmlToMarkdown,
  getDoc,
  listDocComments,
  listDocs,
  listDocVersions,
  moveDoc,
  nameCurrentDocVersion,
  reanchorDocComments,
  restoreDocVersion,
  saveDoc,
  setDocBinned,
  setDocCommenting,
  setDocCommentResolved,
  type DocCommentThread,
  docContentToHtml,
  UserFacingError,
  type DocFormat,
} from "@asr/core";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { docAccess } from "@/lib/docs";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

const formatArg = z.enum(["markdown", "html", "text"]).optional().describe("Format of content: markdown (default; GitHub style with tables and - [ ] checklists), html, or plain text");
const docIdArg = z.uuid().describe("Doc id from list_docs or create_doc");

/**
 * Docs as tools (docs/DOCS.md): the same documents people write in the app's editor. AI apps push copy straight in
 * as an editable doc (Markdown or HTML), read docs back as Markdown, and update or append to them. Runs as the person
 * (row-level security: docs.view reads, docs.edit writes, docs.delete bins), and the audit trigger logs it.
 */
type Deps = { storage?: () => DocsServerStorage | null; download?: typeof downloadPublicFile };

export function docTools(tool: ToolFn, ctx: McpCtx, deps: Deps = {}) {
  const storage = deps.storage ?? (() => (serverStorageConfigured() ? docsStorageAsServer() : null));
  async function account(subAccountId: string | undefined, need: "view" | "edit" | "delete") {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "docs");
    const can = docAccess(a);
    if (need === "edit" && !can.edit) throw new UserFacingError("You can read docs in this client account but not write them.");
    if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs can do that.");
    return a;
  }
  const url = (sub: string, id: string) => `${ctx.origin}/s/${sub}/docs/${id}`;

  // Files are stored with the server key (no Supabase session here) only after the bucket's own insert rule (docs.edit)
  // passed for the person (CLAUDE.md); the doc itself is written as the person.
  async function fileStorage(sub: string): Promise<DocsServerStorage | null> {
    const s = storage();
    if (!s) return null;
    if (!(await ctx.as((tx) => canAddDocFiles(tx, sub)))) throw new UserFacingError("You can read docs in this client account but not write them.");
    return s;
  }
  /** Images inside the content (data: links) go to the doc's folder of the doc-images bucket. */
  async function storeImages(sub: string, docId: string, html: string): Promise<{ html: string; paths: string[]; s: DocsServerStorage | null }> {
    if (!/<img\b[^>]*\ssrc="data:/i.test(html)) return { html, paths: [], s: null };
    const s = await fileStorage(sub);
    if (!s) return { html, paths: [], s: null };
    return { ...(await storeInlineDocImages(html, sub, docId, (path, data) => s.putImage(path, data))), s };
  }
  async function undoImages(stored: { paths: string[]; s: DocsServerStorage | null }) {
    if (stored.s && stored.paths.length) await stored.s.removeImages(stored.paths);
  }

  async function out(sub: string, id: string, format: DocFormat | "none" = "markdown") {
    const d = await ctx.as((tx) => getDoc(tx, sub, id));
    if (!d) throw new UserFacingError("No doc with that id in this client account.");
    return {
      id: d.id,
      title: d.title,
      revision: d.revision,
      source: d.source,
      inBin: !!d.archivedAt,
      folderId: d.folderId,
      libraryFolder: d.libraryFolder,
      createdBy: d.createdByName,
      updatedBy: d.updatedByName,
      createdAt: iso(d.createdAt),
      updatedAt: iso(d.editedAt),
      commentsAllowed: d.allowComments,
      originalFile: d.originalName ? { name: d.originalName, downloadUrl: `${url(sub, d.id)}/original` } : null,
      words: d.text ? d.text.split(/\s+/).filter(Boolean).length : 0,
      ...(format === "none" ? {} : { format, content: format === "html" ? d.html : format === "text" ? d.text : docHtmlToMarkdown(d.html) }),
      url: url(sub, d.id),
    };
  }

  tool(
    "list_docs",
    "A client account's docs (native documents written in the app or pushed in by AI apps), newest change first, with a short preview. query searches titles and text; in_bin lists the bin instead.",
    {
      ...subArg,
      query: z.string().max(100).optional(),
      in_bin: z.boolean().optional(),
      folder_id: z.uuid().optional().describe("Only docs in this Library folder"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ sub_account_id, query, in_bin, folder_id, limit }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const rows = await ctx.as((tx) => listDocs(tx, sub, { query, bin: in_bin, folderId: folder_id, limit }));
      return {
        docs: rows.map((d) => ({ id: d.id, title: d.title, preview: d.snippet, source: d.source, folderId: d.folderId, updatedAt: iso(d.editedAt), updatedBy: d.updatedByName, url: url(sub, d.id) })),
        docsUrl: `${ctx.origin}/s/${sub}/docs`,
      };
    },
    { readOnly: true },
  );

  tool(
    "get_doc",
    "Read a doc: its title, details and content as Markdown (default), HTML or plain text. revision is what update_doc's base_revision checks against.",
    { ...subArg, doc_id: docIdArg, format: formatArg },
    async ({ sub_account_id, doc_id, format }) => {
      const a = await account(sub_account_id, "view");
      return out(a.scope.subAccountId, doc_id, format ?? "markdown");
    },
    { readOnly: true },
  );

  tool(
    "export_doc",
    "Export a doc as a file: docx (Word) or pdf, returned as base64 (with its file name and type) plus a download link for people signed in to the app; or as markdown, html or text (like get_doc). Images in the doc are embedded; comment highlights aren't included.",
    { ...subArg, doc_id: docIdArg, format: z.enum(["docx", "pdf", "markdown", "html", "text"]).describe("docx (Word), pdf, markdown, html or text") },
    async ({ sub_account_id, doc_id, format }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      if (format !== "docx" && format !== "pdf") return out(sub, doc_id, format);
      const d = await ctx.as((tx) => getDoc(tx, sub, doc_id));
      if (!d) throw new UserFacingError("No doc with that id in this client account.");
      const file = format === "docx" ? await docToDocx(d.title, d.html, { download: deps.download }) : await docToPdf(d.title, d.html, { download: deps.download });
      const downloadUrl = `${url(sub, d.id)}/export?format=${format}`;
      if (file.length > 8 * 1024 * 1024) throw new UserFacingError(`The ${format === "pdf" ? "PDF" : "Word file"} is over 8 MB, too big to send here. Download it in the app: ${downloadUrl}`);
      return { id: d.id, title: d.title, revision: d.revision, format, fileName: docExportFileName(d.title, format), mimeType: DOC_EXPORT_TYPES[format], sizeBytes: file.length, base64: file.toString("base64"), downloadUrl };
    },
    { readOnly: true },
  );

  tool(
    "create_doc",
    "Create an editable doc from Markdown (default), HTML or plain text, e.g. landing page copy, a proposal or meeting notes. Headings, bold/italic, lists, - [ ] checklists, tables, links, images (https, or PNG/JPEG/GIF/WebP data: images, which are stored as image files), quotes, code and dividers are kept; anything else is dropped. Without a title, the first heading names it. If a doc with exactly this title already exists (and isn't in the bin), its content is replaced instead (a version of the old content is kept; created: false), unless on_existing is \"new\". Returns the doc's id and link.",
    {
      ...subArg,
      title: z.string().max(200).optional(),
      content: z.string().max(2_000_000).describe("The body"),
      format: formatArg,
      on_existing: z.enum(["update", "new"]).optional().describe("A doc with the same title exists: update it (default) or create another"),
      folder_id: z.uuid().optional().describe("A Library folder to put the doc in"),
      library_folder: z.string().regex(/^[a-z_]{1,40}$/).optional().describe("The Library's top-level folder key (e.g. brand)"),
    },
    async ({ sub_account_id, title, content, format, on_existing, folder_id, library_folder }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      const fmt = format ?? "markdown";
      const wanted = title?.trim() ? cleanDocTitle(title) : null;
      const same =
        wanted && on_existing !== "new"
          ? await ctx.as(async (tx) => (await listDocs(tx, sub, { query: wanted, limit: 200 })).find((d) => d.title === wanted && (folder_id === undefined || d.folderId === folder_id)))
          : undefined;
      const id = same?.id ?? randomUUID();
      const stored = await storeImages(sub, id, docContentToHtml(content, fmt));
      try {
        await ctx.as(async (tx) => {
          if (same) {
            await saveDoc(tx, a.scope, same.id, { html: stored.html });
            await reanchorDocComments(tx, sub, same.id);
            return;
          }
          const body = stored.paths.length ? { content: stored.html, format: "html" as const, source: fmt === "markdown" ? ("markdown" as const) : fmt === "html" ? ("html" as const) : undefined } : { content, format: fmt };
          await createDoc(tx, a.scope, { id, title: wanted, ...body, folderId: folder_id ?? null, libraryFolder: library_folder ?? null });
        });
      } catch (e) {
        await undoImages(stored);
        throw e;
      }
      return { created: !same, ...(await out(sub, id, "none")) };
    },
  );

  tool(
    "import_docx",
    "Import a Word file (.docx, up to 10 MB) or a Google Doc as an editable doc: from a link (a Google Docs link shared as \"Anyone with the link\", a Google Drive or Dropbox share link to a .docx, or a direct https link) or base64. Headings, bold/italic/underline/strikethrough, lists, tables, links, quotes and images come in; comments in the file come in as doc comments on the same text (with replies, resolved ones resolved), each starting with its author's name. The Word file is kept for download (originalFile). Returns the new doc's id and link.",
    {
      ...subArg,
      url: z.string().max(2000).optional().describe("Google Docs link, Drive/Dropbox share link to a .docx, or a public https link"),
      base64: z.string().max(14_000_000).optional().describe("The .docx file as base64 (a data: prefix is fine)"),
      file_name: z.string().max(200).optional().describe("The file's name, e.g. Proposal.docx (names the doc when the file has no title)"),
      title: z.string().max(200).optional().describe("The doc's title (default: the file's title, else its name)"),
      folder_id: z.uuid().optional().describe("A Library folder to put the doc in"),
      library_folder: z.string().regex(/^[a-z_]{1,40}$/).optional().describe("The Library's top-level folder key (e.g. brand)"),
    },
    async ({ sub_account_id, url: link, base64, file_name, title, folder_id, library_folder }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      if (!!link === !!base64) throw new UserFacingError("Pass either url or base64.");
      const got = link ? await downloadDocFile(link, deps.download) : { data: decodeBase64File(base64!), name: "", source: "docx" as const };
      const name = (file_name?.trim() || got.name || "Document.docx").replace(/[\u0000-\u001f]/g, "").slice(0, 200);
      // The Word file and its images are stored with the server key, after the bucket rule passed (fileStorage).
      const s = await fileStorage(sub);
      const docId = randomUUID();
      const imagePaths: string[] = [];
      const storeImage = s
        ? async (webp: Buffer) => {
            const path = docImagePath(sub, docId);
            const link = await s.putImage(path, webp);
            imagePaths.push(path);
            return link;
          }
        : undefined;
      let original: { path: string; name: string } | null = null;
      let made: { id: string; comments: number };
      let converted: Awaited<ReturnType<typeof convertDocx>>;
      try {
        converted = await convertDocx(got.data, { storeImage });
        if (s) {
          original = { path: docOriginalPath(sub, name), name };
          await s.put(original.path, got.data);
        }
        made = await ctx.as((tx) => createImportedDoc(tx, a.scope, converted, { id: docId, title, fileName: name, source: got.source, folderId: folder_id ?? null, libraryFolder: library_folder ?? null, original }));
      } catch (e) {
        if (original) await s!.remove(original.path);
        if (imagePaths.length) await s!.removeImages(imagePaths);
        throw e;
      }
      return {
        created: true,
        commentsImported: made.comments,
        warnings: [...converted.warnings, ...(original ? [] : ["The Word file wasn't kept (file storage isn't set up on this server)."])],
        ...(await out(sub, made.id, "none")),
      };
    },
  );

  tool(
    "update_doc",
    "Change a doc: a new title and/or content, or move it to another Library folder (folder_id) (Markdown by default, or HTML / text). mode replace (default) swaps the whole body; append adds the content at the end; prepend at the start. Pass base_revision (from get_doc) to refuse the change if someone edited the doc since you read it. data: images in the content are stored as image files. A version of the doc is kept in its history. Comments stay: open ones whose quoted text is still in the doc keep their highlight.",
    {
      ...subArg,
      doc_id: docIdArg,
      title: z.string().max(200).optional(),
      content: z.string().max(2_000_000).optional(),
      format: formatArg,
      mode: z.enum(["replace", "append", "prepend"]).optional(),
      base_revision: z.number().int().min(1).optional(),
      folder_id: z.uuid().nullable().optional().describe("Move the doc into this Library folder (ids from list_library); null takes it out of folders (Unfiled)"),
    },
    async ({ sub_account_id, doc_id, title, content, format, mode, base_revision, folder_id }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      if (title === undefined && content === undefined && folder_id === undefined) throw new UserFacingError("Pass a new title, content, folder_id, or a mix.");
      if (title === undefined && content === undefined) {
        await ctx.as((tx) => moveDoc(tx, a.scope, doc_id, { folderId: folder_id ?? null, libraryFolder: null }));
        return out(sub, doc_id, "none");
      }
      const fmt = format ?? "markdown";
      const html = content !== undefined ? docContentToHtml(content, fmt) : undefined;
      // Images go to the doc's own folder, so only once it's known to be in this account.
      const hasImages = html !== undefined && /<img\b[^>]*\ssrc="data:/i.test(html);
      if (hasImages && !(await ctx.as((tx) => getDoc(tx, sub, doc_id)))) throw new UserFacingError("No doc with that id in this client account.");
      const stored = hasImages ? await storeImages(sub, doc_id, html) : { html, paths: [], s: null };
      try {
        await ctx.as(async (tx) => {
          if (base_revision !== undefined) {
            const d = await getDoc(tx, sub, doc_id);
            if (d && d.revision !== base_revision) throw new UserFacingError(`Someone changed this doc since revision ${base_revision} (it's at ${d.revision} now). Read it again with get_doc.`);
          }
          if (stored.html !== undefined && (mode === "append" || mode === "prepend")) {
            await appendToDoc(tx, a.scope, doc_id, stored.html, "html", mode === "append" ? "end" : "start");
            if (title !== undefined) await saveDoc(tx, a.scope, doc_id, { title });
          } else {
            await saveDoc(tx, a.scope, doc_id, { title, html: stored.html, baseRevision: base_revision });
          }
          // Markdown and text have no comment highlights: open comments whose text is still there get theirs back.
          if (content !== undefined) await reanchorDocComments(tx, sub, doc_id);
          if (folder_id !== undefined) await moveDoc(tx, a.scope, doc_id, { folderId: folder_id, libraryFolder: null });
        });
      } catch (e) {
        await undoImages(stored);
        throw e;
      }
      return out(sub, doc_id, "none");
    },
  );

  tool(
    "delete_doc",
    "Move a doc to the bin (it can be restored with restore_doc). With forever: true, a doc already in the bin is deleted for good with its history. Ask the user first.",
    { ...subArg, doc_id: docIdArg, forever: z.boolean().optional() },
    async ({ sub_account_id, doc_id, forever }) => {
      const a = await account(sub_account_id, "delete");
      const sub = a.scope.subAccountId;
      if (forever) {
        const { originalPath } = await ctx.as((tx) => deleteDocForever(tx, sub, doc_id));
        // The imported Word file and the doc's images go too (server key, after the person's own delete went through:
        // CLAUDE.md).
        const s = storage();
        if (originalPath) await s?.remove(originalPath);
        await s?.removeDocImages(sub, doc_id).catch((e: unknown) => console.error("doc images cleanup failed", e));
        return { deleted: true, id: doc_id };
      }
      await ctx.as((tx) => setDocBinned(tx, a.scope, doc_id, true));
      return { inBin: true, id: doc_id };
    },
    { destructive: true },
  );

  tool(
    "restore_doc",
    "Take a doc out of the bin.",
    { ...subArg, doc_id: docIdArg },
    async ({ sub_account_id, doc_id }) => {
      const a = await account(sub_account_id, "delete");
      await ctx.as((tx) => setDocBinned(tx, a.scope, doc_id, false));
      return out(a.scope.subAccountId, doc_id, "none");
    },
  );

  tool(
    "list_doc_versions",
    "A doc's version history, newest first: a version per 10 minutes of each person's editing, named versions, and the doc before each restore.",
    { ...subArg, doc_id: docIdArg },
    async ({ sub_account_id, doc_id }) => {
      const a = await account(sub_account_id, "view");
      const rows = await ctx.as((tx) => listDocVersions(tx, a.scope.subAccountId, doc_id));
      return { versions: rows.map((v) => ({ id: v.id, revision: v.revision, title: v.title, label: v.label, by: v.createdByName, at: iso(v.updatedAt), preview: v.text })) };
    },
    { readOnly: true },
  );

  tool(
    "save_doc_version",
    "Keep the doc as it is now as a named version (e.g. \"Sent to client\"), so it can be found and restored later.",
    { ...subArg, doc_id: docIdArg, name: z.string().min(1).max(100) },
    async ({ sub_account_id, doc_id, name }) => {
      const a = await account(sub_account_id, "edit");
      await ctx.as((tx) => nameCurrentDocVersion(tx, a.scope, doc_id, name));
      return { saved: true, name };
    },
  );

  tool(
    "restore_doc_version",
    "Put a doc back to an earlier version (from list_doc_versions). The doc as it is now is kept in the history first.",
    { ...subArg, doc_id: docIdArg, version_id: z.uuid() },
    async ({ sub_account_id, doc_id, version_id }) => {
      const a = await account(sub_account_id, "edit");
      await ctx.as(async (tx) => {
        await restoreDocVersion(tx, a.scope, doc_id, version_id);
        await reanchorDocComments(tx, a.scope.subAccountId, doc_id);
      });
      return out(a.scope.subAccountId, doc_id, "none");
    },
  );

  // ── Comments (docs/DOCS.md "Comments") ─────────────────────────────────────────────────────────────────────────
  const commentIdArg = z.uuid().describe("A comment id from list_doc_comments (a thread's id or a reply's)");
  const threadOut = (sub: string, docId: string, t: DocCommentThread) => ({
    id: t.id,
    quote: t.quote,
    onWholeDoc: !t.quote,
    textStillInDoc: t.quote ? t.anchored : null,
    body: t.body,
    by: t.createdByName,
    at: iso(t.createdAt),
    edited: !!t.editedAt,
    mentions: t.mentions.map((m) => m.name),
    resolved: !!t.resolvedAt,
    resolvedBy: t.resolvedByName,
    replies: t.replies.map((r) => ({ id: r.id, body: r.body, by: r.createdByName, at: iso(r.createdAt), edited: !!r.editedAt, mentions: r.mentions.map((m) => m.name) })),
    url: `${url(sub, docId)}?comment=${t.id}`,
  });
  async function commentsOut(sub: string, docId: string, includeResolved = true) {
    const threads = await ctx.as((tx) => listDocComments(tx, sub, docId));
    return { threads: threads.filter((t) => includeResolved || !t.resolvedAt).map((t) => threadOut(sub, docId, t)) };
  }
  async function threadOf(sub: string, commentId: string) {
    const found = await ctx.as((tx) => docOfComment(tx, sub, commentId));
    if (!found) throw new UserFacingError("No comment with that id in this client account.");
    return found;
  }

  tool(
    "list_doc_comments",
    "A doc's comments, Google Docs style: threads on a piece of text (quote: the text it's on; textStillInDoc false once that text was deleted) or on the whole doc, each with its replies, @mentions and whether it's resolved. Oldest first.",
    { ...subArg, doc_id: docIdArg, include_resolved: z.boolean().optional().describe("Also list resolved threads (default true)") },
    async ({ sub_account_id, doc_id, include_resolved }) => {
      const a = await account(sub_account_id, "view");
      return commentsOut(a.scope.subAccountId, doc_id, include_resolved ?? true);
    },
    { readOnly: true },
  );

  tool(
    "add_doc_comment",
    "Comment on a doc. With quote, the comment is on that text (it's highlighted in the doc for everyone): quote the text exactly as it appears in the doc, within one paragraph, heading, list item or table cell (the first place it appears is used). Without quote, the comment is on the whole doc. Write \"@Full Name\" to mention someone who works in the account (they're alerted in the app and by email). Anyone who can read the doc can comment, unless its comments are off.",
    { ...subArg, doc_id: docIdArg, body: z.string().min(1).max(10_000), quote: z.string().max(2_000).optional() },
    async ({ sub_account_id, doc_id, body, quote }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const made = await ctx.as((tx) => addDocComment(tx, a.scope, doc_id, { body, quote: quote ?? null, anchor: !!quote }));
      const thread = (await commentsOut(sub, doc_id)).threads.find((t) => t.id === made.id);
      return { added: true, ...thread };
    },
  );

  tool(
    "reply_doc_comment",
    "Reply in a doc comment thread (comment_id: the thread or any reply in it). A reply reopens a resolved thread. \"@Full Name\" mentions someone.",
    { ...subArg, comment_id: commentIdArg, body: z.string().min(1).max(10_000) },
    async ({ sub_account_id, comment_id, body }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { docId, threadId } = await threadOf(sub, comment_id);
      const made = await ctx.as((tx) => addDocComment(tx, a.scope, docId, { body, parentId: threadId }));
      return { replied: true, id: made.id, thread: (await commentsOut(sub, docId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "edit_doc_comment",
    "Change the text of one of your own comments or replies.",
    { ...subArg, comment_id: commentIdArg, body: z.string().min(1).max(10_000) },
    async ({ sub_account_id, comment_id, body }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { docId, threadId } = await threadOf(sub, comment_id);
      await ctx.as((tx) => editDocComment(tx, a.scope, comment_id, body));
      return { edited: true, thread: (await commentsOut(sub, docId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "resolve_doc_comment",
    "Resolve a doc comment thread (its highlight is hidden; it moves to Resolved), or reopen it with resolved: false. comment_id: the thread or any reply in it.",
    { ...subArg, comment_id: commentIdArg, resolved: z.boolean().optional().describe("false reopens (default true)") },
    async ({ sub_account_id, comment_id, resolved }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { docId } = await threadOf(sub, comment_id);
      const { threadId } = await ctx.as((tx) => setDocCommentResolved(tx, sub, comment_id, resolved ?? true));
      return { resolved: resolved ?? true, thread: (await commentsOut(sub, docId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "delete_doc_comment",
    "Delete a doc comment: a thread goes with its replies (and its highlight leaves the doc); a reply goes alone. Your own comments, or anyone's if you can delete docs. Ask the user first.",
    { ...subArg, comment_id: commentIdArg },
    async ({ sub_account_id, comment_id }) => {
      const a = await account(sub_account_id, "view");
      const res = await ctx.as((tx) => deleteDocComment(tx, a.scope.subAccountId, comment_id));
      return { deleted: true, id: comment_id, threadDeleted: res.threadDeleted, docId: res.docId };
    },
    { destructive: true },
  );

  tool(
    "set_doc_commenting",
    "Turn a doc's comments on or off. Off (view only): nobody can add comments or replies; the comments already there stay. Needs edit rights on docs.",
    { ...subArg, doc_id: docIdArg, allow: z.boolean() },
    async ({ sub_account_id, doc_id, allow }) => {
      const a = await account(sub_account_id, "edit");
      await ctx.as((tx) => setDocCommenting(tx, a.scope, doc_id, allow));
      return { commentsAllowed: allow, id: doc_id };
    },
  );
}
