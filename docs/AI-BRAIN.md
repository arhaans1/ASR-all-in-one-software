# The AI brain

One brain, two products:

- **Voice Account Manager** (`voice`): answers and makes the agency's in-app calls with its clients (docs/VOICE-AGENT.md). Trained by the agency.
- **Assistant** (`assistant`): does what a client account's people ask in a chat, and answers its contacts when Autopilot is on. Trained by each client account.

Both share the same training store, document search, tools and action log (`packages/core/src/ai-brain.ts`, `ai-brain-client.ts` for the browser;
tables in `packages/db/src/schema/ai-brain.ts`, migration `1542_ai_brain`).

## Who may use it

Off everywhere until someone turns it on, twice, per product:

1. **The agency**: Super admin → All agencies → **AI agents** (`ai_agent_agency_access`, `app.ai_agent_set_agency_access`; super admins only).
2. **Each account**: AI settings → **AI agents** (`ai_agent_account_access`, `app.ai_agent_set_account_access`; the platform owner and the
   agency's people with AI settings). It counts only while the agency's switch is on.

No row means off. `app.ai_agent_on(sub_account_id, product)` is the one rule; everything that talks, answers or acts asks it in the database first.
Migration 1542 turned both on for ASR Media Pro, and for its Meta App Review Demo account only.

## Training

`ai_brains` holds one row per owner: `sub_account_id` null is the agency's (the Account Manager), otherwise that account's (its Assistant). Name, photo,
language (Hinglish, Hindi, English), greeting, style, culture, brand voice, business info, offers, do's and don'ts, phrases, questions and answers,
and for calls the notice and the limits in minutes.

`ai_brain_documents` holds the **words** of documents: picked in the Library (PDF, Word, text; the person's own read of the file comes first) or pasted.
The prompt lists their titles; the agent looks passages up with `searchBrain` when it needs them. Nothing follows a file when it changes: add it again.

What a voice agent is told can be read by the caller's browser with some providers, so the training page says not to write anything there a client
mustn't see. Each client's own context is added per call, read as the caller (RLS).

| | Read | Change |
|---|---|---|
| Agency's brain | People with AI settings | `ai_settings.manage`, platform owner |
| Account's brain | The account's admins, its agency | The same, while it's on for the account |

## Voice providers

Calls run on the owner's own account with the provider, which bills them, never us: **Sarvam AI** or **ElevenLabs** (the most natural
Indian voices), **Google Gemini Live**, **OpenAI Realtime** or **xAI Grok Voice** (`VOICE_PROVIDERS`). With the first two, another AI can do the thinking
on the owner's own AI key (docs/VOICE-AGENT.md "Mixed mode"). Keys are sealed with `APP_ENCRYPTION_KEY` in `ai_voice_keys`; nobody can select the sealed value, and only the server gets it
(`app.ai_voice_key_for`, `app_service`), with the account's own key before its agency's. One key is in use at a time.

The Assistant doesn't use these: it runs on the account's AI connection (docs/AI-CONNECTION.md).

**Telling callers.** The providers' terms ask for some kind of notice that callers talk to an AI (ElevenLabs: before the call, and that it's recorded; OpenAI:
unless it's obvious; xAI: don't pass it off as a person). The settings say so next to each key, and the agency writes its own **Call notice**, shown
before the call and said first. The app itself never labels it "AI" to clients, and the agent is never told to deny being one.

## Actions

Both agents act through the same tools as AI apps do (the MCP tools, `registerTools` in `apps/web/src/lib/mcp/index.ts`), run in the server as the signed-in person: their role and RLS
apply, and the account is fixed (`accountTools` in `apps/web/src/lib/agents/tools.ts` leaves out anything that takes an agency or another account, and the agents' own settings). Calls have a short list of
changes and a few tools of their own: docs/VOICE-AGENT.md "Actions".

## Action log

Every tool an agent runs is one row in `ai_agent_actions`, written by the server only (`app.ai_agent_log`, through `logAgentAction`, which hides
secret-looking arguments and cuts long ones). Nobody can change or delete a row. The agency sees all of its accounts' rows; an account's admins see what its
Assistant did, its other people what they asked for themselves; what the Account Manager did on calls is for the agency only.

## MCP

`get_ai_agent_training`, `update_ai_agent_training`, `add_ai_agent_document`, `remove_ai_agent_document`, `list_ai_agent_actions`, `list_voice_agent_calls`,
`call_client_with_voice_agent`, `list_voice_agent_schedules`, `save_voice_agent_schedule`, `delete_voice_agent_schedule`
(`apps/web/src/lib/mcp/tools-ai-brain.ts`). Switches and keys are in the app only.
