# Handover: W1 · Editor core (page builder)

The status of the page builder workstream, for whoever picks it up next. The feature docs are docs/FUNNELS.md
("Page builder", "The builder (editor)", "Saved sections") and docs/MCP-TOOLS.md ("Page builder (page tree)").

## Done

| Step | PR | State |
|---|---|---|
| 1. Page tree: content v2 schema, ops, v1 → v2 upgrade, tree renderer for live pages | #623 | merged, live |
| 5. MCP tools for the tree (`list_element_types`, `get_page_tree`, `insert_node`, `update_node`, `move_node`, `duplicate_node`, `remove_node`) | #623 | merged, live |
| 2–3. The builder (editor) behind a per-account flag | #625 | merged, live |
| 4. Saved sections: `global_sections.kind` `global` / `template`, the builder's Save for later, MCP `save_section_template`, `list_section_templates`, `insert_node template_id` | #627 | CI was running at handover; merge when green |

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
- **Saved sections:** `packages/core/src/global-sections.ts`, migration `0960_saved_section_templates` (already applied to production).
- **MCP:** `apps/web/src/lib/mcp/tools-page-tree.ts`.
- **Tests:**
  - `packages/core/test/page-tree.test.ts` and `page-tree-db.test.ts`.
  - `apps/web/test/page-builder-tree-edit.test.ts`, `mcp-page-tree-tools.test.ts` and `page-lite.test.ts`.
  - e2e `apps/e2e/tests/222-page-builder.spec.ts`: the full acceptance flow from blank, the live page at 1280 and 390 px, a v1 page in the builder, and saved sections.

### Decisions
- **Own editor, not Puck.** Puck 0.24 depends on `@puckeditor/cli: "latest"`, which breaks the 7-day version rule, and it pulls in happy-dom. The builder's drag and drop is pointer-based (no library), and the editor, MCP and AI all share the ops in `@asr/core/page-tree/ops`.
- **Canvas.** An iframe (`srcDoc`) with a React portal; the app's stylesheets are mirrored into it. The desktop canvas is 1280 px (tablet 820, mobile 390), scaled to fit. The overlay (outlines, toolbar, drop marks) lives inside the iframe and is counter-scaled by 1/zoom, and it is ignored and hidden while dragging.
- **Per-device styles.** Diffs go in `responsive.tablet` / `responsive.mobile` (tablet ≤ 1023 px, mobile ≤ 767 px). Hiding per device is `hidden`.
- **For W2 (AI chat).** The builder's AI panel has a `#builder-ai-slot` div. The canvas's "Ask AI" button fires the window event `asr:page-ai` with `{ subAccountId, pageId, nodeId }`.
- **Migration numbers.** Open PRs from other workstreams use 0942/0943 and 0950/0951, so W1 took 0960.

### Measured
- Lighthouse (mobile, on the e2e production build), a v1 page against a builder page with the same content: both score 99, with FCP 1.6–1.7 s, LCP 1.7 s, TBT 0 and CLS 0. Both load the same 35 kB of JS, with no editor code.

## Next

1. **Merge #627** when its checks are green, then unsubscribe from its activity.
2. **Make the builder the default.** The change was ready locally (in `git stash` on the session branch at handover); redo it if the stash is gone:
   - `builderChosen` in `pages/[pageId]/page.tsx`:
     - `?builder=classic` → classic, `?builder=new` → builder.
     - Otherwise `PAGE_BUILDER` unset or `all` → builder, `off` → classic, a comma list → only those accounts get the builder.
   - `apps/e2e/servers/env.ts`: set `PAGE_BUILDER: "off"` in `runtimeEnv`. The older specs drive the classic editor; spec 222 opens the builder with `?builder=new`.
   - docs/FUNNELS.md "The builder (editor)": first paragraph updated to match.
   - Rebuild e2e (`pnpm --filter @asr/e2e e2e:build`), run 222, and spot-check 02, 116 and 117. Then open a PR and merge it when green.
3. **Live acceptance on crm.asrmediapro.com.** Blocked from the cloud session: the host isn't in its network allowlist, there's no test login, and the session's ASR MCP connectors only reach a real client account ("Yash Get Paid Clients"; don't edit it) with a tool list from before #623. Needs Arhaan to either:
   - do the click-through on the test account `ac941944-0b1b-4f23-a0f2-73196937a76a` (`/s/<id>/pages/<page>?builder=new`), or
   - allow the host, give a test login, and point the MCP connector at the test account.

   Then record the MCP transcript: `insert_node` section → `columns-2` → headline and button in column 1, image in column 2 → `move_node` → `update_node` (button colour; headline `fontSize` with `device: "mobile"`; image `hidden: { mobile: true }`) → `publish_page`. Finally check `/p/<sub>/<slug>` at 390 px and at desktop width.
4. **Say ALL DONE** with a summary once 1–3 are done.

## Open notes / follow-ups
- `content.popups`: switch to W4's `packages/core/src/page-popups.ts` schema once it lands (W4 owns that file).
- The pages list and funnels screens are W3's. The builder links to the classic editor and back, but the list itself is unchanged.
- `make_section_global` on a v2 page works through the sections index (`createGlobalSection` updates `content.sections`, and the tree picks up `globalId` on its next read). The builder also sets `globalId` on the node itself right away.
