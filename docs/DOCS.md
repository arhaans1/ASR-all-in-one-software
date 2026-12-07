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

## Data

- `docs`: one row per doc, scoped by `agency_id` / `sub_account_id` (composite foreign key, RLS, `audit`,
  `set_updated_at`). The body is **sanitized HTML** in a fixed set of tags (`@asr/core` `doc-format.ts`), the same
  set the editor writes, so the editor, print, Markdown and (later) Word export only meet those tags. `text` is the
  plain text, for search and previews. `revision` goes up by one on every save. `updated_by` is set by the database
  (`app.docs_before_write`), so "last edited by" can't be faked; the same trigger keeps a doc in its account and only
  lets `docs.delete` move it to the bin and back.
- `folder_id` / `library_folder`: where the doc sits in the Library. `folder_id` will point at `media_folders`
  (the Library's table); the foreign key is added in a later migration once that table is in production.
- `original_path` / `original_name`: an imported file kept for download (private `docs` bucket, import PR).
- `doc_versions`: snapshots. A save updates the newest snapshot if the same person made it less than 10 minutes ago
  and it has no name; otherwise it starts a new one. Named versions, "Before restore" and imports are always new.
  The newest 100 per doc are kept (`app.doc_versions_prune`, as the definer, so editors can't delete history).
  Updates to a snapshot aren't audited (the doc's own audit row records the save).

Migrations: `0800_docs.sql` (tables), `0801_docs_fns.sql` (catalog keys, feature, RLS, triggers).

## Editor

`<DocEditor subAccountId doc canEdit canPickMedia />` (`apps/web/src/components/docs/doc-editor.tsx`), on TipTap:
headings 1–4, bold, italic, underline, strikethrough, highlight, links, alignment, bulleted / numbered lists,
checklists, tables (add / remove rows and columns, header row, merge), images (link, media library, or pasted /
dropped up to 1 MB), quotes, code blocks, dividers, undo / redo, Markdown shortcuts (`# `, `- `, `[ ] `, `> `,
` ``` `). Pasting from Google Docs or Word keeps headings, bold / italic / underline, lists, links and tables
(Word's Office markup and Google's `docs-internal-guid` wrapper are dropped).

- **Autosave**: 1.2 s after the last change, at least every 8 s while typing, Ctrl/Cmd+S saves now, and leaving with
  unsaved changes asks first. Each save sends the revision it was made on; if someone else saved in between, the
  save is refused and the editor offers "Load their version" or "Keep mine".
- **Print / PDF**: the browser's print, with print styles that show only the page.
- Pages: `/s/<id>/docs` (list, search, bin), `/s/<id>/docs/<docId>` (editor), `/s/<id>/docs/<docId>/history`
  (versions: preview, name, restore).
- Embedding (Library): load the doc with `getDoc(tx, subAccountId, docId)` under `asUser`, work out `docAccess(ctx)`
  (`apps/web/src/lib/docs.ts`) and render `<DocEditor>`; create docs with `createDoc(tx, scope, { title, content,
  format, folderId, libraryFolder })`.

## MCP tools

Same access as the app (the person's own RLS); `requireModuleAccess(a, "docs")` plus the `docs.*` keys.

| Tool | What it does |
|---|---|
| `list_docs` | Docs, newest change first, with previews; `query`, `in_bin`, `folder_id`. |
| `get_doc` | Title, details, `revision` and content as `markdown` (default), `html` or `text`. |
| `create_doc` | From Markdown (default), HTML or text; no title → the first heading. A live doc with exactly the same title is updated instead (`created: false`) unless `on_existing: "new"`. `folder_id`, `library_folder`. |
| `update_doc` | New `title` and/or `content`; `mode` replace (default), append or prepend; `base_revision` refuses the change if the doc moved on. |
| `delete_doc` | To the bin; `forever: true` deletes a binned doc for good. |
| `restore_doc` | Out of the bin. |
| `list_doc_versions`, `save_doc_version`, `restore_doc_version` | History, a named version of the doc as it is now, restore (the current doc is kept first). |

Markdown is GitHub style: tables, `- [ ]` / `- [x]` checklists, `~~strike~~`; `==highlight==` comes back for
highlighted text. Underline has no Markdown form and reads back as plain text.

## Coming next

- Import Word (.docx) and Google Docs into native docs (original kept for download), export to Word and PDF, MCP
  `import_docx` / `export_doc`.
- Library folders by path (`folder_path`) once the Library's folders are in production; images uploaded to Storage
  instead of inline.
