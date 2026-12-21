# Social publisher

The social planner's publisher (docs/SOCIAL.md "Publishing"), always on in the `social` container on the Mumbai
server, next to the WhatsApp (QR) worker (`apps/wa-worker`, which replaced this app's Baileys worker in Dec 2026).

Every 30 seconds it publishes the Facebook and Instagram posts that are due, through `app.social_publish_claim` /
`app.social_target_result` as `app_service` (which the server's `wa_worker` login can assume). Each pass also retries
Facebook / Instagram replies and DMs that Meta was too busy for, and every 5 minutes refreshes post insights and
follower counts (the app's every-minute tick does the same, so nothing waits for it).

Settings (the server's `deploy/wa-worker/.env`, shared with the WhatsApp worker): `DATABASE_URL`, `APP_ENCRYPTION_KEY`;
optionally `SOCIAL_META_APP_SECRET` (adds `appsecret_proof` if the Meta app requires it) and `SOCIAL_PUBLISHER=off`.
It goes live when the server is updated (`deploy/wa-worker/update.sh`, or the automatic updates).

## Run locally

```bash
DATABASE_URL=… APP_ENCRYPTION_KEY=… pnpm --filter @asr/worker start
```
