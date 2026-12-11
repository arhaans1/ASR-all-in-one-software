---
title: Docs
summary: Write and share documents inside the account, Google Docs style, with autosave, version history, comments and mentions, Word and Google Docs import, Word and PDF download, and an Archived list for deleted docs.
area: docs
position: 280
---

Docs is a simple document editor inside the client account (spreadsheets are in [Sheets](/help/sheets), on the same menu item). Write strategy notes, scripts, copy or SOPs, paste from
Google Docs or Word, import Word files and Google Docs, comment and mention teammates, and download as Word or PDF. AI
apps connected to the account can create and update docs too.

Docs live in the account's [Library](/help/library), in folders next to your other files. Open **Library** in the left
menu, go to a folder and click **New file** → **Document** to start one. **Search the Library** finds docs by their
title or text, in any folder. (Old links to the Docs list open the Library; links to a doc still open the doc.)

## Who can use it

The **Docs** module must be on the account's plan.

| Permission | What it allows | Who has it |
| --- | --- | --- |
| Open docs and sheets (`docs.view`) | Read docs, see version history, comment | Every agency role, account owners and admins, and team members given Docs |
| Write and edit docs and sheets (`docs.edit`) | Create, import, edit, name and restore versions, turn comments on or off | Same as above |
| Delete docs and sheets (`docs.delete`, sensitive) | Delete docs (they move to Archived), restore them, delete forever, delete anyone's comments | Agency owners, admins and managers, account owners and admins; others only if given it |

People who can only view see the doc without the formatting bar, marked **View only**. Clients use Docs in their own
account with the same permissions.

## Create a doc

1. In the [Library](/help/library), open a folder, click **New file** and choose **Document**: the doc is made in that
   folder and opens.
2. Type a **Title** (it starts as "Untitled document").
3. Start writing, or paste from Google Docs or Word. Headings, bold, italic, underline, lists, links and tables are
   kept when you paste.

### Autosave

Docs save on their own a moment after you stop typing, and at least every few seconds while you type. Press
**Ctrl+S** (Cmd+S on Mac) to save at once. If you try to leave with **Unsaved changes**, you are asked first.

If someone else saved the doc while you were editing, you see "Someone else saved this doc while you were editing.
Your latest changes aren't saved." Choose **Load their version** or **Keep mine**.

## Formatting

The toolbar has:

- **Text style**: **Normal text** and **Heading 1** to **Heading 4**.
- **Bold**, **Italic**, **Underline**, **Strikethrough**, **Highlight**, **Clear formatting**.
- **Link** (Ctrl+K), **Align left**, **Align centre**, **Align right**.
- **Bulleted list**, **Numbered list**, **Checklist**, **Quote**, **Code block**, **Divider**.
- **Table**: add and remove rows and columns, a header row, and merged cells.
- **Image**: by link, from the [Library](/help/library), or **Upload** from your computer. You can also paste or drop
  images (a screenshot, for example). PNG, JPEG, GIF and WebP images up to 10 MB each are added; they're saved as
  image files (made upright and at most 2000 px wide, with camera and location details removed), and the doc keeps
  a link to them.
- **Undo** and **Redo**.

Markdown shortcuts work as you type: `# ` for a heading, `- ` for a list, `[ ] ` for a checklist, `> ` for a quote, and
three backticks for code.

## Comments and mentions

