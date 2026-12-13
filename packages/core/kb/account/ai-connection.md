---
title: AI connection (Settings → AI)
summary: One place for the client account's AI. Every AI feature uses its own key, or the agency's AI when the agency includes it. Connect AI apps (MCP) from here too.
area: settings
position: 315
---

**Settings → AI** is the one place for this client account's AI. Find it under **Manage** › **Settings**, on the **AI** tab. Every
AI feature reads its key from here, so you add a key once:

- Funnel, page and website writing (Build with AI, Rewrite, new sections)
- Conversations: AI replies, Suggest a reply and Summarise
- Automations: Build with AI and the **Ask AI** step
- Forms, emails, documents, courses and contact helpers (Build with AI, Write with AI, Find with AI, AI summary)

## Who can use it

Account owners, account admins and your agency's team. Other team members don't see the page; the AI features still
work for them with the account's connection.

## Which key is used

The **In use** card shows which key AI features use right now, and whose it is:

1. **Your own key**: a Claude (Anthropic), ChatGPT (OpenAI), Grok (xAI) or OpenRouter key saved on this page. If you save
   more than one, the most recently saved one is used. AI usage is billed by that provider to you.
2. **Your agency's AI**: if this account has no key of its own and your agency includes its AI for this account, AI
   features use your agency's key. You don't see its details (provider, model or key); AI usage is billed to your agency.
   Below the list, the card says whether your agency's AI is included or not.
3. **No AI connected yet**: add your own key. If your agency's AI isn't included, ask your agency, or use your own key.
   Until then, AI features ask for a key (AI replies hand every conversation straight to your team).

Your own key always comes first. Remove it and the account goes back to your agency's AI, if it is included.

## Add your own key

1. Go to **Settings → AI**.
2. Either click **Connect AI with OpenRouter** (sign in to OpenRouter and approve; no key to copy), or, in a provider's
   card, choose the **Model**, paste the **API key** and click **Save key**.
3. To change the model later, pick it and click **Save**: the key stays. Leave **Replace key** blank to keep the key.
4. **Remove key** asks first: AI features that use it stop (or go back to your agency's AI, if included) until a key is added again.

Keys are encrypted when saved and never shown again; only the last four characters are shown.

## Connected AI apps (MCP)

The **Connected AI apps (MCP)** card on the same page is where you connect Claude, ChatGPT, Grok or another MCP app to
this account. The recommended way is to sign in from the app (your profile › **Connected AI apps**), which works as you in
every account you can open. For apps that can't sign in, **Advanced: connection links** on this page makes a private link (**New connection**) for this one client account, pages only.

From an AI app, `get_ai_settings` shows this page (never a key or a link), `set_ai_model` changes a key's model,
`delete_ai_key` removes a key and `revoke_ai_connection_link` turns off a connection link. Adding keys and links stays
here.

## Common problems

- **"Add your AI key first (Settings → AI)"**: the account has no key and your agency's AI isn't included. Add one here.
- **"Check it in Settings → AI"**: the provider rejected the key (wrong, expired or out of credit). Replace it, or remove it
  to use your agency's AI (if included).
- **The page isn't in the sidebar**: only account owners, account admins and agency staff see it.
