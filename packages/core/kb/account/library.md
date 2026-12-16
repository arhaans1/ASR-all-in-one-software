---
title: Library (files and folders)
summary: The account's Drive-style file area for images, videos and documents, with folder tabs, a folder tree, uploads, preview, move, rename and archive, plus the agency's fixed folder structure for managed accounts.
area: library
position: 270
---

The Library is the client account's shared file space, laid out like Google Drive. It holds brand assets, ads, funnel
images, videos and documents (PDF, Word, PowerPoint and Excel). Images made by Project Studio and files the client
uploads during onboarding are filed here too, and every image picker in the app (pages, emails, courses, social posts,
ads) reads from it.

Open it from **Library** in the left menu, or the **Library** tab on the account's **Dashboard**. Both show the same
Library.

## Who can use it

You can open the Library if you have any of these in the account:

- the **Library** permission ("Open the Library", `media.view`): account owners and admins, and agency owners, admins,
  managers and staff have it;
- one of the modules that use images: **Project Studio**, **Pages & websites**, **Conversations**, **Automations**,
  **Social planner** or **Meta Ads**;
- the **Client onboarding** module (so clients can see and add their files).

Inside the Library everyone with access can view, upload and manage their own folders. The agency's fixed folders have
extra rules (below). The plan can hide the Library for an account.

Other Library permissions in the catalog are "Upload to the Library" (`media.upload`) and "Delete from the Library"
(`media.delete`, sensitive).

## How it is laid out

- **Top tabs** are the top-level folders.
- Clicking a tab shows its inner folders as a **tree on the left** (folders can go up to 12 levels deep).
- On the right you see the current folder's sub-folders and files, with breadcrumbs and a **Grid** / **List** switch
  (your choice is remembered on this device).
- **Unfiled** appears as a tab only while there are files that aren't in a folder yet.
- **Archived** shows files you deleted, so you can bring them back.

## Fixed folders for managed accounts

When your agency manages the account, it gets the agency's **Library folder template** when the account is created.
Your agency sets this up under Agency settings → **Client delivery** → **Library folders** (see
[Client delivery](/help/client-delivery)). A typical structure is:

| Tab | Inner folders |
| --- | --- |
| 01 Ads | Image Ads, Video Ads, Ad Copy |
| 02 Client Assets | Logos, Coach Images, Testimonials, Case Studies |
| 03 Funnel | one folder per funnel (made when the funnel is made) |
| 04 Community Assets | LMS Banners, Product Boxes |
| 05 Strategy and Copy | |
| 06 Low Ticket Course | Modules, Bonuses |
| 07 High Ticket Sales Training | |
| 08 Nurture | |
| 09 Onboarding | plus a read-only **Onboarding responses** item showing the client's onboarding answers |

Your agency's template may differ. Rules for fixed folders:

- They show a lock ("A fixed folder from the agency") and can't be deleted or moved.
- Only agency people can rename them or hide them. **Hide from the client** keeps the folder and its files but stops it
  showing for the client's people; **Show to the client** brings it back.
- The agency can add missing template folders to existing accounts later ("Apply to existing accounts"). It never
  removes or renames folders.

### Files are filed automatically

New files go into the matching folder by type. For example, a logo goes to Logos, coach photos to Coach Images,
testimonials to Testimonials, product mockups to Product Boxes, LMS banners to LMS Banners, image ads to Image Ads,
email images to Nurture, and other funnel images to that funnel's folder under 03 Funnel. Anything with no matching
folder shows under **Unfiled**.

## Create and manage folders

1. To add a top-level tab, use **New top-level folder** (the **Tab** button). To add a folder inside the open folder,
   click **New folder**.
