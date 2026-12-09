# Cloudflare migration

> **Security notice:** this GitHub repository is public. Never put API keys, bot tokens,
> OAuth refresh tokens, Cloudflare credentials, or other secrets in source files,
> workflow YAML, commits, issues, pull requests, or artifacts — even temporarily.
> Deleting a value later does not remove it from Git history. Use GitHub Actions
> Secrets for CI inputs and Cloudflare Worker Secrets for runtime credentials.
> If a credential was ever committed or exposed in logs, revoke and rotate it.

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
- GitHub Actions tests pass (120/120) on the current branch, including music classification, weekly free-cinema provider filtering, protected Worker routing, Ozon product-search parsing, and Ozon pickup-email event handling.
- The isolated Worker deployment and live Gemini webhook smoke test pass.
- D1 migration `0002_ozon_email_events.sql` is applied in the isolated test database.
- The isolated test Worker now has the same two Cron schedules as production for configuration validation. Its `scheduled()` handler exits immediately in `MIGRATION_TEST_MODE`, so it sends no Telegram messages and performs no scheduled D1 writes. The live Telegram bot webhook was later switched to the production Worker; scheduled digests remain disabled in production until the separately gated schedule activation.

## Ported into the isolated Worker

- D1-backed compatibility storage for former Vercel Blob JSON objects.
- Telegram webhook, feedback buttons, audio file-id history, command routing, a compact six-row reply keyboard, and a grouped `/help` guide.
- Telegram webhook setup endpoint, protected by `CRON_SECRET`.
- Yandex Alice webhook at `/api` and `/api/alice`.
- Spotify playback, profile and recommendation commands using D1 state; music discovery excludes played/saved/rejected tracks and profile library scans are bounded for responsiveness.
- Spotify OAuth login and callback at `/api/spotify/login` and `/api/spotify/callback`.
- Daily music radar and Friday weekly metal digest handlers.
- Friday free-cinema digest: crime/thriller/mystery discovery plus country-specific TMDB/JustWatch provider checks; only explicit free and ad-supported offers are included, never subscription/rent/buy offers. D1 remembers previously seen title/region pairs and marks newly free titles between weekly runs.
- Separate Russian and foreign music recommendation modes, mood/activity phrasing, and no-repeat/feedback exclusions.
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

## Secrets for the isolated test Worker

The manual GitHub Actions workflow `Configure isolated Cloudflare Worker secrets` synchronizes only to `personal-assistant-migration-test`. It never writes to the production Worker.

