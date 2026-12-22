# Build with AI

A chat that builds funnels, websites and pages with the client account's own AI connection (docs/AI-CONNECTION.md):
chat on the left, a live preview of every step or page on the right, version history, publish when happy.

## How it works

- **Chat client** (`packages/core/src/ai-chat.ts`): `createChatClient(credential).chat({ system, messages, tools, onText })`
  for Claude (Anthropic SDK, streaming, prompt caching, `output_config.effort: medium`, the server-side refusal fallback on
  the models in `CLAUDE_WITH_FALLBACK`) and ChatGPT, Grok and OpenRouter (OpenAI-compatible API, streaming tool calls).
  Messages are provider-neutral (`AiChatMessage`); Claude's own answer blocks (thinking included) are kept in `raw` and
  passed back unchanged while the same model continues the thread, and dropped for any other model.
- **Agent loop** (`packages/core/src/ai-builder/agent.ts`, `runBuildLoop`): the model answers, calls tools one after
  another, reads their results and continues until it's done, at most 25 tool calls per message. A request stops starting
  new model calls after its deadline and the next request continues the same turn, so a long build never outlives the
  server's time limit. Every message is saved as it happens.
- **Sessions** (`packages/core/src/ai-builder/sessions.ts`, migrations 0941 / 0942):
  - `ai_build_sessions`: title, target (`funnel` | `website` | `page` and its id, set once something exists), mode
    (`html`: whole custom HTML pages, the default; `blocks`: editor sections), provider and model, status, newest version.
  - `ai_build_messages`: the thread in order (`seq`), per person's message (`turn`): `user` `{ text, images?, selection? }`,
    `assistant` `{ text, toolCalls, raw? }`, `tool` `{ results: [{ id, name, content, isError?, summary?, meta? }] }`, with
    tokens. Written once.
  - `ai_build_checkpoints`: after each turn that changed something, version N with the drafts of every page the build has
    touched (`pages[].content`), the draft a page had before the build first touched it (`pages[].before`, once), and the
    records the turn created (`assets`: forms, calendars, pages, funnels, products). Written once.
  - RLS: the account's people with the Funnels module (like page writing with AI); the tools themselves check their own
    rules (funnels and steps: admins). Audited.
- **A message** (`packages/core/src/ai-builder/turn.ts`, `runBuildTurn`; route `POST /api/ai-build/<account>/<build>/turn`,
  server-sent events): refuses while the build is still running (6 minutes after the last activity, a stuck run counts as
  stopped), checks the plan and the AI key (`prepareAiRequest`), saves the person's message with a short context note
  for the model only (`buildContextNote`: the account, the target, the build's pages, the brand kit), runs the agent with
  the system prompt (`prompts.ts`: custom HTML by default, how to wire forms, pop-ups, calendars, checkout and funnels),
  then saves a version of every page the turn changed, sets the build's target the first time (its funnel, else its
  website, else its page, else "website" for loose pages; loose pages give way to a funnel or website made later) and
  records usage. Events: `text` (streamed), `assistant`, `tool_start`, `tool_end` (with
  `meta.pageId`, `funnelId`, `formId`…, so the preview follows), `status`, `version`, `done` (`stop`: `done`,
  `tool_limit`, `time`, `refusal`, `max_tokens`) or `error`. After `time` or `tool_limit` the browser sends
  `{ continue: true }` (no new message from the person). `GET /api/ai-build/<account>/<build>` returns the session,
  the thread (tool results summarised), the versions and the pages.
