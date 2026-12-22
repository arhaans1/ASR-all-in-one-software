# Import from Google Drive

**Library → Import from Google Drive** copies files and whole folders from ASR's own Google Drive into a client account's
Library, folders inside folders included. The copy runs on a small server of its own (`services/drive-worker`), straight
from Google to Cloudflare R2: nothing passes through the person's computer or Vercel, and the window can be closed.

It's for ASR's own team. The button shows only to the platform's own agency and its staff, or to someone whose sign-in
email is one of the allowed Google accounts, and only those Google accounts can be connected:
`arhaan@asrmediapro.com` and `asrmediapro@gmail.com` (`DRIVE_IMPORT_ACCOUNTS`, comma separated, replaces the list).
Clients' people never see it or its imports.

## Using it

1. Open the client's Library and the folder the files should go in, then **Import from Google Drive**.
2. **Connect Google Drive** (once per person) and agree on Google's screen. The app only gets read access.
3. Pick files or folders in **My Drive**, **Shared with me** or **Shared drives**, or search by name, and press
   **Import**.
4. The import shows its progress (files and size) and then what was copied and skipped, with **See why** for each file
   that wasn't.

Running the same import again is safe: files already imported and not changed in Drive since are skipped. A file that did
change in Drive comes in as a new file next to the old one, which stays.

## What is copied, and what isn't

- Any file the Library takes (docs/R2.md "File types"), up to 20 GB each, with the folder tree as it is in Drive. An
  existing Library folder with the same name is used, and past 20 levels files stay in the last folder.
- Google Docs, Sheets and Slides become editable `.docx`, `.xlsx` and `.pptx`. Google's export limit is 10 MB; bigger
  ones are fetched through the file's own `exportLinks`.
- Shortcuts are followed.
- Skipped, with the reason: programs, installers and files with macros, Google files with no file format (Forms, Sites,
  My Maps…), files whose owner turned off downloading, empty files, files over 20 GB, and files that don't fit the
  client's storage limit. Hidden system files (`.DS_Store`, `Thumbs.db`) are skipped too.
- Files that fail for a passing reason are tried up to 3 times.

## Connecting

