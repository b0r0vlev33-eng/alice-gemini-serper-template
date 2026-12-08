# Cloudflare migration

This branch is an isolated migration. The live Vercel deployment remains
untouched until the full migration is tested and an explicit production switch
is approved.

## Verified foundation

- D1 database: `personal-assistant-db`.
- D1 ID: `95e0096a-2a88-40b3-9221-6388c4669f9d`.
- Initial D1 schema is applied and verified remotely.
- Isolated Worker: `personal-assistant-migration-test`.
- Test URL: `https://personal-assistant-migration-test.b0r0vlev33.workers.dev`.
- `/health` confirms the Worker and D1 binding.
- D1 JSON read/write/delete probe passes.
- GitHub Actions tests and isolated Worker deployment pass.
- The test Worker has no Cron Triggers and is not registered as a Telegram webhook.

## Ported into the isolated Worker

- D1-backed compatibility storage for former Vercel Blob JSON objects.
- Telegram webhook, feedback buttons, audio file-id history, and command routing.
- Telegram webhook setup endpoint, protected by `CRON_SECRET`.
- Yandex Alice webhook at `/api` and `/api/alice`.
- Spotify playback, profile and recommendation commands using D1 state.
- Spotify OAuth login and callback at `/api/spotify/login` and `/api/spotify/callback`.
- Daily music radar and Friday weekly metal digest handlers.
- Scheduled handler dispatch for the existing UTC schedules.
- Optional TMDB discovery with watched-history exclusions and D1 cache; static
  catalogue remains the fallback when `TMDB_API_KEY` is absent.

These are code-port and isolated deployment milestones. Live integrations are
not active until the required secrets are configured and the endpoints are
tested with separate credentials.

## Data migration

The manual GitHub Actions workflow `Import Vercel Blob into Cloudflare D1`
exports only these private state prefixes:

- `music-trends/`
- `music-recommendations/`
- `recommendations/`

It writes temporary SQL files in the Actions runner and imports them into D1.
It does not delete or modify the Vercel source objects. It is intentionally
manual and requires a GitHub Actions secret named `BLOB_READ_WRITE_TOKEN`.
The existing Vercel Blob store remains intact as a rollback source.

The viewing-history and recommendation catalogue are already included in the
repository source; they are not Vercel Blob objects.

## Secrets required in the Cloudflare Worker

Secrets can be synchronized to the isolated test Worker with the manual GitHub Actions workflow `Configure isolated Cloudflare Worker secrets`. Add the following as GitHub Actions repository secrets first; the workflow uploads only non-empty values to `personal-assistant-migration-test`. It never configures the production Worker:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `CRON_SECRET`
- `GEMINI_API_KEY`
- `SERPER_API_KEY` (optional web search)
- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`
- `SPOTIFY_REDIRECT_URI`
- `SPOTIFY_REFRESH_TOKEN`
- `TMDB_API_KEY` (optional; enables dynamic film/series catalogue)

Optional plain-text variable:

- `APP_TIME_ZONE` (defaults to `Europe/Moscow`)

Never commit secret values, put them in issue comments, or send them in chat.
The existing Vercel Spotify refresh token is not automatically copied. The
Cloudflare OAuth callback can issue a fresh token; save it as the Worker secret
`SPOTIFY_REFRESH_TOKEN`.

## Spotify OAuth setup

1. Keep the existing Vercel callback URI in the Spotify Developer Dashboard
   while Vercel remains live.
2. Add the final Cloudflare Worker callback URI as a second Redirect URI.
3. Set the exact same URI as `SPOTIFY_REDIRECT_URI` in Cloudflare.
4. Open `/api/spotify/login` on the final Worker host and complete authorization.
5. Save the displayed refresh token as the Cloudflare Worker secret
   `SPOTIFY_REFRESH_TOKEN`.

Do not point the live Telegram bot or Yandex skill at the test Worker.

## Remaining migration gates

1. Add the source Blob token as GitHub Actions secret and run the manual,
   read-only Blob export/import workflow; verify object counts and sample keys.
2. Configure Cloudflare Worker secrets and verify Spotify, Gemini, Serper,
   Telegram, and TMDB integrations with test credentials.
3. Create or use a separate Telegram test bot, then register only its webhook
   with the protected `/api/telegram-setup` endpoint.
4. Test Alice against a separate Yandex Dialogs test skill and measure its
   response time.
5. Validate both scheduled jobs without sending duplicate production digests.
6. Confirm data parity, retries, rate limits, logs, and rollback steps.
7. Only after all gates pass, ask for approval before changing production
   webhook URLs or deploying the production Worker.

## Existing production

Vercel remains the active production host. Do not remove its environment
variables, Blob objects, schedules, webhook, or deployment while this branch
is being validated.
