# One AI connection per client account

Every AI feature in a client account finds its key the same way. A client account manages its keys in
**Settings → AI** (`/s/<sub>/settings/ai`). An agency adds keys once in **Agency → AI settings** (`/agency/<id>/ai`),
and those keys are the default for the client accounts it includes (a per-account switch, `sub_accounts.agency_ai`, on by
default, 0897).

## Which key is used

`app.ai_key_resolve(sub_account_id, provider)` (0888, internal, SECURITY DEFINER, executable only by its owner) returns
one row with provider, model, encrypted_key and source:

1. The account's own key (`ai_credentials`). With a provider given, that provider's key. Without one, the most
   recently saved key.
2. Otherwise its agency's key (`agency_ai_keys`), chosen the same way, only when `sub_accounts.agency_ai` is on (0898). `agency_ai_keys.model` (0887) is the model the
   agency picked for client accounts. Null means the provider's default (`modelOrDefault`, `AI_PROVIDERS[p].defaultModel`).

The resolver is used by:

| Feature | Function | Checks |
|---|---|---|
| Page, funnel and website writing; form, email, document, course and contact helpers (`prepareAiRequest`) | `app.get_ai_credential` | `has_module(sub, 'funnels')` (unchanged) |
| "Ask AI" automation step | `app.workflow_ai_context` | service only |
| AI replies in Conversations | `app.conversation_ai_claim` | service only |
| Project Studio generators | `app.get_agency_ai_key` (web) and `app.ai_job_context` `keys` (runner) | unchanged; the account's own key for a provider takes the agency's place. They don't use the resolver and ignore the switch: generating is the agency's own delivery work (superadmin-only) |

Keys stay encrypted at rest (AES-256-GCM, `encryptSecret`). They are decrypted only on the server and never returned
to the browser; pages show the last four characters.

## The pages

- **Settings → AI** (account managers, `canManage`). It shows:
  - **In use**: the account's own key (provider, model and hint) or "Your agency's AI" (`getAiConnection`). The agency's
    key details are never shown in a client account: only `app.agency_ai_state` ('included', 'off' or 'none';
    `can_manage_sub_account`). `app.agency_ai_keys_for` (0888) is no longer executable by `authenticated` (0898).
  - **Your own keys**: the provider cards and Connect with OpenRouter.
  - **Connected AI apps (MCP)**: the per-account connection links, with a pointer to the per-person sign-in at
    `/account/apps`.
  - The old `/s/<sub>/pages/ai-settings` redirects here.
- **Agency → AI settings**: each saved key has a "model for client accounts" select, saved with
  `app.set_agency_ai_model` (`ai_settings.manage` or the platform owner). **Client accounts that use your AI keys** has a
  tick box per account, saved with `app.set_sub_account_agency_ai` (same checks). The column has no UPDATE grant, so a
  client account can't turn it on itself. Unticked: page and funnel writing, the helpers, Ask AI and AI replies don't
  fall back to the agency's key; the account can still add its own.
- Pages, the funnel builder's new page dialog and Conversations → AI replies no longer have their own key boxes. They show
  "Using your AI connection" with a link to Settings → AI.

## Billing

A provider bills whoever owns the key in use: the client for its own key, the agency for the agency's. Plan limits
(`ai_requests`) and usage events are counted the same way either way.