2. Enter the **Folder name** and save. Names must be unique within the same parent ("There's already a folder with that
   name here.").
3. Use a folder's menu to **Rename**, **Move** it (to another folder or **Top level (its own tab)**), or **Delete
   folder**.

You can only delete a folder when it is empty, so nothing is lost by accident.

## Upload files

1. Open the folder (or Unfiled).
2. Click **Upload**, or drag files onto the page ("Drop files here or press Upload"). You can add several at once.

Allowed files and limits:

| Type | Formats | Max size |
| --- | --- | --- |
| Images | PNG, JPEG, WebP, GIF | 15 MB |
| Videos | MP4, MOV | 50 MB |
| Documents | PDF, Word (DOCX), PowerPoint (PPTX, PPT), Excel (XLSX) | 50 MB |

Where the platform keeps files in its large-file storage, videos can be up to 2 GB and documents up to 100 MB. If a
file is too big, the upload says the limit. Big videos show how far the upload has got.

- Files with macros (DOCM, PPTM, XLSM, or a document containing macros) are refused.
- Each document is checked after upload; a file that isn't really what its name says is removed again.
- Images and videos get public links, because pages, emails and posts use them. Documents are private: they open
  only for people with Library access, or for anyone you send the file's short link to (**Copy link**).

## Work with files

Each file has a menu with:

- **Preview**: view it in the app.
- **Download**.
- **Rename** (**File name**).
- **Move** to another folder (**Move to**, shown as "Tab › Folder › Sub-folder", or **No folder** for Unfiled).
- **Delete**: archives the file ("File deleted. Find it under Archived."). Open **Archived** and click **Restore** to
  bring it back. Nothing is permanently deleted from here.

## Docs and sheets

Documents and spreadsheets made in the app ([Docs](/help/docs) and [Sheets](/help/sheets)) are files of the Library
too, in the folder they belong to.

1. Open a folder and click **New file**, next to **New folder**.
2. Choose **Document** or **Sheet**. A blank one is made in this folder and opens in its editor. The editor's
   **Library** link at the top brings you back to the folder.
3. Or choose **Import a document…** (a Word file or a Google Doc) or **Import a spreadsheet…** (an Excel or CSV file,
   or a Google Sheet). The imported doc or sheet goes into the folder you're in.

Each doc or sheet has a menu with **Open**, **Copy link**, **Download (Word)** or **Download (Excel)**, **Rename**,
**Move** and **Delete**. Deleted ones show under **Archived**, where **Restore** brings them back and **Delete forever**
removes them for good (with their version history and comments).

You need the **Docs** module to see and make them (the same permissions as Docs: open, write and edit, delete).
Docs and sheets that weren't in a folder before were moved into a top-level folder called **Docs and sheets**. A
folder that still holds docs or sheets can't be deleted until you move or delete them.

There's no separate Docs item in the left menu any more: everything is here. Old links to the Docs or Sheets list open
the Library at the **Docs and sheets** folder (or, if there isn't one, the folder your newest doc or sheet is in), and
links to a single doc or sheet still open it.

## Search

Type in **Search the Library** at the top right. It looks in every folder: the words in file names (dashes and
underscores count as spaces, so "lesson video" finds sample-lesson-video.mp4), file tags and file types (like "video"
or "png"), and the titles and text of docs and sheets. Click **Clear search** to go back to the folder you were in.

Each file's menu (the three dots) has **Preview**, **Download**, **Copy link**, **Rename**, **Move** and **Delete**.
**Copy link** puts a short link to the file on your clipboard, like `https://your-app-address/f/k3x9q2ab`, ready to
send on WhatsApp or email. Anyone with the link can open the file without signing in (PDFs open in the browser). Each
file has one short link, so copying it again gives the same link. It keeps working until the file is deleted; then it
shows "This file is no longer available". Restoring the file brings the link back. Visits aren't tracked.

You can also right-click, like in Google Drive. Right-click a file, doc, sheet or folder to open its menu where you
clicked. Right-click an empty part of the file area for **New folder**, **Upload files**, **New doc** and **New sheet**,
which go into the folder you have open. Use the arrow keys and Enter to pick, and press Escape or click elsewhere to
close the menu. In a text box, right-click still shows your browser's own menu (copy and paste).

The page header's **Generate images** button (if you have Project Studio) opens [Project Studio](/help/project-studio).

## Google Drive

There is no "import from Google Drive" button in the Library itself today. To bring files in:

- download them from Drive and upload them here, or
- use an AI app connected with the MCP connector: `upload_library_file` and `upload_media` accept public Google Drive
  share links ("Anyone with the link") and Dropbox links.

Google Docs can be imported into [Docs](/help/docs), and Google Docs, Sheets and Slides into Project Studio drafts.

## How it connects

- **Onboarding**: the client's logo, photos and testimonials land in Logos, Coach Images and Testimonials. See
  [Client onboarding and projects](/help/client-onboarding-and-projects).
- **Project Studio**: mockups, LMS banners and image ads are saved here.
- **Add from Library**: every field that asks for an image or video link has an **Add from Library** button beside the link box. This includes:
  - course covers and lesson videos;
  - Paid VSL and webinar videos;
  - page and funnel images and videos, and pop-up images;
  - webinar offer images;
  - email images;
  - the calendar host photo;
  - the project's Start Here video;
  - Project Studio inputs.

  Search by name or pick a folder, then click a file: its address fills the field. Only images and videos are offered, and they show and play on your pages and in the member portal. You can still paste a YouTube, Vimeo or Drive link instead.
- **Social posts and Meta ads**: choose images and videos from the Library in the composer.
- **Funnels**: making a funnel makes its folder under the funnels tab.

## Use it from AI apps (MCP)

Folders are addressed by path from the top tab, for example `05 Strategy and Copy/Landing page copy`.

- `list_library`: every folder (fixed ones marked) and the Unfiled count, or one folder's folders, docs and sheets
  (`docsAndSheets`) and files, or the archived files, docs and sheets.
- `create_doc` and `create_sheet` with `folder_id` make a doc or sheet in a folder; `update_doc` and `update_sheet` with
  `folder_id` move one.
- `pick_library_media`: the images and videos you can put in a media field (cover image, lesson video, VSL, page image), with the address to use.
- `create_library_folder`: make a folder by path (missing parents too).
- `update_library_folder`: rename, move or hide a folder (fixed folders: only agency people, and they can't move).
- `delete_library_folder`: delete an empty custom folder.
- `upload_library_file`: upload documents, images or videos into a folder, from a public link or base64.
- `upload_media`: add images and videos (optionally into a folder) and get their public links.
- `get_library_file`: a file's details and a link (documents: a private link for 10 minutes).
- `move_library_files`, `rename_library_file`, `delete_library_file` (archive, or restore).
- For agencies: `get_client_delivery`, `start_client_delivery`, `set_library_template` and `apply_library_template`
  manage the folder template.

## Troubleshooting

- **"Use an image, an MP4 / MOV video, or a PDF, Word (DOCX), PowerPoint (PPTX, PPT) or Excel (XLSX) file."** That file
  type isn't supported. Convert it (for example save a .doc as .docx).
- **"Files with macros can't be added. Save it without macros and try again."** Save a copy without macros.
- **"Images can be up to 15 MB."** or **"Documents can be up to 50 MB."** Make the file smaller.
- **"The file didn't upload. Check your connection and try again."** or **"The file didn't arrive. Please upload it
  again."** Try the upload again.
- **"This is one of the agency's fixed folders, so it can't be deleted."** Fixed folders stay. Agency people can hide it
  from the client instead.
- **"You can't delete that folder."** Empty the folder first, or ask whoever can change it.
- **"Folder paths can be up to 12 levels deep."** Use a shallower structure.
- **A folder the agency sees is missing for the client.** It may be hidden from the client. Agency people can use
  **Show to the client**.
- **I can't find the Library.** You need one of the modules listed above or the Library permission. Ask an account
  admin.
