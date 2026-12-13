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
- **Restoring** (`restoreBuildCheckpoint`): every page the build touched gets its draft from that version (version 0: as
  before the build), through the page's own version history (a "restore" version is kept first, so a restore can be
  undone). Live pages change when published. Records created after that version are listed, never deleted silently: the
  person decides, and forms or calendars with submissions or bookings are named.
- **Usage**: each request counts against the plan's AI limit (`assertWithinMeter`) and records its tokens with
  `recordAiUsage` (feature `ai_build`). The provider bills whoever owns the key.

## MCP

`list_ai_build_sessions`, `get_ai_build_session`, `restore_ai_checkpoint` (docs/MCP-TOOLS.md "Build with AI"). The build
tools themselves are the ordinary MCP tools, so any AI can do the same build from outside.
