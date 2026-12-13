---
title: AI settings and spend
summary: Add your agency's AI provider keys, choose which model does each job, set prices and monthly budgets per client account, edit AI skills, and see what the AI generators cost.
area: ai
position: 80
---

The AI generators in Project Studio (sales copy, ad copy, page builds, product mockups, LMS banners and image ads) run
on your agency's own AI provider keys, so the providers bill your agency directly. You set this up under **AI settings**
in the agency menu (`/agency/<your agency>/ai`) and follow the costs under **AI spend** (`/agency/<your agency>/ai/spend`).
The prompts behind each generator are on **AI skills** (`/agency/<your agency>/ai/skills`).

Your provider keys are also the default AI connection of the client accounts you include: page and funnel writing, AI
replies on website chat and WhatsApp, the Ask AI automation step and the other "with AI" helpers use them in any included
client account that hasn't added its own key. A client account that adds its own key in **Settings → AI** uses that
instead (and its provider bills the client). The client account's **Settings → AI** page shows "Your agency's AI", never
your key, provider or model.

## Who can use it

| Page or action | Who |
|---|---|
| **AI settings**: keys, models, prices, budgets | People with **AI settings and keys** (agency owners and admins by default) |
| **AI skills**: view | People with AI settings and keys, or Edit AI generator skills |
| **AI skills**: save a new version | Agency owners only (**Edit AI generator skills**) |
| **AI spend** | Everyone on the agency team (all client accounts) |
| Run a generator in a client account | **Generate with AI** in that account. It's a super-admin-only permission: the platform owner switches it on for your agency, then agency owners and admins have it, and clients only get it one person at a time. |

People with Project Studio in a client account also see that account's own spend in Project Studio.

## Add your provider keys

1. Go to **AI settings**.
2. In **Provider keys**, find the provider: **Anthropic (Claude)**, **OpenAI**, **xAI (Grok)** or **OpenRouter (your own
   key)**.
3. Paste the key in the box (**Paste key**) and click **Save**.

The provider then shows a badge with the last characters of the key. Keys are encrypted when saved and nobody can read
them back. Client accounts you include use these keys unless they add their own.

## Choose which client accounts use your keys

**Client accounts that use your AI keys** lists every client account with a tick box. New accounts are ticked.

- **Ticked (Included)**: the account uses your keys when it has none of its own, and your provider bills you.
- **Unticked (Not included)**: page and funnel writing, AI replies, the Ask AI step and the other "with AI" helpers don't
  use your keys there. The account can still add its own key in **Settings → AI**. The generators you run in Project
  Studio still use your keys: that's your agency's own work.

Client accounts never see your key, provider or model; their **Settings → AI** page only says whether your agency's AI
is included.

Next to a saved key, the **model for client accounts** box picks the model client accounts use with it for single-call
features (page writing, AI replies, Ask AI). It starts on the provider's default. The generators keep their own models
(below).

To change a key, paste the new one (**Replace key**) and save. To remove one, click the bin icon and confirm; AI jobs
that use it stop until you add a key again.

You don't need every provider. If you haven't changed a job's model and its default provider has no key, the job uses
the first provider that has one, in this order: Anthropic, OpenAI, xAI, OpenRouter. So an agency with only an xAI key
can still run every job. OpenRouter doesn't make images.

## Choose which model does each job

In **Which model does each job** there's one row per job type:

| Job | Default |
|---|---|
| **Copy** | Anthropic, claude-sonnet-5-5 |
| **Page build** | Anthropic, claude-opus-5-5 |
| **Images** | OpenAI, gpt-image-2.6 |
| **Image checks** | Anthropic, claude-sonnet-5-5 |

To change one, pick the provider, type the model name, and click the save icon on that row. A row you haven't changed
shows "(default: <model>)". A model you picked is always used; if its provider has no key, the job stops and says which
key to add.

## Set a monthly budget per client account

**Monthly AI budget per client account** lists every client account with what it has spent this month and its cap in
US dollars.

1. Type a cap in **Cap (USD)** for the account (leave it empty for no cap).
2. Click the save icon on that row.

What happens:

