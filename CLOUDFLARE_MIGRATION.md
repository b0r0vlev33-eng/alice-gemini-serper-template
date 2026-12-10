# Cloudflare migration status

Last reviewed: 10 December 2026.

> **Security:** this repository is public. Never commit API keys, bot tokens, OAuth refresh tokens, Cloudflare credentials, or user identifiers. Runtime credentials belong in Cloudflare Worker Secrets; CI inputs belong in GitHub Actions Secrets. Never paste secrets into chat or logs.

## Production — active

- Production Worker: `https://personal-assistant.b0r0vlev33.workers.dev`.
- Production D1: `personal-assistant-db` (the production database ID remains in `wrangler.toml`).
- Telegram production webhook points to the production Worker. The live bot is `@MyMetalAssistantBot`.
- Yandex Alice webhook routes are mounted at `/api` and `/api/alice`; the Cloudflare `/api` route smoke test passed. The live skill's configured webhook URL in Yandex Dialogs has not yet been independently verified.
- Production Spotify OAuth callback: `https://personal-assistant.b0r0vlev33.workers.dev/api/spotify/callback`.
- Production Spotify token refresh and read-only `/me` API check passed.
- Production Ozon/Serper and cinema/Kinopoisk smoke checks passed.
- D1, Telegram, Alice, and provider health checks passed during the production cutover.
- Legacy Vercel Blob state import completed successfully (GitHub Actions run 48517664607): 2 private objects were read from the approved prefixes and submitted for additive import into production D1. The verification query reports 65 total D1 JSON objects (3 music-trends, 2 music-recommendations, 1 recommendations). Existing D1 keys were preserved with `ON CONFLICT DO NOTHING`; source Blob objects were not changed or deleted.
- The owner-only Telegram self-test is deployed. The authenticated production check confirmed Telegram Bot API access, the Cloudflare production webhook, D1 read access, all nine music menu mappings, and successful delivery of the diagnostic message to the existing owner chat. The real inline callback is awaiting one tap on the test button.
- Cloudflare Cron Triggers are active:
  - `0 4 * * *` UTC = 07:00 Europe/Moscow, daily music radar.
  - `0 16 * * 5` UTC = 19:00 Europe/Moscow, Friday metal + free-cinema digests.
- The Vercel `vercel.json` on both the legacy `main` branch and active migration branch contains no Cron Jobs. Vercel preview deployments are now disabled. The old production deployment/domain remains temporarily as a rollback/reference only; it must not receive Telegram/Alice webhooks or send scheduled digests. The Vercel Cron dashboard setting itself has not been independently inspected.

Production cutover and schedule activation were explicitly approved. A tested code-only production deployment has also completed: it preserved the existing Worker secrets and Telegram webhook, retained both Cron Triggers, and passed production health and Alice smoke checks. Do not change the live Telegram webhook, production Worker secrets, production D1, or schedule expressions during test work.

## Isolated test Worker — separate resources

- Test Worker: `https://personal-assistant-migration-test.b0r0vlev33.workers.dev`.
- Test D1: `personal-assistant-test-db` (configured in `wrangler.test.toml`).
- Test and production D1 IDs are different. A regression test (`test/config-isolation.test.js`) prevents them from being accidentally made equal.
- `MIGRATION_TEST_MODE = "true"`. Test Cron expressions mirror production only to validate configuration; the scheduled handler exits before delivery or scheduled D1 writes.
- All test migrations, table checks, D1 probes, and test Worker deployments use `wrangler.test.toml`. Never apply test migrations with `wrangler.toml`.
- The isolated Worker intentionally has no production Telegram bot token or production chat destination; the secret-bulk sync verified both keys were deleted. Do not copy the legacy production bot secret into the test Worker.

The production bot credential is currently stored in the GitHub Actions secret named `TEST_TELEGRAM_BOT_TOKEN` for historical compatibility with the production cutover workflow. Despite its legacy name, it is the live production bot credential. Never use it as a test bot token.

To configure a separate test bot later, create a new bot with BotFather and add these GitHub Actions repository secrets:

- `ISOLATED_TEST_TELEGRAM_BOT_TOKEN`
- `ISOLATED_TEST_TELEGRAM_CHAT_ID`

