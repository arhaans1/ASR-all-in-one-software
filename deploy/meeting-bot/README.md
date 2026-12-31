# Meeting notetaker server

The server that joins Google Meet calls and records them (`services/meeting-bot`, docs/NOTETAKER.md). It can share its
machine with the Drive import worker (below), not with the WhatsApp worker. It opens no ports and needs no domain.

| File | What |
|---|---|
| `setup.sh` | One-shot setup: swap, Docker, firewall (SSH only), read-only deploy key, settings file, build, start. Safe to re-run. |
| `update.sh` | Pull the latest `main`, rebuild, restart. |
| `docker-compose.yml` | The bot, memory-capped; restarts on failure and after reboots. |
| `.env.example` | Every setting it reads. The real file is `/opt/asr/deploy/meeting-bot/.env` on the server. |

## Before you start

1. Migrations `1537_meeting_notetaker`, `1540_notetaker_access` and `1541_notetaker_guest` are applied to production and the app is deployed.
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

Needed in practice: Google blocks guests that join from a server ("You can't join this video call"), and nobody in the meeting even
sees them ask. The account is `asr.teamoperations@gmail.com`. With another one, set `NOTETAKER_GOOGLE_EMAIL` in Vercel to it too: the app invites
that address to the calendar events it records, so Google lets it in without anyone pressing Admit.

1. Use an account just for this, with nothing private in it. Its name is what people see in the meeting: call it "ASR Notetaker" or
   the like (https://myaccount.google.com → Personal info).
2. On a computer with Chrome and a checkout of this repository, open a tunnel so that Google sees the server's address from the start, and
   leave it open:

```bash
ssh -N -D 1080 root@SERVER
```

3. In another terminal:

```bash
pnpm --filter @asr/meeting-bot run login -- "$PWD/google-state.json" socks5://127.0.0.1:1080
```

4. Sign in as that account in the window that opens, and press Enter in the terminal. It says whose sign-in it saved.
5. Copy the file to the server and delete your copy. It's as good as the password: never send it or commit it.

```bash
scp google-state.json root@SERVER:/opt/asr/deploy/meeting-bot/secrets/ && rm google-state.json
```

6. Let only the bot read it, and turn it on (safe to run again):

```bash
ssh root@SERVER 'cd /opt/asr/deploy/meeting-bot && chown 10001 secrets/google-state.json && chmod 400 secrets/google-state.json && sed -i "/^MEETING_BOT_GOOGLE_STATE=/d" .env && echo "MEETING_BOT_GOOGLE_STATE=/secrets/google-state.json" >> .env && docker compose up -d --force-recreate && sleep 60 && docker compose logs --tail 20'
```

The log then says `signed in to Google as ASR Notetaker (asr.teamoperations@gmail.com)`. The bot keeps the session fresh by itself (on its
`recordings` volume, not in `secrets`). Google still ends sign-ins now and then, for one when the password changes: the log says "the Google sign-in
has ended" and meetings fail with "The notetaker's Google sign-in has ended". Then do steps 2 to 6 again.

## Day to day

Updating (it leaves the meetings it's in, so do it when nothing is being recorded):

```bash
ssh root@SERVER 'bash -s' < deploy/meeting-bot/update.sh
```

Logs:

```bash
ssh root@SERVER 'cd /opt/asr/deploy/meeting-bot && docker compose logs --tail 100'
```

- **Together with the Drive import worker** (`deploy/drive-worker`): both run from `/opt/asr`, each as a Compose project of its own, so
  either `update.sh` rebuilds and restarts only its own container. Their limits (6 GB here, 768 MB there) leave under 1 GB of an 8 GB server for
  the system: don't raise them, or `MEETING_BOT_CAPACITY`, without a bigger server. Run one update at a time.
- **Changing the secret**: change it in Vercel and redeploy, then in `.env`, then `docker compose up -d`.
- **More meetings at once**: watch `docker stats` during busy hours. With room left under its 6 GB, raise `MEETING_BOT_CAPACITY`; else set up a
  second server the same way, with the same secret and its own `MEETING_BOT_NAME`.
- **Recordings** wait in the `recordings` volume only until they're handed in. After a restart leftovers are sent first.

## When something's wrong

| What you see | What to do |
|---|---|
| The app says the notetaker is offline | `docker compose ps` and the logs. `docker compose up -d` starts it. |
| Log: `missing setting: MEETING_BOT_SECRET` | The setting is empty or shorter than 32 characters. |
| Log: "the app refused MEETING_BOT_SECRET" | The secret differs from Vercel's, or Vercel wasn't redeployed after adding it. |
| Log: "the app isn't set up yet" | Vercel has no `MEETING_BOT_SECRET`, or R2 is off there. |
| "Google blocked the notetaker from joining" | Google said no, not the host. Give it its own account (above). Already has one: look at **What the notetaker saw** on the meeting, and see that the account is a guest of the event. |
| "The notetaker's Google sign-in has ended" | Make a new one: "Its own Google account", steps 2 to 6. |
| It stays in meetings after everyone left | The log couldn't read the account's name: set `MEETING_BOT_GOOGLE_NAME`. |
| "Nobody let the notetaker in" | Someone in the meeting has to press Admit. |
| "The recording had no sound in it" | Look for `pulseaudio` or `ffmpeg` in the logs; restart the bot. |
| Every meeting "had a problem joining" | Google probably changed Meet: docs/NOTETAKER.md "When Google changes Meet". |