- **At 80%** of the cap, the agency owners get an email, and a warning shows on the AI spend page and in the account's
  Project Studio.
- **At 100%**, new AI jobs for that account stop until you raise the cap. The check happens before any call, so nothing
  more is spent.

Months follow India time. The table marks accounts at 80% or more with a percentage badge, and at 100% with **stopped**.

## Prices

The **Prices** table lists each model with its rates, used to work out what every call costs:

- text models: input and output per million tokens, cache read and write per million tokens;
- image models: price per low, medium and high quality image;
- a batch multiplier (for example 0.5 when a batch API is half price).

To use your own rates (for example if you have a discount), change the numbers and click the save icon on that row.
This saves a new price version for your agency, marked "yours". Past usage keeps the price it was charged at. A model
with no price logs $0.

## AI skills

A skill is the prompt behind a generator, plus its reference files. **AI skills** lists each one with its version, the
number of reference files and whether it's the **platform default** or **your version**.

- Click **View** (or **View / edit** if you're the agency owner) to see the prompt.
- To change it, edit the text and click **Save new version**. It's saved as a new version for your agency only. Old
  versions are kept, so earlier jobs can be reproduced, and reference files carry over.

If the page says some skills are "Not imported yet", the platform team hasn't loaded them.

## See what AI costs

**AI spend** shows, for the month you pick (any of the last 6 months):

- **Spend** for the month compared with the previous month, **AI calls**, **Images made** and **Jobs with spend**;
- **Spend per day**;
- **By client account**: each account against its cap ("unlimited" if it has none), with a link to change caps;
- **By project (funnel)**, **By person** and **By model**;
- **Most expensive jobs**, each linking to the job's page in the client account's Project Studio, where every call is
  broken down by model, tokens or images, batch and cost.

Click **Download CSV** for one row per call. A banner at the top warns when any account is over 80% of its budget, or
that new AI jobs are stopped.

Amounts use real provider prices in US dollars, and days follow India time. Usage is charged to whoever started the
job, at the price in force at the time of the call.

## How it connects

- [Project Studio](/help/project-studio): where the generators run and their own spend page.
- [Agency team and roles](/help/agency-team-and-roles): the AI permissions and the super-admin-only "Generate with AI".
- [Plan and usage](/help/plan-and-usage): your agency plan's own monthly AI request allowance.

## Use it from AI apps (MCP)

- `get_agency_ai_settings`: which providers have a key (never the key), routing, prices, and each client account's agency AI,
  cap and spend this month.
- `set_ai_routing`, `set_ai_price`, `set_ai_key_model`: which model each job uses, your prices, and the model client
  accounts use with a key.
- `set_ai_budget` and `set_client_agency_ai`: a client account's monthly cap, and whether it may use your keys.
- `remove_ai_key`: removes a provider's key. Keys are added in the app only.
- `get_ai_spend`: the spend for this month or an earlier one.
- `list_ai_skills`, `get_ai_skill`, `update_ai_skill`: read the skills and save a new version of a prompt.

The generators themselves can be run from an AI app inside a client account (`get_cam_inputs`, `save_cam_inputs`,
`start_generator`, `list_generator_jobs`, `get_generator_job` and others); they use your agency's keys and respect the
budget. See [Project Studio](/help/project-studio).

## Troubleshooting

- **"Paste the full key"** The key is too short. Copy the whole key from the provider.
- **"Enter the model's name"** or **"That model name is too long"** Type the provider's exact model name.
- **"The cap can't be below $0"** or **"The cap can be at most $1,000,000"** Enter a cap in that range, or leave it empty.
- **"Image prices can't be below 0"** Prices must be 0 or more.
- **New AI jobs are stopped** for an account. It reached its monthly cap. Raise the cap in **Monthly AI budget per client
  account**, or wait for the next month.
- **A job stops asking for a key.** The model you picked for that job uses a provider without a key. Add the key or
  change the job's model.
- **Starting a job says I can't generate with AI.** "Generate with AI" isn't switched on for your agency. The platform
  owner turns it on (you can see its state at the bottom of the **Roles** page).
- **I can't see AI settings.** You need the AI settings and keys permission. Ask an agency owner.
