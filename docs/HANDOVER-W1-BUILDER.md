# Handover: W1 · Editor core (page builder)

The status of the page builder workstream, for whoever picks it up next. The feature docs are docs/FUNNELS.md
("Page builder", "The builder (editor)", "Saved sections") and docs/MCP-TOOLS.md ("Page builder (page tree)").

## Done

| Step | PR | State |
|---|---|---|
| 1. Page tree: content v2 schema, ops, v1 → v2 upgrade, tree renderer for live pages | #623 | merged, live |
| 5. MCP tools for the tree (`list_element_types`, `get_page_tree`, `insert_node`, `update_node`, `move_node`, `duplicate_node`, `remove_node`) | #623 | merged, live |
| 2–3. The builder (editor) behind a per-account flag | #625 | merged, live |
| 4. Saved sections: `global_sections.kind` `global` / `template`, the builder's Save for later, MCP `save_section_template`, `list_section_templates`, `insert_node template_id`; the builder is the default editor | #627 | merged, live; PM's live test passed |
| Pop-ups panel and "When clicked" on buttons in the builder | #661 | merged |
| Rename and delete saved sections (Saved panel; MCP `rename_section_template`, `delete_section_template`) | #666 | merged |
| Make global for the builder's own parts (sections, rows, columns, elements), kept in step across pages; MCP `make_node_global`, `insert_node global_id` | #678 | merged |
| MCP `update_node detach`; `globalId` in the outline | #681 | merged |
| Changed-elsewhere protection: saves refused when the page changed since it was loaded, with Load the latest / Keep my version; `asr:page-changed` | #685 | merged |
| Website header menu and footer on published section pages (both renderers), the signed-in preview and the builder's canvas; the site footer replaces the plain © line (asked by W3) | #690 | merged |
| Breadcrumb, page switcher and Pages panel start from the page's funnel (steps in order) or website; MCP `get_page_tree` `place` | #696 | merged |
| Theme panel: Colours and corners (the page's theme tokens); core `setPageLook`, MCP `set_page_look` | #701 | merged |
| Native Tabs element (`tab_group` > `tab`; panels hold rows, elements and blocks; CSS-only switching); MCP via `insert_node` | #711 | merged |
| Canvas: a strip above the page so the selected part's toolbar never covers its first line | #719 | merged |
| Native Accordion element (`accordion` > `accordion_item`; items hold rows, elements and blocks; `<details>` on live pages) | #723 | merged |
| GoHighLevel parity audit (docs/BUILDER-GHL-PARITY.md); entrance and loop animations on any native part | #726 | merged |
| Hover effects on buttons (GHL parity) | #728 | merged |
| Background video on sections, rows and columns (GHL parity) | #731 | merged |
| Buttons that show and hide parts on click (GHL "Hide & Show Elements"; `toggle`) | #735 | merged |
| Page custom CSS (Theme panel, MCP `set_page_look` `custom_css`); text shadow and rotate (GHL parity) | #738 | merged |
| Skew (slant) that animations keep (`--asr-tf`) | #745 | merged |
| Video options: autoplay, loop, controls, cover until play, sticky corner player | #749 | merged |
| A larger searchable icon set (about 230 Lucide icons as CSS masks) for icons, list markers and buttons; 390 px no-sideways-scroll e2e | #749 | merged |
| Fixed (parallax) background with image size and position; images that open full screen on click | #756 | merged |
| Word colours and highlights in paragraphs (rich text) | #764 | merged |
| Word colours, highlights, bold and italics in headlines (`heading.html`, `text` kept as the plain words) | #770 | merged |
| Paragraphs and formatted headlines edited in place on the canvas, floating formatting toolbar | #776 | merged |
| Every headline edited as rich text in place (word colours on the canvas); the cursor goes where it was clicked | #786 | merged |
| Canvas right-click menu; copy and paste a part's style (Ctrl+Alt+C / V); Enter and the toolbar's Edit text | #795 | merged |
| Move a part up or down among its neighbours: Alt+↑ / Alt+↓ and the right-click menu | #804 | merged |
| `content.popups` on W4's page-popups schema; older pages read pop-up by pop-up | #806 | merged |
| MCP `copy_node_style`: Copy style / Paste style over MCP, on one page or from another | #809 | merged |
| The right-click menu on Layers rows too (one `partMenu` for the canvas and Layers) | #812 | merged |
| Select several parts (Shift / Ctrl / Cmd + click on the canvas and in Layers); delete, duplicate, paste style, hide on a device act on all; MCP `remove_node` / `duplicate_node` `node_ids` | #838 | merged |
| Version history: What changed between two versions (parts added, removed, moved, changed; page settings), any two or the live page and draft; MCP `compare_page_versions` | #843 | merged |
| Several parts selected: Style changes go to all, the canvas toolbar's Move / Duplicate / Delete act on all (drag moves the group), Esc hint; MCP `move_node` `node_ids` | #847 | merged |
| Keyboard: arrows select the next part, the part around it or inside it, Shift+arrows select more; Alt+↑ / ↓ and the menu's Move N parts up / down move several selected parts (`nudgeNodes`) | #853 | merged |
| Fix: Generate page with AI on OpenAI, Grok and OpenRouter keys (the AI section schema leaves out a countdown's optional onExpire / expireHref, which strict structured outputs refuse) | #859 | merged |
| Several parts selected, from the #847 live test: Esc clears the whole selection (one part selected: Esc still selects the part around it); e2e covers Weight / Size / Colour on two parts and dragging the group in Layers | (this PR) | open |

### Where things are
- **Tree model and ops:** `packages/core/src/page-tree/*`.
  - Types, catalog, native element props, ops, walk, style (`treeCss`), rich text.
  - Parsing and `canContain` are in `page-schema.ts`.
  - Reading and saving go through `pages.ts`: `getPageTree`, `savePageTree`, `changePageTree`.
- **Storage:** `pages.content` is `{ version: 2, theme, seo, root, sections }`.
  - `sections` is a derived index: every block as a v1 section, so v1 readers and tools keep working.
  - v1 content is upgraded the first time it is saved.
- **Live pages:** `apps/web/src/components/page/tree-nodes.tsx`, loaded as a lazy chunk. CSS is generated on the server (`treeCss`), and published HTML has no `data-node-id`.
- **Editor:** `apps/web/src/app/s/[subAccountId]/pages/[pageId]/builder/`.
  - `builder.tsx`: state, saving, history, the top bar and the panels.
  - `canvas.tsx`: the iframe, overlay and drop logic.
  - `inspector.tsx`, `left-rail.tsx`, `fields.tsx`, `rich-text-box.tsx`.
  - `tree-edit.ts`: drop and paste rules, unit-tested.
  - `actions.ts`: save, page list and save-template server actions.
  - `page.tsx` chooses between the builder and the classic editor (`builderChosen`).
  - The classic editor is `page-editor.tsx`. Its details and delete dialogs are in `page-dialogs.tsx`, shared by both editors.
- **Saved sections:** `packages/core/src/global-sections.ts`, migration `*_saved_section_templates` (adds `global_sections.kind`; already applied to production, recorded there as `0960_saved_section_templates`, its number before the new numbering rule).
- **MCP:** `apps/web/src/lib/mcp/tools-page-tree.ts`.
- **Tests:**
  - `packages/core/test/page-tree.test.ts` and `page-tree-db.test.ts`.
  - `apps/web/test/page-builder-tree-edit.test.ts`, `mcp-page-tree-tools.test.ts` and `page-lite.test.ts`.
  - e2e `apps/e2e/tests/222-page-builder.spec.ts`: the full acceptance flow from blank, the live page at 1280 and 390 px, a v1 page in the builder, and saved sections.

### Decisions
- **Own editor, not Puck.** Puck 0.24 depends on `@puckeditor/cli: "latest"`, which breaks the 7-day version rule, and it pulls in happy-dom. The builder's drag and drop is pointer-based (no library), and the editor, MCP and AI all share the ops in `@asr/core/page-tree/ops`.
- **Canvas.** An iframe (`srcDoc`) with a React portal; the app's stylesheets are mirrored into it. The desktop canvas is 1280 px (tablet 820, mobile 390), scaled to fit. The overlay (outlines, toolbar, drop marks) lives inside the iframe and is counter-scaled by 1/zoom, and it is ignored and hidden while dragging. A strip of 36 screen px above the page (padding on the portal's mount, scaled with the zoom) keeps the toolbar above the part; drops in it go to the start of the page.
- **Per-device styles.** Diffs go in `responsive.tablet` / `responsive.mobile` (tablet ≤ 1023 px, mobile ≤ 767 px). Hiding per device is `hidden`.
- **For W2 (AI chat).** The builder's AI panel has a `#builder-ai-slot` div. The canvas's "Ask AI" button fires the window event `asr:page-ai` with `{ subAccountId, pageId, nodeId }`. After the chat changes the open page, fire `asr:page-changed` with `{ pageId }` so the builder shows it (it reloads when nothing is unsaved; otherwise the person chooses).
- **Migration numbers.** Each session owns a block of migration FILE numbers: **W1 1300–1349** (W2 1350–1399, W3 1400–1449, W4 1200–1249, main 1250–1299, calendar 1005–1008 then 1100–1149, courses 1009 then 1150–1199). Gaps are fine. The journal `idx` and `when` must still be the next values after latest main when the PR merges: rebase on main and regenerate the journal entry right before merging and applying, and re-check production's `list_migrations` before applying. Duplicate numbers already on main (0970–0974) stay as they are.

### Measured
- Lighthouse (mobile, on the e2e production build), a v1 page against a builder page with the same content: both score 99, with FCP 1.6–1.7 s, LCP 1.7 s, TBT 0 and CLS 0. Both load the same 35 kB of JS, with no editor code.
- Lighthouse again on 14 Dec (mobile, e2e production build) on a builder page with today's effects (an animated, rotated, slanted, glowing h1, a background video, a sticky video, a large-set icon): performance 96–97, accessibility 100, best practices 96, CLS 0, TBT 20 ms. LCP is the animated h1 (about 2.5 s simulated): an entrance animation on the first headline holds its paint until it plays, as in GHL. Starting the animation before DOMContentLoaded was tried and measured no gain (the page's script is `modulepreload`ed, so DOMContentLoaded comes with the first paint), so it wasn't shipped.

## Next

1. **Live acceptance on crm.asrmediapro.com.** The PM runs the live builder tests on the Meta demo account and reports bugs back to W1; no login is needed in the session. Fix each reported bug in its own PR, with an e2e step in `222-page-builder.spec.ts` where it can be reproduced. Ask the PM to live-test Make global on a builder section (two pages, edit one, the other follows; publish; delete unlinks).
2. **Say ALL DONE** with a summary once the PM's live tests pass.

## Open notes / follow-ups
- `content.popups` uses W4's `page-popups.ts` schema on builder pages (typed on the tree; one bad pop-up no longer drops the others when an older page is read: `readPagePopups`). W4 still owns that file.
- The pages list and funnels screens are W3's. The builder links to the classic editor and back, but the list itself is unchanged.
- Global sections of the builder's own parts: copies are matched by `globalId` on the copy's top node; edited copies are found by comparing with the last saved tree (`savedRoot` in `builder.tsx`, `editedCopies` in `page-tree/server.ts` for MCP). Two people editing copies of the same global section at the same time: the last save wins.
- `make_section_global` on a v2 page works through the sections index (`createGlobalSection` updates `content.sections`, and the tree picks up `globalId` on its next read). The builder also sets `globalId` on the node itself right away.