1. Select some text and choose **Comment** (the floating button, the toolbar's **Add comment** button, or
   **Ctrl+Alt+M**). To comment on the whole doc, use the box at the bottom of the **Comments** panel ("Comment on the
   whole doc…").
2. Type your comment. Type "@" and a name to mention someone who works in the account (its team or the agency's).
3. Others can **Reply**, **Resolve** or **Reopen** a thread, and you can **Edit** or delete your own comments.

Things to know:

- Commented text is highlighted. The highlight moves with the text as people edit. If the text is deleted, the thread
  stays and is marked "(this text was removed)".
- The panel has **Open** and **Resolved** lists. Clicking highlighted text opens its thread.
- People mentioned get an alert in the app and by email. The doc's creator is alerted about new comments, and people
  in a thread about replies.
- Anyone who can view a doc can comment. Editors can untick **Allow comments** to turn comments off for a doc ("Comments
  are turned off for this doc."). Existing comments stay.
- People with "Delete docs" can delete anyone's comments. Deleting a thread deletes its replies.

## Version history

1. Open a doc and click the history button to open **Version history**.
2. A version is kept for every 10 minutes of each person's editing (the newest 100 are kept).
3. To mark the doc as it is now, type a **Version name** and click **Save named version**.
4. Click a version to preview it, then **Restore this version**. The doc as it is now is kept in the history first.

## Import Word files and Google Docs

1. In a Library folder, click **New file** → **Import a document…**. The doc goes into that folder.
2. Choose one of:
   - a Word file (.docx, up to 10 MB),
   - **Or a Google Docs link**: paste a link to a Google Doc shared as "Anyone with the link",
   - **Pick a Google Doc from Drive** (where your platform has set up Google Drive): sign in to Google and pick the doc.
     Any sharing setting works because it uses your own Google sign-in.
3. The document becomes an editable doc with its headings, formatting, lists, tables, links, images and comments.

Details:

- Word comments (and their replies and resolved state) come in as doc comments on the same text, each starting with
  its author's name. Nobody is alerted.
- Images come in as image files, like uploaded ones (up to 200 per file). Images in formats that can't be shown are
  skipped with a note (they are still in the original file).
- The original Word file is kept. On the doc, **Original Word file** (or **Original (Google Doc as Word)**) downloads
  it.
- Old .doc files aren't supported: save as .docx first.

## Download (export)

On a doc, click **Download** and choose **Word (.docx)** or **PDF** (A4). Formatting, lists, checklists, quotes, tables
and images are included; comment highlights are not.

For text in Indian scripts, **Print** in the editor (your browser's print, showing only the page; choose **Save as
PDF**) usually gives the best PDF.

Markdown export is available to AI apps through the MCP connector (`export_doc`).

## Deleting and Archived

- On a doc, click **Delete** (needs "Delete docs"). It moves to **Archived** in the Library (top right), and you're taken
  back to its folder. In the Library, a doc's menu has **Delete** too; it asks first.
- An archived doc is read-only ("This doc is archived (deleted). Restore it to edit it again.").
- From its menu under **Archived**, **Restore** brings it back. **Delete forever** removes the doc, its version
  history, its images and any kept Word file. This can't be undone, and only archived docs can be deleted forever.

## How it connects

- **Library**: docs are files in [Library](/help/library) folders (**New file** → **Document**, rename, move, delete
  and restore there), and you insert images from the Library.
- **Project Studio**: client-reviewed drafts and AI generators live in [Project Studio](/help/project-studio); Docs is
  for everyday documents.
- **AI apps**: an AI app connected with the [MCP connector](/help/mcp-connector) can write copy straight into a doc.

## Use it from AI apps (MCP)

- `list_docs`: docs, newest first, with previews; search, or list archived docs.
- `get_doc`: a doc as Markdown, HTML or text, with its revision.
- `create_doc`: a new doc from Markdown, HTML or text (a doc with exactly the same title is updated instead unless
  asked for a new one).
- `update_doc`: change the title or content (replace, append or prepend), or move the doc to a Library folder
  (`folder_id`).
- `import_docx`: import a Word file or Google Doc from a link or file, with its comments.
- `export_doc`: Word, PDF, Markdown, HTML or text.
- `delete_doc` and `restore_doc`: delete (moves to Archived, or delete forever), or restore.
- `list_doc_versions`, `save_doc_version`, `restore_doc_version`: version history.
- `list_doc_comments`, `add_doc_comment`, `reply_doc_comment`, `edit_doc_comment`, `resolve_doc_comment`,
  `delete_doc_comment`: comments.
- `set_doc_commenting`: turn comments on or off for a doc.

The same permissions apply as in the app.

## Troubleshooting

- **"Couldn't save. Check your connection; we'll keep trying."** Your changes are kept in the editor and saved when the
  connection is back.
- **"Someone else saved this doc while you were editing."** Choose **Load their version** or **Keep mine**.
- **"You can view this doc but not edit it."** You need "Write and edit docs".
- **"This document is too long (over 2 MB). Split it into several docs, or move big images into the Library."** Split
  the doc.
- **"That file isn't an image we can add (PNG, JPEG, GIF or WebP)."** or **"Images can be up to 10 MB."** Use a
  PNG, JPEG, GIF or WebP image under 10 MB.
- **"Word files can be up to 10 MB."** or **"That Word file is too big to import."** Use a smaller file.
- **"That's an old Word file (.doc). Open it in Word or Google Docs and save it as .docx, then import that."**
- **"That file isn't a Word document (.docx)."** or **"That Word file couldn't be read. Is it damaged?"** Open and
  re-save the file in Word or Google Docs.
- **"Google didn't let us open that file."** Share the Google Doc as "Anyone with the link", or use **Pick a Google Doc
  from Drive**.
- **"Comments are off for this doc."** An editor can tick **Allow comments**.
- **"Select the text you want to comment on first."** Highlight text before choosing Comment, or comment on the whole
  doc.
- **"Only people who can delete docs and sheets can delete or restore them."** Ask an account admin.
- **"Delete the doc first (it moves to Archived), then delete it forever."** Only archived docs can be deleted forever.