- **Tools** (`apps/web/src/lib/ai-builder/tools.ts`, `buildTools`): the app's own MCP tools for pages, funnels and steps,
  websites (`create_website`, `add_page_to_website`, `update_website`…: a website build makes a real website, its pages
  in it, home page first, shown in Websites), forms, custom fields, calendars, products, tracking and media (the list in `BUILDER_TOOLS`: nothing that deletes, sends
  messages or changes account settings), registered through the same functions as the MCP server, so a build in the app
  and one from Claude Code or ChatGPT make the same records the same way. They run as the signed-in person with their
  verified claims (row-level security, "log in as" included) and only in the build's own client account
  (`sub_account_id` is filled in; the model can't choose another). Arguments are checked with the tools' own schemas.
- **Tool groups on demand** (`TOOL_GROUPS`, `startingGroups`): every model call sends every offered tool's definition,
  and all of them come to about 40k tokens, paid on each step from the account's own key. So a build starts with the
  core tools (pages, the page tree, looks, funnels and steps, media, publishing) plus only the groups it needs: forms,
  calendars, products, tracking and websites are on offer when one of the build's messages mentions them ("sign-up
  form", "book a call", "₹499", "pixel", "website"), the build used one of their tools before, or the build is about a
  website. Otherwise the model loads a group with `load_tools` (its description lists the groups and their tools); a
  tool of a group not loaded yet still runs if the model calls it by name. Groups only grow through a build, so the
  providers' prompt cache keeps working from one turn to the next. The agent loop reads the tools before every model
  call (`runBuildLoop`'s `tools` can be a function).
- **Images** (`generate_image`, `packages/core/src/ai-builder/page-images.ts`): when a page needs a picture the person
  hasn't got (a hero background, a scene beside the text), the build makes one with the account's own OpenAI or xAI
  key (Settings → AI; a Claude key can't make images, so the build then uses CSS shapes and gradients and says so).
  The picture is cut to the shape asked for (wide, landscape, square, portrait or tall), saved to the Library as a
  WebP like an upload (the person's Library check first, the row added as them), counted as an AI request, and its
  URL goes in the page. Every prompt carries the rules: no text, logos, or real or recognisable people, and the
  prompt tells the model never to use one as the owner, a customer or a testimonial. At most 4 per turn
  (`IMAGES_PER_TURN`): each is paid and can take a minute. Its result says how to put the picture on this kind of page
  (`update_node` imageUrl on a tree page, `edit_page_html` on an HTML page, `update_section` on a section page), since
  making it doesn't place it.
- **Repeated calls**: the same tool with the same arguments a third time in a row isn't run; the model is told which tool
  changes what a page shows and to say plainly if it can't, instead of looping and reporting a change it never made.
  `get_page_html` (the outline and HTML of a custom page, or each place a text occurs) and `edit_page_html` (exact
  find / replace edits, all or none) let a re-prompt change only what it should; outside AIs use the same two. Before a
  tool first changes a page, its draft is kept as the version's `before`; pages, forms, calendars, products and funnels
  it creates are recorded as the version's `assets`.
  Forms in the HTML (`<form data-asr-form="auto">`) are created or updated from their inputs when the page is saved
  (`syncHtmlForms`, docs/CUSTOM-PAGES.md "Forms from your HTML"), and new forms are recorded as assets too. Booking
  from the page's own design (`data-asr-booking`, `get_calendar_slots`, `get_booking_form_snippet`) and the visitor's
  name on the next page (`data-asr-contact`) are in the prompt and the custom page guide (`get_custom_page_guide`).
- **Builder blocks**: on accounts with the page builder (`PAGE_BUILDER`, `apps/web/src/lib/page-builder-flag.ts`), a
  blocks build gets the page tree tools (`list_element_types`, `get_page_tree`, `insert_node`, `update_node`,
  `move_node`, `duplicate_node`, `remove_node`; docs/MCP-TOOLS.md "Page builder") and the prompt's tree mode, so its pages
  open in the drag-and-drop editor. A blocks build about pages that already are trees (`buildUsesPageTree`) gets them on any account,
  so an existing drag-and-drop page is edited as one. Such builds don't get `update_page` / `update_section` (they rewrite a
  whole page or section): edits go through the node tools. Pages the build makes with sections (`create_page` with ready
  sections, a funnel template's steps) are stored as a tree right after the tool ran, each section a block with the same
  props (`upgradeBuildPagesToTree`, `packages/core/src/ai-builder/tree-pages.ts`), so Select and `update_node` work on
  them from the first version. Other accounts' blocks builds use typed sections (`create_page`, `update_section`).
  Every blocks build gets `set_page_look` (brand colour, light or dark, fonts and theme colours, like the builder's
  Theme panel), which is how a tree build changes a page's look; a change is kept in the version history like any page
  edit, and a call with only `page_id` just reads the look. `set_funnel_look` does the same for every page of a funnel at
  once: each section page's draft before is kept, so Undo puts the pages back (the funnel's forms keep the new look;
  website (HTML) pages keep their own design). HTML builds set their look in the page's own code.
- **Publishing**: `publish_funnel`, `publish_website` and `publish_page` take `person_confirmed: true` and are refused unless the request is a
  new message from the person and the assistant's previous message asked about going live. The prompt tells the model to
  say exactly what will go live and ask first.
- **Restoring** (`restoreBuildCheckpoint`): every page the build touched gets its draft from that version (version 0: as
  before the build), through the page's own version history (a "restore" version is kept first, so a restore can be
  undone). Live pages change when published. Records created after that version (funnels, websites, pages, forms,
  calendars, products) are listed, never deleted silently (`buildLaterRecords` in
  `packages/core/src/ai-builder/later-records.ts`): after a restore the builder shows them in "Made after vN" with what
  each is used for (form submissions, calendar bookings, product sales, live pages), and the person ticks the ones to
  delete. Records in use start unticked, and `removeBuildLaterRecords` keeps them unless the person confirmed deleting
  them by name. Each delete runs as the person through the record's own delete (RLS and the usual rules apply, so a
  product with sales or a page they may not delete stays, with the reason), and published pages leave the edge cache.
- **Usage**: each request counts against the plan's AI limit (`assertWithinMeter`) and records its tokens with
  `recordAiUsage` (feature `ai_build`). The provider bills whoever owns the key.

## The builder screen

`/s/<account>/build` starts a build (describe it; custom HTML by default, or builder blocks) and lists earlier ones
(`?target=funnel|website`, `?page=<id>`: see "Build with AI buttons" below);
`/s/<account>/build/<build>` is the builder (`apps/web/src/components/ai-builder/builder.tsx`), full screen:

- **Chat** (left, 450px): the thread with each tool call as a card (what it did, a link to the record), the assistant's
  text streamed as it's written, suggestion chips, attachments (images from the Library or uploaded to it; documents
  such as a brief go into the message: text files, or Word documents (.docx, up to 5 MB), whose text the server reads in
  memory (`docxBriefText`, after the Funnels check) and nothing is kept; at most 20,000 characters), the AI picker (the account's own keys; "Default AI" is the newest key,
  else the agency's), Stop, and per message that changed something "Undo this change" (restores the version before it)
  and "Compare with previous" (the previewed page before and after, side by side: a custom page's HTML in the sandbox, a builder
  page rendered by the app as visitors would see it from the version the build kept, `/preview/<account>/<page>/version?s=<build>&v=<n>`,
  read as the person). A message that runs out of
  time continues by itself. After an error from the AI provider (or Stop) the build keeps the error, also after a
  reload, with "Try again" (or "Continue"), which goes on from the saved message without sending it again; a message the
  server refused before saving it (no AI key, the plan's limit) goes back into the composer.
- **Select**: click an element in the preview; the chip sends the element (its label, CSS path and HTML) with the next
  message, and the model changes only that element. On a builder (drag-and-drop) page the preview is the app's own page
  (not sandboxed), so the builder picks the block itself: the nearest element with a node's class (`n-<id>`, `nodeClass`
  in `@asr/core/page-tree`), and its `node_id` goes with the message (the prompt says to change that node with
  `update_node`). The chip names where the block sits, as the Layers panel does ("Opt-in › Section › Headline",
  rows and columns left out; `pageNodePath` in `packages/core/src/ai-builder/node-path.ts`, read as the person). Pages
  made of sections (v1) can't be selected.
- **Preview** (right): the draft of each funnel step in order (else each page of its website, home first, and the build's other pages), through a signed preview
  address (`lib/ai-builder/state.ts` `previewSrc`, 6 hours), in the same sandbox as the published page (custom pages: straight from the pages
  host when there is one, docs/FUNNELS.md "The pages host", so videos play). It switches to
  and reloads the page a tool just changed, keeping the scroll position. The new version loads hidden over the one on
  screen and replaces it once loaded (`PreviewFrame`), so a change appears in place instead of a blank reload; pop-ups and forms work as on the live page
  (submissions are real). Desktop, tablet and phone widths. A checkout step shows its checkout.
- **Preview bridge** (`lib/ai-builder/bridge.ts`): `/preview/<account>/<page>/html?pt=…&bridge=1` adds a small script to
  the sandboxed page that reports the scroll position and, while Select is on, outlines and sends the clicked element.
  The builder only accepts messages from its own iframe.
- **Top bar**: the target (funnel, page or website, linked), the version (vN) with the history panel and Restore (v0:
  before the build), Open in editor, Share preview (a 24-hour link anyone can open) and Publish, which asks in the chat:
  the assistant says what will go live and publishes only after the person confirms.
- **Build with AI buttons**: the Funnels and Websites lists' "Build with AI" and the "Edit with AI" of a funnel step and
  a website (`AiButton`, links from `lib/ai-builder-links.ts`) open the start page: `?target=funnel|website` focuses
  it, `?page=<id>` starts a build about that page (`buildSubjectForPage`; from a website's home page, about the whole
  website), in the page's own mode, and lists the earlier builds about it. `components/ai-builder/build-with-ai-button.tsx`
  (`BuildWithAiButton`, optional target and first message) starts one directly.

## In the page editor

The drag-and-drop builder's AI panel has a chat (`components/ai-builder/page-ai-chat.tsx`, `PageAiChat`, shown in the
builder's `#builder-ai-slot`). A message there goes to the page's own Build with AI chat (`pageChatAction`: the latest
build about this page, else a new one in the page's mode), streamed from the same turn route (`lib/ai-builder/stream.ts`)
with `editor: "builder"`, so the page tree tools (`update_node`, `insert_node`, ...) are offered whatever the
`PAGE_BUILDER` setting. "Ask AI" on a block (the window event `asr:page-ai`) picks that block: the next message carries it
as the selection with its `node_id`, and the AI changes only that block unless asked for more. When a tool changed the
page, the chat fires `asr:page-changed`, and the builder shows the new draft (or asks first when it has unsaved changes).
After a message that changed the page, "Undo this change" (after a confirm) puts it back to the version before that
message (`restoreBuildVersionAction`; the current draft stays in the page's history). When the panel first opens it shows
the page's chat so far (`pageChatHistoryAction`, `pageChatHistory` in `packages/core/src/ai-builder/page-chat.ts`: the
newest build about the page, its messages and an undo after each change), and the next message goes on with it. The
same versions are in Build with AI ("Open in Build with AI"). Nothing goes live until the
page is published.

The custom HTML page editor has the same chat behind its "Ask AI" button (a panel above the code and preview,
`#page-ai-slot`; the chat itself is rendered next to the editor so it survives the reload). With the panel open, an
element picked with "Find in code" goes with the next message as the selection, with its HTML. Unsaved code is saved
before a message is sent (the editor answers the chat's `asr:page-ai-send` event), and when the AI changed the page
the editor loads its version (asking first if something was typed since), with the panel still open.

## MCP

`list_ai_build_sessions`, `get_ai_build_session`, `restore_ai_checkpoint`, `list_ai_build_later_records`,
`delete_ai_build_records` (docs/MCP-TOOLS.md "Build with AI"). The build
tools themselves are the ordinary MCP tools, so any AI can do the same build from outside.

## Tests

- `packages/core/test/ai-build-tree-pages.test.ts`: pages a blocks build made with sections stored as a tree.
- `packages/core/test/ai-build-later-records.test.ts`: the records made after a version, what they're used for, and
  deleting them (in-use ones only after confirming).
- `packages/core/test/ai-builder.test.ts`, `ai-build-turn.test.ts`: sessions, versions, restore and the agent loop with a
  stand-in AI; `apps/web/test/ai-build-tools.test.ts`: the tool list and the account filled in, tool groups (`load_tools`, the groups a message starts with), `set_page_look` and `set_funnel_look` in blocks builds (a change kept for the version history, a read not), the cards' words for the page-tree tools ("Changed the headline", "Added a FAQ"), new images (at most 4 per turn, and how to place them), and a call repeated a third time refused.
- `packages/core/test/ai-build-page-images.test.ts`: a page image's prompt rules, size per shape and provider, WebP output, and the provider's reason on failure; `apps/web/test/mcp-generate-image.test.ts`: `generate_image`'s order (Library check, AI limit and key before the paid call), usage counted, the file removed if the library row is refused.
- `apps/e2e/tests/228-build-with-ai.spec.ts`: the whole screen with the account's own OpenAI key, answered by a scripted
  stand-in (`apps/e2e/servers/mocks.ts`, `openAiChat`): a custom page with a form made from its HTML, the preview, a
  re-prompt that edits only the headline (`edit_page_html`, same form), a version per message, usage counted, and
  "Undo this change".
- `apps/e2e/tests/230-build-with-ai-claude.spec.ts`: the same build on a Claude key (`anthropicChat`): the request shape
  (model, effort, prompt caching, refusal fallback) and an append-only thread, thinking blocks passed back unchanged.
- `apps/e2e/tests/233-build-with-ai-grok.spec.ts`: the same build on a Grok (xAI) key: the requests go to `api.x.ai`
  (OpenAI's chat API) with Grok's model, and the usage is counted against xAI.
- `apps/e2e/tests/231-build-with-ai-retry.spec.ts`: the provider fails (503 twice), the error stays after a reload, and
  "Try again" finishes the build from the saved message.
- `apps/e2e/tests/232-build-with-ai-funnel.spec.ts`: a whole funnel from one message (`funnelScript`): the funnel, its
  form and three custom HTML steps, the preview's step switcher, the funnel in Funnels, Publish asking first and going
  live only after the person confirms, and the live funnel (the opt-in form leads to the thank-you step, which greets
  the visitor by name).
- `apps/e2e/tests/238-build-with-ai-select-block.spec.ts`: Select in Build with AI on a builder page: the headline
  clicked in the preview goes with the message as its node id, and the AI changes only that block (`update_node`); a
  Word brief goes in as its text; Compare with previous shows the headline before and after; a new page made with
  ready sections in that build is stored as a page tree, and only block edits are offered (no `update_page`); the
  page's brand colour changes with `set_page_look`, and Undo puts it back.
- `apps/e2e/tests/239-build-with-ai-funnel-look.spec.ts`: a builder-blocks build makes a funnel from a template, then
  `set_funnel_look` gives every page the new brand colour in one call, and Undo puts each page back.
- `apps/e2e/tests/237-html-page-ai-chat.spec.ts`: the HTML page editor's "Ask AI": an element picked with Find in code
  and changed by the AI (`edit_page_html`), unsaved code saved first, the change loaded with the panel open, and Undo.
- `apps/e2e/tests/236-page-builder-ai-chat.spec.ts`: "Ask AI" on a headline in the drag-and-drop builder, a message in
  the AI panel's chat changes that block (`update_node` on its node id), the builder shows it without a reload, and
  "Undo this change" puts it back, and opened again the panel shows the chat so far.
- `apps/e2e/tests/234-build-with-ai-booking-funnel.spec.ts`: a call funnel whose booking step is a custom HTML page with
  its own booking form (`callFunnelScript`); live, booking a time goes on to the funnel's next step.
- `apps/e2e/tests/235-build-with-ai-website.spec.ts`: a website from the chat (`websiteScript`): the website with its pages
  (home first), the build about it (top bar link, preview), Websites, and `publish_website` after the person confirms;
  then the website's "Edit with AI" starts a new build about the site (its pages in the context) that edits the home page.
- `apps/e2e/tests/229-html-page-editor.spec.ts`: the custom HTML page editor (code view, click-to-edit, Find in code,
  history).
