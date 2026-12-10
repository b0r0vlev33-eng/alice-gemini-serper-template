# Personal Assistant — Cloudflare production

The active production application runs on **Cloudflare Workers + D1**. The repository branch used for production is `cloudflare/migration-foundation`.

## Live services

- Cloudflare Worker: https://personal-assistant.b0r0vlev33.workers.dev
- Telegram bot: `@MyMetalAssistantBot`
- Telegram webhook: `/api/telegram-webhook` on the production Worker
- Yandex Alice webhook: `/api` and `/api/alice` on the production Worker
- Production data: Cloudflare D1 database `personal-assistant-db`
- Daily music radar: 07:00 Europe/Moscow
- Friday heavy-music and free-cinema digests: 19:00 Europe/Moscow

## Development and verification

Install Node.js 22, then run:

```bash
npm install
npm test
```

Cloudflare deployment and resource configuration are documented in:

- [Cloudflare migration status](CLOUDFLARE_MIGRATION.md)
- [Cloudflare secrets guide](CLOUDFLARE_SECRETS.md)
- [Project backlog](PROJECT_BACKLOG.md)

Use `wrangler.toml` only for production resources. Use `wrangler.test.toml` only for the isolated migration test Worker and test D1 database. Never point the test Worker at production resources.

## Vercel compatibility

Vercel is no longer the active runtime for Telegram, Alice, storage, or scheduled digests. Its previous deployment is retained temporarily as a rollback/reference only while Cloudflare scheduled delivery is verified. Do not configure production webhooks or Cron Jobs on Vercel.

The one-time legacy Blob import has completed. Its script and dependency remain only as a migration audit/recovery utility; they are not imported by the Cloudflare Worker runtime. Source Blob objects remain untouched until the rollback window has ended.

## Security

Never commit or share bot tokens, OAuth refresh tokens, API keys, Cloudflare credentials, or user identifiers. Store runtime credentials in Cloudflare Worker Secrets and CI credentials in GitHub Actions Secrets. Never paste secrets into chat or logs.
