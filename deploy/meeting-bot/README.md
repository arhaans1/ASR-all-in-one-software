# Meeting notetaker server

The server that joins Google Meet calls and records them (`services/meeting-bot`, docs/NOTETAKER.md). Give it a machine of its own:
it shares nothing with the WhatsApp or Drive workers. It opens no ports and needs no domain.

| File | What |
|---|---|
| `setup.sh` | One-shot setup: swap, Docker, firewall (SSH only), read-only deploy key, settings file, build, start. Safe to re-run. |
| `update.sh` | Pull the latest `main`, rebuild, restart. |
| `docker-compose.yml` | The bot, memory-capped; restarts on failure and after reboots. |
| `.env.example` | Every setting it reads. The real file is `/opt/asr/deploy/meeting-bot/.env` on the server. |

## Before you start

1. Migration `1536_meeting_notetaker` is applied to production and the app is deployed.
2. Cloudflare R2 is on (docs/R2.md).
3. Make the shared secret: `openssl rand -hex 32`. In Vercel (Production) add it as `MEETING_BOT_SECRET`, add
   `GROQ_API_KEY` (https://console.groq.com/keys), and redeploy.

## 1. The server

In the Hetzner Cloud console, **Add Server**: Ubuntu 24.04, 4 vCPU / 8 GB RAM (x86, shared is fine to start with), your SSH key, no
volumes or extra networks. The cheapest place is fine: the bot only makes outgoing connections.

## 2. Setup (from your own computer, in a checkout of this repository)

```bash
ssh root@SERVER 'bash -s' < deploy/meeting-bot/setup.sh
```

1. The first run installs everything and prints a **deploy key**. Add it in GitHub → repository → Settings → Deploy keys
   (read-only), and run the command again.
2. The second run makes the settings file. Put the secret in it: `nano /opt/asr/deploy/meeting-bot/.env`.
3. Run it once more: it builds and starts the bot, and ends with "The meeting notetaker is running".

Then open Client Hub → a client → **Meetings**. The "isn't set up yet" note is gone within a minute. Try **Record a
meeting** with a Meet you have open.

## Its own Google account

Recommended: guests are turned away by some meetings, and Google may refuse them altogether.

1. Make a Google account just for this, without anything else in it. Don't use a person's.
2. On a computer with Chrome and a checkout of this repository:

```bash
pnpm --filter @asr/meeting-bot run login -- "$PWD/google-state.json"
```

3. Sign in as that account in the window, and press Enter in the terminal.
4. Copy the file to the server, let only the bot read it, and delete your copy. It's as good as the password:

```bash
scp google-state.json root@SERVER:/opt/asr/deploy/meeting-bot/secrets/ && rm google-state.json
```

```bash
ssh root@SERVER 'cd /opt/asr/deploy/meeting-bot && chown 10001 secrets/google-state.json && chmod 400 secrets/google-state.json && echo "MEETING_BOT_GOOGLE_STATE=/secrets/google-state.json" >> .env && docker compose up -d'
```

Google ends such sign-ins now and then. If meetings start failing with "only lets signed-in people ask to join", do steps 2 to 4 again
(without adding the setting twice).

## Day to day

Updating (it leaves the meetings it's in, so do it when nothing is being recorded):

```bash
ssh root@SERVER 'bash -s' < deploy/meeting-bot/update.sh
```

Logs:

```bash
ssh root@SERVER 'cd /opt/asr/deploy/meeting-bot && docker compose logs --tail 100'
```

- **Changing the secret**: change it in Vercel and redeploy, then in `.env`, then `docker compose up -d`.
- **More meetings at once**: watch `docker stats` during busy hours. With room left, raise `MEETING_BOT_CAPACITY`; else set up a
  second server the same way, with the same secret and its own `MEETING_BOT_NAME`.
- **Recordings** wait in the `recordings` volume only until they're handed in. After a restart leftovers are sent first.

## When something's wrong

| What you see | What to do |
|---|---|
| The app says the notetaker is offline | `docker compose ps` and the logs. `docker compose up -d` starts it. |
| Log: `missing setting: MEETING_BOT_SECRET` | The setting is empty or shorter than 32 characters. |
| Log: "the app refused MEETING_BOT_SECRET" | The secret differs from Vercel's, or Vercel wasn't redeployed after adding it. |
| Log: "the app isn't set up yet" | Vercel has no `MEETING_BOT_SECRET`, or R2 is off there. |
| "Nobody let the notetaker in" | Someone in the meeting has to press Admit. |
| "The recording had no sound in it" | Look for `pulseaudio` or `ffmpeg` in the logs; restart the bot. |
| Every meeting "had a problem joining" | Google probably changed Meet: docs/NOTETAKER.md "When Google changes Meet". |
