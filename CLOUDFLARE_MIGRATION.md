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
- GitHub Actions tests pass (97/97) on the current branch, including music classification, weekly free-cinema provider filtering, protected Worker routing, Ozon product-search parsing, and Ozon pickup-email event handling.
- The isolated Worker deployment and live Gemini webhook smoke test pass.
- D1 migration `0002_ozon_email_events.sql` is applied in the isolated test database.
- The test Worker has no Cron Triggers and is not registered as a Telegram webhook.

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

The workflow uploads only non-empty values, prints secret names only, and does not register a Telegram webhook. Do not copy production Telegram credentials into the test Worker.

The test Worker has no Cron Triggers. The main Worker config retains the Friday 16:00 UTC trigger (19:00 Moscow time), which dispatches both the metal and free-cinema digests. Date formatting in the current handlers is fixed to `Europe/Moscow`. Production Vercel variables and the production Worker remain untouched.

Never commit secret values, put them in issue comments, or send them in chat. The viewing-history and recommendation catalogue are already included in repository source; they are not Vercel Blob objects.

## Integration readiness diagnostics

After deploying the isolated Worker, open `/health/integrations` to see boolean readiness flags for Telegram webhook delivery, scheduled Telegram digests, Gemini, Ozon/Serper, TMDB cinema, Spotify OAuth, Spotify API access, and the CRON secret. The endpoint never returns credential values. A configured flag confirms only that a value exists; it does not prove that the external provider accepts it. The protected `POST /api/integration-smoke-test` endpoint checks Telegram bot validity, Serper/Ozon search access, and TMDB API access. Spotify is reported as configured but deliberately not refreshed during diagnostics, because a token refresh may rotate the refresh token.

Dynamic film and series recommendations attempt a best-effort Kinopoisk card/rating lookup through the same `SERPER_API_KEY` used for Ozon. Results are cached in D1 for 30 days. When a reliable Kinopoisk match or rating is unavailable, the bot keeps the TMDB card/rating rather than inventing a Kinopoisk value.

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

1. Blob import is complete: one object was imported from the approved prefixes; the source Blob was not modified.
2. Add the test-only GitHub Actions secrets listed above and run `Configure isolated Cloudflare Worker secrets`.
3. After creating a separate Telegram test bot, add its token and chat ID as `TEST_TELEGRAM_BOT_TOKEN` and `TEST_TELEGRAM_CHAT_ID`, run the secret sync workflow, then run `Register isolated Telegram test bot webhook`. This never touches the production bot.
4. Test Alice against a separate Yandex Dialogs test skill and measure its response time.
5. Validate both scheduled jobs without sending duplicate production digests.
6. Confirm data parity, retries, rate limits, logs, and rollback steps.
7. Only after all gates pass, ask for approval before changing production webhook URLs or deploying the production Worker.

## Existing production

Vercel remains the active production host. Do not remove its environment
variables, Blob objects, schedules, webhook, or deployment while this branch
is being validated.


## Ozon integrations (new, isolated)

- Telegram product search: `/ozon`, the persistent `Найти на Ozon` keyboard button, and common product/budget descriptions route to `src/ozon-search.js`.
- Product discovery uses the existing optional `SERPER_API_KEY` secret. Results are restricted to Ozon product URLs and ranked by query relevance. Price, rating, and review count are shown only when found in result snippets. Positive/negative review notes are limited to accessible search snippets; the bot explicitly says when review evidence is insufficient.
- Ozon pickup notices are handled by the Worker's `email()` entry point in `src/ozon-email.js`. It accepts only Ozon sender domains and explicit pickup-ready language, deduplicates by Message-ID in D1, and queues a Telegram notification until a chat ID and bot token are available.
- The inbound email code is ready, but no email route is configured yet. Cloudflare Email Routing requires a domain using Cloudflare DNS. Create a dedicated alias (not your main inbox) and forward only Ozon order-status emails to it; this avoids moving or losing your normal mailbox.
- The existing Yandex Dialogs skill cannot initiate an arbitrary spoken announcement on an idle Station. A voice announcement on BORK needs a separate supported TTS bridge (for example, a locally running home-automation host); Telegram notification is the supported first delivery channel in this implementation.
- No Ozon account password, session cookie, or buyer API credential is requested or stored.


### Current Ozon activation gates

- The latest isolated Worker test deployment and D1 migration checks passed. The Ozon email parser, D1 queue, and Telegram notification path are covered by unit tests.
- The latest secret-sync run supplied only `CRON_SECRET` and `GEMINI_API_KEY`; `SERPER_API_KEY`, `TEST_TELEGRAM_BOT_TOKEN`, and `TEST_TELEGRAM_CHAT_ID` were not supplied. Therefore Ozon product search currently uses its direct Ozon-search fallback in the test Worker, and no live test Telegram notification was sent.
- Add `SERPER_API_KEY` as a GitHub Actions repository secret and rerun `Configure isolated Cloudflare Worker secrets` to enable ranked Ozon product results on the test Worker.
- Configure a separate test Telegram bot/chat before testing outbound pickup alerts. Do not copy the production bot token into the test Worker.
- Configure Cloudflare Email Routing only after selecting a domain already managed by Cloudflare DNS; route a dedicated address to the Worker and forward Ozon order emails to that address.