Add these as GitHub Actions repository secrets (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` — already configured for the other Cloudflare workflows.
- `GEMINI_API_KEY` — existing Gemini key can be reused for the isolated test.
- `SERPER_API_KEY` — optional web search.
- `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
- `TEST_SPOTIFY_REDIRECT_URI` — exactly `https://personal-assistant-migration-test.b0r0vlev33.workers.dev/api/spotify/callback`; register it in Spotify Developer Dashboard before OAuth testing.
- `TEST_SPOTIFY_REFRESH_TOKEN` — preferably create a fresh token via the test Worker OAuth flow.
- `TMDB_API_KEY` — enables dynamic film/series catalogue and is required for the weekly free-cinema report.
- `TEST_CRON_SECRET` — a newly generated secret, not the production Vercel value.
- `TEST_TELEGRAM_BOT_TOKEN` and `TEST_TELEGRAM_CHAT_ID` — only after creating a separate test bot. Never use the production bot token here.

The workflow uploads only non-empty values and prints secret names only; it does not register or change a Telegram webhook. Keep its separate test-bot secrets isolated from the currently deployed Worker credentials.

The test Worker mirrors the production Cron expressions (`0 4 * * *` and `0 16 * * 5`) only to validate Wrangler configuration; `MIGRATION_TEST_MODE` makes its scheduled handler return before any delivery or state change. The production config retains the daily 04:00 UTC trigger (07:00 Moscow time) and Friday 16:00 UTC trigger (19:00 Moscow time), which dispatches both the metal and free-cinema digests. Production schedules are activated only by the separately gated `.cloudflare/schedules.enable` trigger after explicit approval. Date formatting in the current handlers is fixed to `Europe/Moscow`.

Never commit secret values, put them in issue comments, or send them in chat. The viewing-history and recommendation catalogue are already included in repository source; they are not Vercel Blob objects.

## Integration readiness diagnostics

On the currently deployed isolated Worker, open `/health/integrations` to see boolean readiness flags for Telegram webhook delivery, scheduled Telegram digests, Gemini, Ozon/Serper, TMDB cinema, Spotify OAuth, Spotify API access, and the CRON secret. The endpoint never returns credential values. A configured flag confirms only that a value exists; it does not prove that the external provider accepts it. The protected `POST /api/integration-smoke-test` endpoint checks Telegram bot validity, Serper/Ozon search access, TMDB API access, and a title/year-matched Kinopoisk search. The latest live run found one Ozon product with matching review evidence and a Kinopoisk card plus rating for the sample film. The bot saves the latest private chat ID in D1 when a user messages it; daily and weekly handlers now fall back to that stored ID when `TELEGRAM_CHAT_ID` is absent. Spotify is not configured on the isolated Worker yet. Once configured, diagnostics will report readiness without refreshing the token, because a refresh may rotate the refresh token.

Dynamic film and series recommendations attempt a best-effort Kinopoisk card/rating lookup through the same `SERPER_API_KEY` used for Ozon. Results are cached in D1 for 30 days. When a reliable Kinopoisk match or rating is unavailable, the bot keeps the TMDB card/rating rather than inventing a Kinopoisk value.

## Spotify OAuth setup

1. Keep the existing Vercel callback URI in the Spotify Developer Dashboard
   while Vercel remains live.
2. Add the final Cloudflare Worker callback URI as a second Redirect URI.
3. Set the exact same URI as `SPOTIFY_REDIRECT_URI` in Cloudflare.
4. For initial setup, open `/api/spotify/login` on the isolated Worker host and complete authorization. The isolated callback URI is already declared in `wrangler.test.toml`.
5. Save the displayed refresh token as the Cloudflare Worker secret `SPOTIFY_REFRESH_TOKEN`. The production callback URI is already declared in `wrangler.toml` and `wrangler.bootstrap.toml`; add that exact URI to the Spotify app before production cutover.

The live Telegram bot currently points to the isolated Worker host shown by `getWebhookInfo`. Do not change that webhook during validation. Do not point the Yandex Dialogs/Station skill at the isolated Worker until its separate voice-skill test has passed.

## Remaining migration gates

1. Blob import completed successfully: two objects were imported (one `music-trends/` and one `recommendations/` object); no `music-recommendations/` objects were present. The Vercel Blob source objects were not modified.
2. The isolated Worker has a valid Telegram bot token, Gemini, Serper and TMDB credentials. Live read-only checks confirmed Telegram authentication, Serper access with three Ozon product results, and TMDB access.
3. `TELEGRAM_CHAT_ID` is not configured as a Worker secret. The bot now saves the latest private chat ID in D1 and scheduled handlers can use that value as a fallback. The isolated Worker remains in migration-test mode and has no Cron Triggers, so scheduled digests are intentionally not active there.
4. Spotify Client ID, Client Secret, Redirect URI and Refresh Token are not configured on the isolated Worker. Complete the Spotify OAuth setup before the final production cutover.
5. Test Alice against a separate Yandex Dialogs test skill and measure its response time.
6. Confirm data parity, retries, rate limits, logs, and rollback steps.
7. Only after all gates pass, ask for approval before changing production webhook URLs or deploying the production Worker.

## Existing production and current routing

- The Vercel project still has a READY production deployment on `main`; its existing daily and Friday Cron Jobs remain configured. Do not remove its environment variables, Blob objects, schedules, or deployment during validation.
- The Telegram bot `@MyMetalAssistantBot` currently reports its webhook host as `personal-assistant-migration-test.b0r0vlev33.workers.dev`. Its bot token is valid. This isolated Worker is deliberately in `MIGRATION_TEST_MODE` and has no Cron Triggers, so it does not run scheduled digests.
- The latest private chat ID is saved in D1 and scheduled handlers can resolve it automatically. This avoids requiring a separate `TELEGRAM_CHAT_ID` secret, but it does not activate schedules on the isolated Worker.
- Do not switch the webhook to the production Worker or disable Vercel schedules until the production Worker has all required secrets, Spotify is connected, and Yandex Dialogs has been validated.


## Ozon integrations (new, isolated)

- Telegram product search: `/ozon`, the persistent `Найти на Ozon` keyboard button, and common product/budget descriptions route to `src/ozon-search.js`.
- Product discovery uses the existing optional `SERPER_API_KEY` secret. Results are restricted to Ozon product URLs and ranked by query relevance. Price, rating, and review count are shown only when found in result snippets. Positive/negative review notes are limited to accessible search snippets; the bot explicitly says when review evidence is insufficient.
- Ozon pickup notices are handled by the Worker's `email()` entry point in `src/ozon-email.js`. It accepts only Ozon sender domains and explicit pickup-ready language, deduplicates by Message-ID in D1, and queues a Telegram notification until a chat ID and bot token are available.
- The inbound email code is ready, but no email route is configured yet. Cloudflare Email Routing requires a domain using Cloudflare DNS. Create a dedicated alias (not your main inbox) and forward only Ozon order-status emails to it; this avoids moving or losing your normal mailbox.
- The existing Yandex Dialogs skill cannot initiate an arbitrary spoken announcement on an idle Station. A voice announcement on BORK needs a separate supported TTS bridge (for example, a locally running home-automation host); Telegram notification is the supported first delivery channel in this implementation.
- No Ozon account password, session cookie, or buyer API credential is requested or stored.


### Current Ozon activation status

- The isolated Worker passed a live Serper API check and returned three valid Ozon product URLs for a sample robot-vacuum query.
- TMDB configuration check passed, so dynamic cinema discovery and weekly free-cinema provider checks have a valid API credential.
- The Ozon email notification handler is covered by tests, but inbound Cloudflare Email Routing is not configured. This is optional and separate from product search.
- Spotify remains the only requested integration without credentials on the isolated Worker.