The secret-sync workflow compares the isolated token with the live production token and refuses to attach the production bot to the test Worker. If no distinct test bot token is supplied, it removes both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` from the test Worker.

## Test Worker secrets

The manual/marker-gated workflow `Configure isolated Cloudflare Worker secrets` targets only the test Worker. Supported GitHub Actions secrets:

- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- `GEMINI_API_KEY`.
- `SERPER_API_KEY`.
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`.
- `TEST_SPOTIFY_REDIRECT_URI` — exactly `https://personal-assistant-migration-test.b0r0vlev33.workers.dev/api/spotify/callback`.
- `TEST_SPOTIFY_REFRESH_TOKEN` — optional test OAuth token; the production refresh token must never be copied into test configuration.
- `TMDB_API_KEY`.
- `TEST_CRON_SECRET` — separate from the production CRON secret.
- `ISOLATED_TEST_TELEGRAM_BOT_TOKEN` and `ISOLATED_TEST_TELEGRAM_CHAT_ID` — only after creating a genuinely separate test bot.

Spotify token refresh succeeded on the test Worker. The latest profile API check returned HTTP 429 with `Retry-After: 73050` seconds (about 20 hours); this is rate limiting, not `invalid_client`. Avoid further Spotify profile/catalog probes until the retry window clears. When the listening profile is available, the recommendation handler uses the Deezer fallback and now enriches album year and artist genre; it safely refuses to recommend blindly if profile/history endpoints are unavailable. Deezer fallback tracks now enrich album release year and artist genre when the public catalog provides them.

## Implemented modules

- Telegram commands, menu, feedback buttons, audio file-id history, and protected webhook/setup routes.
- D1-backed compatibility storage for former Vercel Blob JSON objects.
- Alice webhook handler and Gemini-backed dialogue.
- Spotify playback, profile, personalized discovery, Russian/foreign modes, feedback, no-repeat history, and OAuth callback.
- Daily metal-news/music radar and Friday metal digest.
- Weekly free-cinema digest using TMDB availability; subscription, rental, and purchase offers are excluded from free/ad-supported picks.
- Kinopoisk title/year lookup and rating fallback.
- Ozon product search via Serper, with review evidence shown only when it is present in returned sources.
- Ozon pickup-email parser and D1 deduplication are implemented, but inbound Cloudflare Email Routing is not configured.

## Verification record

- Migration-branch unit suite: 126 tests passed, 0 failed (latest completed test run).
- Main-branch CI was fixed to install dependencies before running `npm test`.
- Production cutover and schedule activation workflows completed successfully.
- Isolated Worker deployment, separate D1 migration application, table checks, health endpoint, and D1 read/write/delete probe passed.
- Read-only provider smoke checks verified Spotify API, Serper/Ozon search, TMDB, and Kinopoisk card/rating lookup.
- A complete isolated Alice/Gemini webhook smoke test passed.
- A live Spotify recommendation smoke test previously produced a Deezer-backed personalized list. Later profile calls were rate-limited; the CI now classifies HTTP 429 separately and skips only the Spotify recommendation probe while continuing D1, Alice/Gemini, and protected-route checks.
- Ozon review evidence is best-effort: the live smoke test has returned both matches and no matches depending on the search response. The bot must not invent review summaries.

Useful protected test endpoints:

- `GET /health`
- `GET /health/integrations`
- `POST /api/integration-smoke-test` (Bearer `TEST_CRON_SECRET`)
- `POST /_internal/storage-check` (test-only storage probe)
- `POST /api/spotify/recommendation-test?mode=personal` (test-only, read-only recommendation probe)

## Remaining work

1. Verify the first real production daily digest on 10 December 2026 at 07:00 Moscow time and the first Friday digest on 11 December at 19:00 Moscow time. Confirm exactly one delivery from Cloudflare.
2. Monitor Spotify catalog rate limits and validate top artists, recent tracks, saved tracks, and the enriched Deezer fallback after the API window clears.
3. Create a separate Telegram test bot and add `ISOLATED_TEST_TELEGRAM_BOT_TOKEN` and `ISOLATED_TEST_TELEGRAM_CHAT_ID`; do not reuse the legacy production secret.
4. Create a separate Yandex Dialogs test skill and verify voice responses/latency without changing the live skill.
5. If Ozon pickup notifications are wanted, use a domain managed in Cloudflare DNS, configure a dedicated Email Routing alias, and validate sender authentication before enabling forwarding.
6. If proactive BORK voice announcements are required, add a separate supported TTS/home-automation bridge; an idle Yandex Station skill cannot spontaneously speak without a supported push/TTS path.
7. Keep a documented rollback procedure and observe production logs, retries, rate limits, D1 parity, and scheduled delivery over several days.

## Data migration and rollback

- The one-time Blob import workflow has completed for the approved private state prefixes. It is additive, preserves existing D1 keys, and does not delete or modify source Blob objects.
- The viewing-history/recommendation catalogue is repository data, not a Blob object.
- Keep Vercel deployment and Blob data intact until Cloudflare production has completed several successful scheduled runs.
- Never point the Yandex Dialogs live skill at the test Worker.
- Never run test D1 migrations or test storage probes against the production D1.
