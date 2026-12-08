# Cloudflare migration

This branch is an isolated migration scaffold. It must not replace the live
Vercel deployment until the migration checklist is complete.

## Current state

- Existing production remains on Vercel.
- Telegram webhook and Alice skill URLs are not changed by this branch.
- Spotify OAuth credentials and refresh tokens are not copied into Git.
- The large viewing-history catalogue remains in the existing source until a
  tested import path is implemented.
- D1 starts with a compatibility table (`blob_objects`) so existing logical
  Blob object keys can be migrated without changing their meaning.

## Cloudflare resources to create

1. A D1 database named `personal-assistant-db`.
2. Replace the placeholder `database_id` in `wrangler.toml` with the actual
   database ID.
3. Apply migrations with Wrangler only after reviewing the target database.
4. Configure secrets in Workers settings, never in source control.

## Migration order

1. Port storage access and build a read/write compatibility adapter.
2. Export Vercel Blob objects and import them into D1; verify object counts,
   keys, JSON parseability, and representative histories.
3. Port Telegram handlers and test with a separate test bot/webhook.
4. Port Spotify OAuth with a new callback URL; preserve the existing Spotify
   app credentials and rotate/re-authorize only if necessary.
5. Port scheduled music/news jobs and validate idempotency and UTC schedules.
6. Port Alice responses and measure the end-to-end response time against the
   Dialogs webhook deadline.
7. Run both hosts in parallel, then ask for approval before changing either
   production webhook URL.

## Initial secret names (values are entered in Cloudflare, not here)

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `CRON_SECRET`
- `GEMINI_API_KEY`
- `SERPER_API_KEY` (optional)
- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`
- `SPOTIFY_REFRESH_TOKEN`
- `LASTFM_API_KEY` (optional)

Do not add real values to GitHub Actions logs, source files, issue comments,
or chat messages.
