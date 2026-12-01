# WhatsApp (QR) worker

A small always-on server that keeps one WhatsApp Web session per client account (a channel of
kind `whatsapp_qr`). It:

- shows the QR the client scans (Conversations → Channels → WhatsApp (QR))
- keeps the login in Supabase (table `whatsapp_qr_auth`, encrypted with `APP_ENCRYPTION_KEY`), so
  restarts and redeploys don't need a new scan
- puts incoming messages into the unified inbox and updates sent / delivered / read ticks
- sends messages for the inbox and automations

The app on Vercel calls it over HTTPS with a shared secret. It needs no inbound access from
anyone else.

> Unofficial: this uses WhatsApp Web (Baileys), not Meta's API. WhatsApp can ban numbers that send
> bulk or unsolicited messages. Use it for replies and expected messages, not cold broadcasts.

## Settings

| Where | Name | Value |
|---|---|---|
| Server `apps/worker/.env` | `WORKER_DOMAIN` | e.g. `wa.asrmediapro.com` |
| Server | `DATABASE_URL` | same as Vercel (the `app_server` pooler login) |
| Server | `APP_ENCRYPTION_KEY` | same as Vercel |
| Server | `WHATSAPP_WORKER_SECRET` | `openssl rand -hex 32` |
| Vercel | `WHATSAPP_WORKER_URL` | `https://wa.asrmediapro.com` |
| Vercel | `WHATSAPP_WORKER_SECRET` | the same secret |

## Free host: Oracle Cloud "Always Free"

**Recommended: Oracle Cloud Infrastructure (OCI) Always Free, an Ampere A1 VM (Arm), in the
Mumbai or Hyderabad region. Cost: ₹0 a month.** Always Free gives up to 4 Arm cores and 24 GB of
memory in total, plus 200 GB of disk and 10 TB of traffic a month. The worker needs about 1 core
and 1 GB.

Signup (done by you, not by Claude):

1. Go to <https://www.oracle.com/cloud/free/> → **Start for free**.
2. Enter your email, country (India) and name, then verify the email.
3. Choose a **home region**: *India West (Mumbai)* or *India South (Hyderabad)*. **It can't be
   changed later**, and Always Free servers only run in the home region.
4. Enter your address and verify your mobile number by SMS.
5. **Card verification:** add a credit or debit card. Oracle places a small temporary hold
   (about US$1 or the rupee equivalent) and reverses it. Prepaid, virtual and some debit cards are
   often refused. You are **not charged** unless you choose *Upgrade to Pay As You Go* later.
6. Wait for the account to be ready (usually minutes, sometimes a day).

Things to know:

- **Idle servers can be reclaimed.** Oracle may stop an Always Free server if over 7 days its CPU,
  network *and* memory use all stay under 20%. This worker uses little CPU, so it can trigger.
  To remove the risk, upgrade the account to *Pay As You Go*. Always Free servers stay free, but the
  card can be charged if you create anything beyond the free limits. That choice is yours.
- **"Out of capacity"** errors for Arm servers are common. Retry later, or pick 1 core / 6 GB.
- **Fallback, also ₹0:** a Google Cloud free-tier `e2-micro` (1 GB memory) in `us-central1`,
  `us-west1` or `us-east1`. It also needs a card, isn't reclaimed when idle, and includes 1 GB of
  outbound traffic a month.

## Create the server (OCI console)

1. **Compute → Instances → Create instance.**
2. Image: **Canonical Ubuntu 24.04**. Shape: **Ampere → VM.Standard.A1.Flex**, 1 OCPU, 6 GB.
3. Networking: keep the default VCN with a **public IPv4 address**. Download the SSH key.
4. After it starts, open **Subnet → Default security list → Add ingress rules** for TCP **80** and
   **443** from `0.0.0.0/0`.
5. At your DNS host (GoDaddy): add an **A** record `wa` pointing to the server's public IP.

## Install and run

```bash
ssh -i <key> ubuntu@<server-ip>
```

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

```bash
curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker ubuntu && exit
```

Log in again, then:

```bash
git clone https://github.com/arhaans1/ASR-all-in-one-software.git asr && cd asr
```

```bash
cp apps/worker/.env.example apps/worker/.env && nano apps/worker/.env
```

```bash
docker compose -f apps/worker/docker-compose.yml up -d --build
```

Check it: `curl https://wa.asrmediapro.com/health` should print `{"ok":true}`.
Then set `WHATSAPP_WORKER_URL` and `WHATSAPP_WORKER_SECRET` in Vercel and redeploy the app.

The repository is private, so `git clone` needs a GitHub login on the server, for example a
read-only deploy key or a fine-grained token with read access to this repository.

Update later:

```bash
cd asr && git pull && docker compose -f apps/worker/docker-compose.yml up -d --build
```

Logs: `docker compose -f apps/worker/docker-compose.yml logs -f worker`

## Run locally

```bash
DATABASE_URL=… APP_ENCRYPTION_KEY=… WHATSAPP_WORKER_SECRET=… pnpm --filter @asr/worker start
```