- `/api/google-drive/start` checks the person (the client's Library, and `canImportFromDrive`) and sends them to Google
  with a signed state (who, which Library, 10 minutes). `/api/google-drive/callback` checks the same person came back,
  swaps the code, reads the Google account's email and refuses any that isn't on the list.
- The refresh token is sealed with `APP_ENCRYPTION_KEY` and saved in `drive_connections`, one per person
  (`app.save_drive_connection`). Nobody can read it back through RLS: only `app.drive_token` (`app_service`) returns it,
  used for that person's own browsing after their own read of the row, and by the worker for an import it holds.
- **Disconnect** deletes it here and asks Google to revoke it. Imports still running stop; copied files stay.

## How it copies

- Starting an import adds a `drive_import_jobs` row as the person (RLS: the agency's own team, with their own connected
  account). The worker looks for work every few seconds and takes a job with a lease it keeps renewing
  (`app.drive_claim_job`, `app.drive_heartbeat`). If it stops, the lease runs out and it, or another worker, carries on.
- It first lists everything picked, folder by folder, into `drive_import_items`, making the Library folders on the way.
- Then it copies, up to three files at a time and three 16 MB parts of each: a range of the file from Google, straight into an
  R2 multipart upload. How far each file is, is in the database and in R2 itself, so a restart keeps the parts that
  arrived. The file is looked into in place afterwards (docs/R2.md "Checking files").
- Each copied file is recorded in the Library by `app.drive_item_copied` in the name of the person who started the import,
  after checking again that they may still add files there and that it fits the storage limit.
- A file is known by its Drive id and version (Google's md5, or for Google Docs when it was last changed). The next import
  into the same account skips it while its Library file is still there.
- All the database functions the worker uses are `app_service` only and check that it still holds the job. It has no
  other access.

## Many imports at once

- The worker works on 3 imports at a time (`DRIVE_IMPORTS_AT_ONCE`), each of another client account. A client's own
  imports follow one another.
- Client accounts take turns: the next import is of the account that was served longest ago (`drive_import_jobs.turn_at`).
  An import that has run for 15 minutes (`DRIVE_TURN_MINUTES`) while another account waits finishes the files it is on,
  goes back in line (`app.drive_others_waiting`, `app.drive_release_job`) and carries on when it's its turn again.
- All imports together copy at most 6 files (`DRIVE_FILES_TOTAL`) and hold at most 9 parts of 16 MB in memory
  (`DRIVE_BUFFERS`), so more imports never need more memory. Each import always has one file of its own.
- The worker uses 4 database connections in all: 3 for its steps, 1 to renew its holds.

## When something goes wrong

On Dec 22, 2026 the database was overloaded and restarted. The worker's connections stayed open, waiting for answers that
never came, and one import held up 141 others for two hours. Since migration 1505:

| What happens | What the worker does |
|---|---|
| The database is slow | It ends a statement after 60 s and a wait for a lock after 20 s. Steps that are safe to send again are, up to 3 times. |
| The database doesn't answer at all | Every call ends after 75 s, waiting in line included, and the connections are replaced (`services/drive-worker/src/db.ts`). |
| It stays away | The import is given back and carries on after 30 s, or once its 2-minute hold has run out. |
| No answer for 3 minutes, or an import that does nothing for 8 | The process ends (exit 1) and Docker starts it again. |
| No data moves for a file for 2.5 minutes | That try is stopped. After 3 tries the file is marked failed with the reason and the others go on. A huge file may take hours while its bytes keep coming. |
| An answer is lost after a file was recorded | Asked again, `app.drive_item_copied` gives the Library row that is there. A file is never added twice. |
| Two imports copied the same file and version | The second copy isn't added; its bytes go to `storage_trash` and the jobs tick removes them. |

Steps of one import used to lock its row against each other, and against renewing the hold: that is why
`app.drive_item_copied` took 67 to 107 seconds that evening. They now share the row (`FOR KEY SHARE`). Progress is
written every 5 seconds without waiting for the disk, and an account's storage is only added up when it has a limit.

## Google setup

This needs **its own OAuth client**, in its own Google Cloud project, apart from the verified app for Calendar and
sign-in (docs/GOOGLE_OAUTH.md): `drive.readonly` is a restricted scope, and adding it there would put that app's
verification at risk.

One of the two accounts is an ordinary gmail.com account, so Google's **Internal** user type (only accounts of one
Workspace) can't be used for both. Use **External**, published, and leave it unverified; the app itself refuses every
other account.

1. In console.cloud.google.com, make a project, e.g. "ASR Drive import", and enable the **Google Drive API**.
2. **Google Auth Platform** → Branding: a name and support email. Audience: **External**, then **Publish app** ("In
   production"). In "Testing", Google ends every connection after 7 days. Don't submit it for verification: an unverified
   app works for up to 100 people, who see a warning once (**Advanced → Go to ASR Drive import**).
3. Data access: add the scope `.../auth/drive.readonly`.
4. Clients → **Create client** → Web application. Authorised redirect URI:
   `https://crm.asrmediapro.com/api/google-drive/callback`.
5. Put the client's id and secret in Vercel (Production) and on the worker's server:

   | Name | Value |
   |---|---|
   | `GOOGLE_DRIVE_OAUTH_CLIENT_ID` | the client id |
   | `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET` | the client secret (Sensitive) |

If `asrmediapro.com`'s Google Workspace blocks unverified apps, allow this client id in admin.google.com → Security → API
controls → App access control.

The button appears once these two and R2's settings (docs/R2.md) are on the server. Connect from
`https://crm.asrmediapro.com`: the redirect address is that one, so it doesn't work on an agency's own app domain.

## The worker

`services/drive-worker` (Node, Docker) runs on its own small server; about $6 a month (1 vCPU, 1 GB) is enough. It opens no
ports. Setup, settings and updates: `deploy/drive-worker/README.md`. Until it runs, imports wait and the window says "No
answer from the import server yet".

## AI connector

`browse_google_drive`, `start_drive_import`, `get_drive_import` and `cancel_drive_import` do the same for the signed-in
person, with the connection they made in the app (docs/MCP-TOOLS.md "Media and the Library").

## Code

`packages/core/src/drive-api.ts` (Google's side), `drive-import.ts` (connecting, browsing, starting, following),
`drive-copy.ts` (the copying), `apps/web/src/app/drive-actions.ts`, `apps/web/src/components/library/drive-import.tsx`,
`drive-guard.ts` (slots, the stall clock), migrations 1501, 1502 and 1505. Tests: `packages/core/test/drive-import.test.ts`,
`packages/core/test/drive-resilience.test.ts`, `services/drive-worker/test/`,
`apps/e2e/tests/311-drive-import.spec.ts` (the app and the real worker with a stand-in Google and R2).
