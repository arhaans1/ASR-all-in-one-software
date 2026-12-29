# Docs

Native documents, Google Docs style: write in the app, paste from Google Docs or Word, or have an AI app push copy
straight in over MCP. A doc is also a file item of the Library (docs/ONBOARDING-REVAMP.md §4), which embeds the editor.

## Who can do what

| Key | What | Who has it |
|---|---|---|
| `docs.view` | Open and read docs, see version history | Every agency role, account owners and admins; team members when given Docs |
| `docs.edit` | Create docs, edit, name and restore versions | Same as view |
| `docs.delete` (sensitive) | Move docs to the bin, restore, delete for good | Agency owner, admin, manager; account owner and admin; others only if granted |

The `docs` feature gates the module (on by default). Team members get Docs like any module (Team → modules), which
gives them view and edit; delete has to be granted on its own. People with view only see the doc without the
formatting bar ("View only"). Clients use Docs in their own client account with the same keys.

Platform staff with a live support grant, and the platform owner during an owner visit (docs/HIERARCHY.md "Platform
owner visits"), get all three in the granted account, as in other modules: every `docs.*` check (the docs and sheets
tables, their comments and versions, the `docs` and `doc-images` buckets, and the triggers' archive checks) reads
`app.can(sub, key) OR app.platform_sub_access(sub)` (migration 1487). Before that, Docs showed during a visit but
the database refused it, so the Library's "Open in Docs" failed with "The file couldn't be saved".

## Data

- `docs`: one row per doc, scoped by `agency_id` / `sub_account_id` (composite foreign key, RLS, `audit`,
  `set_updated_at`). The body is **sanitized HTML** in a fixed set of tags (`@asr/core` `doc-format.ts`), the same
  set the editor writes, so the editor, print, Markdown and (later) Word export only meet those tags. `text` is the
  plain text, for search and previews. `revision` goes up by one on every save. `updated_by` is set by the database
  (`app.docs_before_write`), so "last edited by" can't be faked; the same trigger keeps a doc in its account and only
  lets `docs.delete` move it to the bin and back.
- `folder_id` / `library_folder`: where the doc sits in the Library. `folder_id` points at `media_folders` of the same
  account (`docs_folder_fk`, `ON DELETE SET NULL (folder_id)`, migration 0876); null means Unfiled. `library_folder` is
  the older fixed-folder key, kept for reading only. See docs/SHEETS.md "In the Library".
- `original_path` / `original_name`: an imported Word file kept for download (private `docs` bucket, see "Import and
  export").
- `doc_versions`: snapshots. A save updates the newest snapshot if the same person made it less than 10 minutes ago
  and it has no name; otherwise it starts a new one. Named versions, "Before restore" and imports are always new.
  The newest 100 per doc are kept (`app.doc_versions_prune`, as the definer, so editors can't delete history).
  Updates to a snapshot aren't audited (the doc's own audit row records the save).

- `edited_at`: when the title or text last changed (shown as "Edited by … ago"); `updated_at` also moves for comment
  highlights, moves and settings. A save that only adds or removes comment highlights doesn't change `edited_at` or
  `updated_by` and makes no version.

Migrations: `0800_docs.sql` (tables), `0801_docs_fns.sql` (catalog keys, feature, RLS, triggers),
`0802_doc_comments.sql` (comments, `edited_at`, `allow_comments`), `0803_doc_comments_fns.sql` (comments' RLS and
functions), `0804_docs_storage.sql` (the `docs` Storage bucket and its rules), `0805_doc_images.sql` (the
`doc-images` Storage bucket and its rules).

## Editor

`<DocEditor subAccountId doc canEdit canPickMedia comments />` (`apps/web/src/components/docs/doc-editor.tsx`), on TipTap:
headings 1–4, bold, italic, underline, strikethrough, highlight, links, alignment, bulleted / numbered lists,
checklists, tables (add / remove rows and columns, header row, merge), images (link, media library, upload, or pasted /
dropped up to 10 MB, see "Images"), quotes, code blocks, dividers, undo / redo, Markdown shortcuts (`# `, `- `, `[ ] `, `> `,
` ``` `). Pasting from Google Docs or Word keeps headings, bold / italic / underline, lists, links and tables
(Word's Office markup and Google's `docs-internal-guid` wrapper are dropped).

- **Autosave**: 1.2 s after the last change, at least every 8 s while typing, Ctrl/Cmd+S saves now, and leaving with
  unsaved changes asks first. Each save sends the revision it was made on; if someone else saved in between, the
  save is refused and the editor offers "Load their version" or "Keep mine".
- **Print / PDF**: the browser's print, with print styles that show only the page.
- Pages: `/s/<id>/docs` (list, search, bin), `/s/<id>/docs/<docId>` (editor), `/s/<id>/docs/<docId>/history`
  (versions: preview, name, restore).
- **Images**: uploaded, pasted and dropped images are stored in the public Storage bucket `doc-images`, in the doc's
  folder (`<account>/<doc>/<random>.webp`, migration 0805), and the doc keeps only their link. `uploadDocImageAction`
  re-encodes each one first (`prepareDocImage` in `packages/core/src/doc-images.ts`: WebP, animated GIFs stay animated,
  turned upright, at most 2000 px wide, camera and location metadata dropped; anything but PNG / JPEG / GIF / WebP is
  refused), then uploads it as the person (storage rules: `docs.edit` adds, `docs.view` lists, `docs.delete` removes).
  Like the media library, a link works for anyone who has it; the random name is what keeps it private. "Delete
  forever" removes the doc's images (every version's). Images already inside older docs (`data:`) still show.
  A Word file's images go to the new doc's folder while it's converted (`convertDocx(data, { storeImage })`), and
  `data:` images sent through the MCP (`create_doc`, `update_doc`) are moved there by `storeInlineDocImages` (each image
  once, at most 50 a save; one that can't be read or stored stays inside the doc). The MCP has no Supabase session, so it
  stores them with the server key only after the bucket's insert rule (`app.can(…, 'docs.edit')`) passed for the person,
  and removes them again if the doc isn't saved (CLAUDE.md).
- Embedding (Library): load the doc with `getDoc(tx, subAccountId, docId)` under `asUser`, work out `docAccess(ctx)`
  (`apps/web/src/lib/docs.ts`) and render `<DocEditor>` (pass `comments` from `listDocComments` and
  `docMentionCandidates` for the comments panel, as `docs/[docId]/page.tsx` does); create docs with `createDoc(tx, scope, { title, content,
  format, folderId, libraryFolder })`.

## Comments

Google Docs style: select text and choose **Comment** (the floating button, the toolbar's comment button, or
Ctrl/Cmd+Alt+M), or comment on the whole doc at the bottom of the panel. Threads have replies (one level), @mentions,
resolve / reopen, edit and delete. The panel lists Open and Resolved threads; clicking highlighted text opens its
thread, and an alert's link (`?comment=<thread id>`) opens it too.

- **Anchors live in the doc.** A thread on text is a comment mark in the doc itself, `<span data-comment="<thread
  id>">`, the only span the doc format keeps. The editor keeps it in its document model (`components/docs/
  comment-mark.ts`), so the highlight moves with the text as anyone edits, survives copy-edits around it, and is gone
  only when its text is deleted (the thread stays, marked "this text was removed"). `doc_comments.quote` keeps the
  text as it was, for the panel and for finding it again: when an AI app replaces the content (Markdown has no
  highlights) or a version is restored, open threads whose text is still there get their highlight back
  (`reanchorDocComments`). Only open threads are highlighted; resolving keeps the mark (unstyled) so reopening brings
  it back. Pasted text drops highlights copied from elsewhere.
- **Saving highlights.** Editors save highlights with the doc's autosave. People who can only view save them through
  `app.doc_save_comment_marks(doc, html, base_revision)`, which accepts the doc as it is (same revision) with only
  comment marks added or removed (`app.doc_strip_comment_marks`). A save refused because someone else saved in
  between is merged automatically when the other save only changed highlights (marks don't move positions, so theirs
  are mapped onto the unsaved edits); otherwise the usual "Load their version / Keep mine". The panel checks for new
  comments every 20 s (and on focus); viewers then also see the latest doc.
- **Who can do what** (RLS on `doc_comments`, `app.doc_comments_before_write`): anyone with `docs.view` comments,
  replies, resolves and reopens, unless the doc's comments are off (`docs.allow_comments`, switched by editors: "View
  only" for comments; the ones there stay) or it's in the bin. People edit and delete their own comments;
  `docs.delete` (agency owner / admin / manager, account owner / admin) deletes anyone's. A thread's replies go with
  it, and so does its highlight. Works the same for the agency team and the client's own team.
- **Mentions and alerts.** "@Full Name" of anyone who works in the account (its team and the agency's, with
  `docs.view`; `app.doc_mention_candidates`, names only) is a mention (`doc_comments.mentions`). After each comment
  `app.notify_doc_comment` alerts, through team notifications (in the app, and by email from the every-minute tick):
  the people mentioned (`doc_mention`), and for a new comment the doc's creator, for a reply the others in the thread
  (`doc_comment`), when they're on the account (docs/PUSH.md "Who gets an account's alerts"). Each person once per comment; never the writer. Editing a comment alerts people newly mentioned.

## Import and export

**Import** ("Import" on the Docs list; MCP `import_docx`): a Word file (.docx, up to 10 MB), a Google Docs link shared
as "Anyone with the link" (its Word export is downloaded), or, where Google Drive is set up, a Google Doc picked from
the person's Drive (exported with their own Google sign-in, so any sharing works). `@asr/core` `doc-import.ts`:

- The file is converted with mammoth into the editor's tags: headings (Title → h1, Subtitle → h2, Heading 1–4),
  bold, italic, underline, strikethrough, lists, tables, links, quotes. Old `.doc` files are refused with a hint.
- Images are stored like uploaded ones (see "Images": WebP, at most 2000 px wide, up to 200 per file, in the new doc's
  folder of `doc-images`; the doc's id is chosen before it's converted). Without file storage, or if storing one fails,
  they're re-encoded (WebP, at most 1400 px wide) and kept inside the doc up to about 1.2 MB in total; the rest are
  skipped with a note (they're still in the original file).
- Comments come in as doc comments on the same text: the comment ranges are written into the document as markers
  before converting, then become highlights. Replies and resolved state come from `commentsExtended.xml` (Word 2013+
  and Google Docs). They're written by the person who imported, each starting with its author's name ("Asha Rao
  (Word): …"). Nobody is alerted.
- The title is the file's own title, else its name.
- The Word file is kept in the private `docs` Storage bucket at `<sub_account_id>/<random>/<name>.docx`
  (`original_path`), uploaded with the person's session (storage rules: `docs.view` downloads, `docs.edit` adds,
  `docs.delete` removes); "Original Word file" on the doc downloads it through a one-minute signed link
  (`/s/<sub>/docs/<doc>/original`). Deleting a doc for good removes it. The MCP endpoint has no Supabase session, so
  `import_docx` stores the file with the server key after `app.can(sub, 'docs.edit')` passed for the person (the
  bucket's own insert rule), and removes it again if the doc can't be created (CLAUDE.md).

A Word file already in the Library opens the same way: **Open in Docs** in its preview or its menus makes a doc of it
in the same folder (docs/ONBOARDING-REVAMP.md §4 "Word files"); the Library's preview of a .docx uses the same
converter.

**Export** ("Download" on the doc → Word or PDF; MCP `export_doc`; `@asr/core` `doc-export.ts`): the doc's HTML is read
into blocks once and written as a Word file (the `docx` library: headings, formatting, highlight, links, bullet and
numbered lists (each counting from its own start), checklists as ☑/☐, quotes in Word's "Quote" style, code, tables,
images) or an A4 PDF (pdfmake, with its Roboto font embedded: Latin, Greek, Cyrillic and ₹; text in Indian scripts
prints best with "Print / PDF" in the editor, the browser's print). Images inside the doc are embedded as they are;
images from links are downloaded like any outside file (public https only, at most 30, re-encoded, at most 1600 px
wide), and one that can't be fetched becomes its link. Comment highlights aren't exported. The download route
(`/s/<sub>/docs/<doc>/export?format=docx|pdf`) runs as the person (`docs.view`). pdfmake runs unbundled
(`serverExternalPackages`) and is loaded on the first PDF only. It stays on 0.2: its pdfkit fork is CommonJS throughout,
while pdfmake 0.3's pdfkit `require()`s ESM-only packages, which the Vercel runtime refuses (that took down every route
once). Code uses Roboto too: the built-in PDF fonts would be read from disk; nothing is fetched or read while rendering.

## MCP tools

Same access as the app (the person's own RLS); `requireModuleAccess(a, "docs")` plus the `docs.*` keys.

| Tool | What it does |
|---|---|
| `list_docs` | Docs, newest change first, with previews; `query`, `in_bin`, `folder_id`. |
| `get_doc` | Title, details, `revision` and content as `markdown` (default), `html` or `text`. |
| `create_doc` | From Markdown (default), HTML or text; no title → the first heading. `data:` images are stored in `doc-images`. A live doc with exactly the same title is updated instead (`created: false`) unless `on_existing: "new"`. `folder_id`, `library_folder`. |
| `update_doc` | New `title` and/or `content`; `mode` replace (default), append or prepend; `base_revision` refuses the change if the doc moved on. |
| `import_docx` | A Word file or Google Doc from `url` (Google Docs link, Drive/Dropbox share link, public link) or `base64`, with its comments; `title`, `file_name`, `folder_id`, `library_folder`. Returns `commentsImported`, `warnings` and `originalFile`. |
| `export_doc` | `docx` or `pdf` as base64 with `fileName`, `mimeType` and a `downloadUrl` for the app (up to 8 MB), or `markdown`, `html`, `text`. |
| `delete_doc` | To the bin; `forever: true` deletes a binned doc for good (and its kept Word file). |
| `restore_doc` | Out of the bin. |
| `list_doc_versions`, `save_doc_version`, `restore_doc_version` | History, a named version of the doc as it is now, restore (the current doc is kept first). |
| `list_doc_comments` | Threads (quote, whether its text is still in the doc, resolved) with replies and mentions. |
| `add_doc_comment` | On quoted text (found in the doc and highlighted; within one block) or, without `quote`, on the whole doc. "@Full Name" mentions. |
| `reply_doc_comment`, `edit_doc_comment` | Reply in a thread (reopens it); change your own comment. |
| `resolve_doc_comment` | Resolve, or reopen with `resolved: false`. |
| `delete_doc_comment` | Your own, or anyone's with `docs.delete`; a thread goes with its replies and highlight. |
| `set_doc_commenting` | Comments on or off for a doc (editors). |

Markdown is GitHub style: tables, `- [ ]` / `- [x]` checklists, `~~strike~~`; `==highlight==` comes back for
highlighted text. Underline has no Markdown form and reads back as plain text.

## Coming next

- Done: the Library took over the Docs list (docs/SHEETS.md "In the Library": no Docs tab, old list links redirect,
  import and search in the Library).
