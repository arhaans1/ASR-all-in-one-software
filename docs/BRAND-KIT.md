# Brand kit

Each client account has its own brand kit (GHL's "Brand boards"), in **Settings → Brand kit**. Code:
`packages/core/src/brand-kit.ts`; table `brand_kits` (one row per account, made on first save).

| | What it holds | Where it's used |
| --- | --- | --- |
| Business name | Up to 120 characters; empty = the client account's name (0922) | The student portal's sign-in page ("Sign in to <business>"), header and browser tab; the AI writers and MCP `get_brand_kit` (`businessName`) / `update_brand_kit` (`business_name`) |
| Colours | Up to 8 `#rrggbb`, the main colour first | New blank pages start in the main colour; new forms (Forms → New form) save it as their colour; the page editor shows every kit colour next to its colour picker (click one to use it); the AI page writer and connected AI apps get them |
| Page font | Modern (sans) or Classic (serif) | New blank pages and AI-written pages |
| Tagline | Up to 200 characters | The AI writers and MCP `get_brand_kit` |
| Tone of voice | Up to 1000 characters ("warm, simple English, no jargon") | The AI page writer (pages, sections, rewrites) and MCP `get_brand_kit`, which tells AI apps to write in it |
| Logo | The logo in Settings → Logo (unchanged) | Emails (as before), the student portal (header, sign-in page, browser tab icon) and MCP `get_brand_kit` |
| Privacy policy and terms links | The business's own https pages (up to 500 characters each) | The bottom of the student portal and its sign-in page (no links when empty); MCP `get_brand_kit` / `update_brand_kit` (`privacy_url`, `terms_url`) |

- Without a kit, or without colours, the agency's colour is the main colour, as before. Saving a kit changes nothing
  that already exists: pages and forms keep the colours they have.
- Access: everyone in the account can read the kit (editors and AI writers need it); people who can change the
  account's settings (`settings.edit`) save it. Row-level security enforces both; saves are audited.
- Templates (docs/HIERARCHY.md "Templates") copy the source account's kit into accounts that have none: colours, font,
  tagline and tone of voice, not the business name or the privacy and terms links.
- MCP: `get_brand_kit` returns the colours, font, tagline, tone of voice and logo with the business name and facts;
  `update_brand_kit` changes it (only the fields given). Old page-only access keys can read it but not change it.

## Later

- The email designer's colour picker and new emails' brand colour (they still start at the default colour).
- Public pages that use the agency's colour today (booking pages, webinar pages, checkout) could
  use the kit's main colour; they read the agency's branding through their public database functions.
