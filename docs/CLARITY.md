# Microsoft Clarity

Microsoft Clarity is Microsoft's free heatmaps and session recordings tool. A client account can connect its Clarity
project in **Reporting → Microsoft Clarity**. After that:

- Clarity's script loads on the account's published funnel pages and websites, on its own domains. Nobody pastes code.
- Once a day, the account's UX numbers are read from Clarity's Data Export API and kept here. The Clarity tab shows them.

Code: `packages/core/src/clarity.ts`, `apps/web/src/lib/clarity.ts`, `apps/web/src/app/s/[subAccountId]/reporting/clarity/`.
Database: migrations `1488_clarity.sql` and `1489_clarity_fns.sql`.

## Reporting's tabs

Reporting has three views: **Overview | Google Analytics | Microsoft Clarity**. They appear as one segmented control
(`apps/web/src/components/reporting-tabs.tsx`), styled like a project's List / Board / Timeline switcher.

- On a phone, it fills the width with equal segments that are at least 40 px tall, with shorter labels below 420 px.
- On a computer, it sits at its natural width with icons.

## Connecting

The account's admins (`app.can_manage_sub_account`, which also covers the agency) fill in the setup card:

1. **Clarity Project ID**: Clarity → Settings → Overview. It must be 6–24 letters and digits.
2. **Data Export API token**: Clarity → Settings → Data Export → Generate new API token. This is optional. Without a
   token, only the script loads.

How the token is stored and shown:

- It's encrypted with `encryptSecret` (APP_ENCRYPTION_KEY) in `clarity_settings.encrypted_token`.
- People only ever see its last 4 characters (`token_hint`).
- Its SHA-256 (`token_key`) keys the daily call count.
- No one signed in can select `encrypted_token` or `token_key`, because they have column grants only.
- When a token is saved, it's tested at once with one call.

People with Reporting can read the settings (without the token) and the stored numbers. **Disconnect** does three things:

- removes the project, token and numbers;
- stops the script;
- changes nothing in Clarity itself.

## Daily snapshots and the 10-a-day limit

Clarity's `project-live-insights` endpoint returns the last 1–3 days and allows 10 requests a day per project. Every call
goes through `app.clarity_sync_claim` (service role), which locks the account's row and returns one of these statuses:

| Status | When |
|--------|------|
| `fresh` | The daily read already ran in the last 23 hours, ran within the last hour, or is waiting after an error. |
| `cooldown` | A person pressed **Refresh** in the last 60 minutes on this account. A newly saved token resets this. |
| `quota` | This token has already made 8 calls today (UTC). The count is kept per token hash in `clarity_api_usage`, so reconnecting or reusing the token in another account doesn't reset it. Of Clarity's 10, the last 2 are left for the client's own use. |
| `ok` | The call is counted, and the sealed token is returned. |

Each answer is parsed with `parseClarityInsights` and saved by `app.clarity_sync_save` as that UTC day's snapshot in
`clarity_snapshots.metrics`. A later read on the same day replaces it. Snapshots are kept for 400 days.

The numbers are refreshed in three ways:

- Every 15 minutes the jobs tick reads up to 20 due accounts (`runClaritySync`).
- Opening the Clarity tab reads a stale account once the page is sent.
- **Refresh** reads on demand, subject to the cooldown above.

When a read fails, `app.clarity_sync_fail` keeps the error, which the tab shows, and holds off the daily read:

| Failure | Waits |
|---------|-------|
| Refused token | a day |
| Clarity's own 429 | until just after midnight UTC |
| Bad answer | 6 hours |
| Network error | 3 hours |

Changing the project or the token starts the sync over. Changing the project, or disconnecting, also deletes the old
project's snapshots.

The tab shows:

- sessions, distinct users, pages per session and scroll depth;
- the share of sessions with dead clicks, rage clicks, quick backs, excessive scrolling, script errors and error clicks;
- sessions per day;
- top pages, devices, browsers, operating systems and countries;
- links to the project's heatmaps and recordings in Clarity.

`CLARITY_API_URL` overrides the API's base address. It's for tests only; the e2e run instead routes `www.clarity.ms`
to its mock.

## Script on published pages

`app.published_page_tracking` returns `clarity_id` only while the account's project is enabled and matches
`^[A-Za-z0-9]{6,24}$`. The same rule is also a check on the column, and `claritySnippet` checks it once more, so nothing
else can reach the page's `<head>`.

`buildTrackingParts` adds Microsoft's snippet after the pixel and GA4 tag. The same rules as GA4 apply:

- Only on the client's own verified domains. It is never added on the app's `/p/` addresses, where people are signed in.
- Not when the site, funnel or page head code already has the same project's snippet.

Changing the project id or turning the script on or off purges the account's edge-cached pages (the `public_cache`
trigger). The daily sync doesn't.

## MCP tools

- `get_clarity_report`
- `set_clarity_settings`
- `refresh_clarity`
- `disconnect_clarity`

See docs/MCP-TOOLS.md.
