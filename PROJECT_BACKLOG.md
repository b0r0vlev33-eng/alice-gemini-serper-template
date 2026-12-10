# Project backlog — recovered from the Vercel-block incident

This is the consolidated record of the feature list agreed on 8 December 2026. Updated 9 December 2026 after the Cloudflare production cutover; remaining items below distinguish implemented code from live end-to-end validation.

## A. Daily music radar

**Agreed behaviour**
- Run every day at **07:00 Moscow time** and report the previous day's snapshot.
- Monitor Yandex Music charts (Russia and world), YouTube charts/trending, Deezer global chart, and music publications.
- Surface popular and fast-rising tracks in the user's heavy-music range, not generic chart filler.
- Show artist + track prominently, with compact supporting context.
- Track chart positions and changes between runs; identify new entries and rising tracks.
- If a recommended track matches an audio file the user previously sent to the Telegram bot, attach that audio to the recommendation.
- Do not repeat already proposed tracks; when the current genre pool is exhausted, expand to adjacent styles or the familiar-artist mode.

**Implementation status**
- [x] Daily radar handler and chart/RSS source adapters ported to the isolated Worker.
- [x] Yandex Music Russia/world, YouTube chart, Deezer, and music-publication collection are represented in code.
- [x] Chart snapshots and Telegram audio file_id matching are represented in code.
- [x] Daily schedule is configured in Worker code for 07:00 Moscow time (04:00 UTC).
- [x] Production Worker secrets are configured; production integration smoke checks passed.
- [ ] Validate daily snapshots, previous-day date selection, trend deltas, and duplicate suppression against the first real scheduled delivery (next run: 10 December, 07:00 MSK).


**Hierarchical Telegram command menu (10 December 2026)**
- [x] Replace the long flat Bot API command list with seven concise root commands: /start, /menu, /help, /news, /music, /cinema, /shop.
- [x] Add an inline main menu with four primary blocks: News, Music, Cinema, Shopping, plus a one-tap full daily digest.
- [x] Add in-message submenus with detailed actions: news sources and Rostov rock agenda; Spotify/Yandex music profile, recommendations and discovery; film/series recommendations; Ozon search, marketplace comparison and saved coupons.
- [x] Add back-to-main navigation and direct callback execution so users can choose actions without typing slash commands.
- [x] Keep the bottom reply keyboard removed; navigation is via compact inline buttons inside the message.
- [x] Add a dedicated authenticated menu-only endpoint and production deployment step that updates Telegram commands without calling setWebhook.
- [x] Automated suite: 181/181 passed.
- [x] Production Worker deployed successfully; Telegram confirmed 7 root commands and the Commands menu button. Existing webhook verification and Alice webhook smoke test both passed. The deployment preserved production D1 separation, secrets, and scheduled digests.

**Song of the day (added 10 December 2026)**
- [x] Add a dedicated morning-digest section with exactly one recommended song and a concise explanation.
- [x] Search YouTube through the existing Serper integration for official metalcore, progressive-metal, deathcore, and Russian heavy-music videos/audio; reject reviews, reactions, covers, playlists, and full-album uploads.
- [x] Parse artist/title and direct YouTube video links; rank official video/audio candidates and deduplicate search results.
- [x] Exclude tracks present in the saved Yandex Music history/favourites and cached Spotify recent/saved/top-track profile when available, plus tracks offered in the last 30 days and tracks already listed in the same digest.
- [x] Save the song-of-day choice in the existing 30-day offer history so it does not repeat immediately.
- [x] Add a protected isolated Worker smoke endpoint; it performs YouTube discovery without Telegram delivery or production D1 access.
- [x] Live isolated YouTube smoke test passed after the final quality filters: 6 candidates, with «Bring Me The Horizon — Dehumanized» selected from the band's official artist channel. The check sent no Telegram messages and used no production D1. Full automated suite: 175/175 passed; latest Cloudflare access check passed.


## B. Friday heavy-music release digest

- [x] Weekly Friday digest handler ported.
- [x] Added a release-announcement filter so generic band news is excluded; the digest distinguishes publications/announcements from confirmed released albums.
- [ ] Verify real RSS feed quality and that release coverage is not too narrow.
- [x] Friday 19:00 MSK Cloudflare Cron Trigger is active in production; Friday handler sends both metal and free-cinema digests.
- [ ] Verify real RSS feed quality and first scheduled delivery (next run: 11 December, 19:00 MSK).

## C. News on demand

**Agreed behaviour**
- /news and the natural-language phrase «Новости сегодня» return news published on the current Moscow calendar day.
- Keep descriptions short and include direct source links.
- Cover world, Russia, and Rostov-on-Don.

**Implementation status**
- [x] RSS feeds and Moscow-day filtering exist.
- [x] /news now routes to a combined current-day news digest (world/Russia/Rostov), rather than incorrectly routing to music news.
- [ ] Validate feed freshness and source quality against live data.

## D. Telegram bot and command menu

**Agreed command set**
- /start, /help
- /music_today
- /cinema_today
- /rock_rostov
- /top10
- /rostov
- /digest
- /recommend
- /film
- /series
- /spotify_connect
- /music_profile
- /music_recommend
- /similar
- /genre

Additional music discovery modes:
- /expand — expand search into adjacent styles (including alternative metal, post-metal, melodic death metal and related genres).
- /familiar — include new tracks by familiar artists.
- «Расширь поиск» / «Расширь жанры» should activate the expanded mode.
- Avoid repeating tracks already offered.

**Implementation status**
- [x] Telegram incoming-message handler and the listed command routing are ported.
- [x] /expand and /familiar phrase/command handling is present in the Spotify command flow.
- [x] Music recommendation history and feedback metadata are committed only after Telegram confirms delivery; feedback buttons are preserved in the outgoing payload.
- [x] Similar-artist graph now includes discovery paths around Gojira, Meshuggah, Lamb of God, and Jinjer.
- [x] Track discovery is ranked by adjacent-artist relevance, popularity balance, and release freshness.
- [x] Similar-artist and genre searches now exclude previously suggested/disliked tracks and persist new suggestions after successful delivery.
- [x] Similar-artist and genre searches also exclude Spotify top tracks, recent plays, and saved tracks; this uses a lightweight 3-request lookup instead of loading the full profile/library.
- [x] Added separate «Русская музыка» and «Зарубежная музыка» discovery sections; classification uses Cyrillic metadata and a curated Russian rock/metal artist list, while preserving listen-history and no-repeat filters.
- [x] Added mood/activity requests such as «музыка для тренировки», «для работы», «для дороги», «мрачная» and «энергичная»; mapped to relevant metal/progressive styles.
- [x] Added conversational shortcuts for evening thrillers, detectives, crime films, investigation series, and common daily/world/Russia news phrasings.
- [x] Suggested-track history is no longer truncated at 2,000 entries.
- [x] Persistent Telegram command menu registration is now part of the explicit, authenticated setup endpoint.
- [x] Main reply keyboard simplified from 10 crowded rows to 6 grouped rows: cinema, music, news, Spotify, and shopping.
- [x] `/help` rewritten as a short guide grouped by task; unknown messages now point users to `/help` and give examples.
- [x] Telegram delivery timeout increased from 3.5–5 seconds to 8 seconds to reduce transient aborted sends; recommendation state still saves only after confirmed delivery.
- [x] Spotify profile library scan capped at 150 saved tracks/albums and 10 artist genre lookups to keep profile requests more responsive.
- [x] Spotify profile genre lookup combines Spotify, MusicBrainz, Deezer, and optional Last.fm tags; genre lookups now include saved-library artists rather than being crowded out by top artists.
- [x] Personalized recommendations pass configured catalog credentials through correctly; similar-artist/track discovery uses verified catalog genres and a heavy-music fallback when Spotify genre metadata is empty.
- [x] `/similar` and `/genre` without arguments now return clear usage examples instead of falling through to a playback search.
- [x] Added natural-language shortcuts «Ещё фильмы» and «Ещё сериалы» for the next unseen batch; «Ещё» remains the next music batch.
- [x] Film and series recommendations now have one-tap «Уже смотрел» and «Не интересно» feedback; both choices are persisted per chat and suppress the localized and original title from future batches.
- [x] Film repeat history now tracks title + year as well as catalogue IDs, preventing duplicate recommendations when the same title appears in both the static and TMDB catalogues.
- [x] /help now lists the slash commands and their purpose.
- [x] User decision: do not create a second Telegram bot. Automated checks and live provider tests run on the isolated Cloudflare test Worker without Telegram bot credentials; final manual Telegram validation uses only the existing `@MyMetalAssistantBot` after the tested code is deployed.
- [x] Production Telegram webhook was switched to the Cloudflare Worker after explicit approval; Telegram webhook verification passed. Do not overwrite the live bot during test work.

## E. Film and series recommendations

- [x] Added a weekly Friday free-cinema report in the Cloudflare Worker: ranks crime/thriller/mystery titles and checks explicit free/ad-supported streaming availability for Germany and Russia; excludes subscription, rental and purchase offers. Requires `TMDB_API_KEY` for live checks.
- [x] Existing viewing history and static recommendation catalogue are in the repository.
- [x] Previously watched items are excluded using the imported viewing history (3,081 entries: 2,763 films and 318 series).
- [x] Per-chat recommendation state is stored in D1 to reduce repeats.
- [x] Recommendation history is committed only after Telegram confirms successful delivery.
- [x] Viewing-history title matching includes release year, so a different remake is not hidden by a watched title with the same name.
- [x] Cross-source duplicates are merged by localized/original title + year; curated Kinopoisk metadata is retained while TMDB details fill gaps.
- [x] Dynamic TMDB discovery is now split into 11 progressive lanes: core quality, popularity, recent releases, crime, psychological thriller, underseen, serial-killer, missing-person, cold-case, Nordic-noir, and grounded dystopian searches.
- [x] TMDB keyword IDs for serial-killer, missing-person, cold-case and Nordic-noir lanes are looked up dynamically and cached in isolated D1; a keyword lookup failure safely falls back to genre discovery.
- [x] Discovery lanes rotate round-robin instead of exhausting hundreds of pages from the first lane; the underseen lane accepts 40+ votes while standard lanes require 100+.
- [x] Ranking now favors the user's stated dark crime/investigation/psychological-thriller/Nordic preferences, keeps films ahead of series, centers ratings near 7.0, and strongly demotes supernatural/fantasy/animation. Curated titles retain their actual Kinopoisk rating when there is no TMDB vote count.
- [x] Kinopoisk ratings and card links are enriched through the existing Serper search integration when a reliable matching result is available; TMDB rating/link remains an explicit fallback when Kinopoisk data cannot be verified.
- [x] Added a protected live recommendation smoke endpoint available only in `MIGRATION_TEST_MODE`; it reads the isolated test D1, sends no Telegram messages, and does not commit recommendation history.
- [x] Added inline pagination controls below each recommendation batch: «Ещё фильмы» / «Ещё сериалы». Callback sends the next unseen batch, preserves per-title feedback controls, and commits recommendation history only after all messages are delivered.
- [x] Added YouTube review-video discovery through the already configured Serper search integration. For the first three titles in a batch, it finds matching Russian/English review or analysis videos, caches results for 14 days, and links directly to the video. A separate 7-day cached search finds themed crime/detective film-list videos.
- [x] YouTube results are treated as supplemental evidence, not as film ratings. The parser rejects unrelated videos and full-film uploads mislabeled as list videos; sentiment tags are shown only when the search snippet contains explicit positive/critical language.
- [x] Live isolated smoke check confirmed YouTube search is active: 3 review videos were found for a five-title batch. Example matched reviews included «Преследователь» (2008) and «Мужские разборки» (1955). The parser rejects single-film uploads and keeps actual list-style videos; the latest live check returned one Russian-language psychological-thriller list («Лучшие психологические триллеры | Часть-2») after rejecting misleading single-film uploads. The test used Serper via the isolated Worker and did not send Telegram messages.
- [ ] Actual YouTube comment-thread analysis is not enabled yet. It requires a Google Cloud project with YouTube Data API v3 enabled and a YOUTUBE_API_KEY; current Serper-based integration searches public video titles/descriptions/snippets, not the full comment corpus.

- [x] Live isolated smoke check returned 5 ranked film candidates from a catalogue containing 14 unique TMDB-backed candidates and 18 static candidates; verified real TMDB results and Kinopoisk enrichment without touching production D1 or the live Telegram bot.
- [x] Static catalogue currently contains 41 entries (23 films, 18 series); 19 remain after the imported history is applied (8 films, 11 series). Dynamic discovery substantially expands beyond this static fallback.
- [x] Automated regression coverage includes rating-band ranking, preference scoring, supernatural/fantasy demotion, underseen vote thresholds, keyword-lane lookup, progressive lane rotation, cross-source deduplication, and protected smoke endpoint behavior.
- [x] Latest automated test run passed **165/165**; latest isolated Cloudflare access check passed, including live TMDB recommendation validation.
- [x] Source audit: Letterboxd's film metadata is supplied by TMDB, so it is not an independent catalogue source; Trakt's personalized recommendations require OAuth; the Kinopoisk Unofficial API requires a separate token (new accounts are limited to 500 requests/day); OMDb offers a free 1,000-request/day key but requires registration; IMDb's structured metadata product is licensed rather than a free public recommendation API.
- [ ] Optional next sources: add Trakt after user OAuth approval, OMDb after an API key is configured, or the Kinopoisk Unofficial API after a token is provided. No new credentials are required for the current TMDB + Serper/Kinopoisk fallback.
- [ ] Validate the deployed `/film`, `/series`, and «Ещё фильмы» commands in the existing `@MyMetalAssistantBot`; confirm that the displayed list, KinoPoisk links, inline feedback, and no-repeat history behave correctly.
- [ ] Do not claim a title is unseen unless it is checked against the imported viewing history.

## F. Ozon product search

**Agreed behaviour**
- /ozon and ordinary text descriptions should trigger product search.
- Search a broad set of Ozon product cards; compare product specifications and available positive/negative reviews, including repeated buyer complaints.
- Rank results by how closely they match the user's description.
- Return the best 3–5 options with: product name, current price, rating, review count, why it matches, important drawbacks/recurring complaints, and a direct Ozon product link.
- Use a fallback search path if Ozon API access is unavailable or unstable. Never claim to have read reviews that were not actually accessible.

**Status**
- [x] Added Telegram `/ozon`, persistent keyboard entry, natural product-description intent detection, Ozon-only product-card filtering, relevance ranking, price/rating/review-count extraction when present, and review-snippet evidence when available.
- [x] Added direct Ozon search fallback when the search provider is unavailable.
- [x] `SERPER_API_KEY` is configured on the production Worker; Ozon provider smoke check passed during production cutover.
- [ ] Validate several real searches and review evidence. Public search snippets are not a substitute for full reviews; unavailable review evidence must remain explicitly marked.

### F.1. Cross-marketplace price comparison and coupon wallet

**Agreed behaviour**
- Compare the same requested product on Ozon and Yandex Market.
- Show regular listed price separately from an explicitly identified Ozon Card / Yandex Pay price.
- Calculate the provisional winner only from observed prices; never assume a card discount from generic marketing rates.
- Preserve direct product links and explain that final prices can depend on account, region, seller, delivery, and checkout.
- Accept forwarded/pasted coupon and promo-code messages from other Telegram channels/bots, store them per private chat, deduplicate codes, parse explicit expiry dates, and list still-valid saved codes.

**Status**
- [x] Added parallel Serper searches for Ozon and Yandex Market product cards, URL host/path validation, relevance ranking, regular/card price extraction, and a provisional comparison summary.
- [x] Added Telegram keyboard entries and slash commands `/compare` and `/coupon`.
- [x] Added per-chat D1 coupon storage, duplicate-code replacement, explicit-expiry filtering, and automatic saving when a promo-code message is sent/forwarded to this bot.
- [x] `SERPER_API_KEY` is configured on production.
- [ ] Validate real card-price extraction against live product pages and checkout; confirm same exact model/variant, seller, delivery, and warranty before naming a price winner.
- [ ] Validate that cross-market results represent the same exact model/variant, including colour, memory, bundle, seller, delivery, and warranty.
- [ ] Add a curated external coupon-feed source only after its reliability, expiry handling, and terms are verified. Telegram bots cannot generally read another bot's private messages directly; forwarding a coupon message to this bot is the supported first integration path.

## G. Ozon pickup notifications through Alice / Yandex smart home

**Agreed concept**
- Ozon order/pickup event → backend → Yandex smart-home integration → Yandex Station BORK.
- Desired spoken notification: «У тебя появился заказ в пункте выдачи Ozon».

**Status**
- [x] Added an inbound-email event handler for Ozon pickup-ready messages, strict sender/status checks, D1 deduplication, and a pending Telegram notification queue.
- [x] Added a Telegram chat-id registration step so the next bot interaction can deliver queued notifications.
- [ ] Configure a Cloudflare Email Routing address on a domain already managed by Cloudflare DNS, then forward only Ozon order emails to that address. Cloudflare Email Routing is available on Workers Free, but it requires a domain.
- [ ] Validate an Ozon pickup-ready email without creating a second Telegram bot; keep the existing production bot isolated and use a safe, explicitly approved test path.
- [ ] Voice announcement on BORK is not implemented: the standard Yandex Dialogs webhook responds during an active user session and is not a general unsolicited TTS channel. Do not claim that the Station can speak proactively until a supported local/third-party TTS bridge is configured.

## H. Hosting and migration gates

- [x] Isolated Cloudflare Worker and D1 database created; /health and D1 storage probe verified.
- [x] Core Alice, Telegram, Spotify, recommendation, and digest handlers ported to the migration branch.
- [x] Automated tests (78/78) and Cloudflare access checks passed on the latest migration commit, including Worker routing, health checks, and D1 storage-probe coverage.
- [x] Blob import workflow is available; one object was imported from the approved prefixes, and the Vercel source was not modified.
- [x] Public-repository security notice added; secrets are excluded from source code and commits.
- [ ] Transfer test-only credentials into GitHub Actions Secrets and then the isolated Worker Secrets using the secure setup flow.
- [x] User decision: do not create a second Telegram bot. Isolated Cloudflare tests use a separate Worker/D1 without production bot credentials; validate production Telegram only after tested deployment. Keep the existing Yandex skill as the target rather than creating a duplicate test skill.
- [x] Production Spotify OAuth refresh and read-only `/me` API smoke check passed; the production Worker has valid Spotify credentials.
- [x] Production cutover completed after explicit approval: Telegram webhook now targets Cloudflare; production Worker health, D1, Telegram, Alice, Spotify, Ozon, and cinema provider checks passed.
- [x] Cloudflare production Cron Triggers are active: daily `0 4 * * *` (07:00 MSK) and Friday `0 16 * * 5` (19:00 MSK).
- [x] Vercel `vercel.json` no longer defines Cron Jobs, and the user confirmed disabling Vercel Cron Jobs in project settings.
- [x] Migration branch CI passes 127/127 tests, including a regression guard that prevents test/production D1 IDs from matching and tests for Spotify 429 classification and Deezer fallback metadata. Main-branch test workflow was fixed to install dependencies; its follow-up run passed.
- [x] Test Worker now uses a separate EU D1 database (`personal-assistant-test-db`); all test migrations, table checks, storage probes, and deployments use `wrangler.test.toml` only.
- [x] Fixed stale test Worker Spotify client credentials by re-synchronizing secrets; token refresh succeeds. Latest profile API check returned HTTP 429 with `Retry-After: 73050` seconds (about 20 hours), now classified as a rate limit rather than invalid credentials.
- [x] Removed the live production Telegram bot token and production chat destination from the isolated test Worker via one atomic secret-bulk update. The test Worker intentionally has no Telegram bot credentials until a separate test bot is created.
- [x] Deployed the tested code to production without replacing secrets or changing the Telegram webhook. Production D1 remained connected, both approved Cron Triggers were re-applied, `scheduledDigests` stayed true, and the Alice webhook smoke test passed.
- [ ] Validate first real scheduled deliveries, retries, rate limits, logs, D1 data parity, and rollback procedure.
- [ ] Verify the existing Yandex Dialogs skill webhook URL is set to https://personal-assistant.b0r0vlev33.workers.dev/api. Do not create a duplicate skill or a second Telegram bot. Use the Yandex Dialogs text Testing panel first; a physical Station check is optional and can happen later.
- [ ] Monitor Spotify 429 responses; when the quota window clears, validate profile endpoints and a fresh personalized recommendation. The Deezer fallback now fills album year and artist genre metadata and always links to Spotify search.

## Current safety boundary

Cloudflare Worker is now the live production backend and Telegram webhook target. Cloudflare D1 and production schedules are active. Vercel is no longer the scheduled sender; its project and stored Blob data are retained as rollback/reference until stability is confirmed. Do not alter production secrets, the live Telegram webhook, or production D1 data during tests. Never place secrets in this public repository, chat, logs, issues, pull requests, or build artifacts.

## Telegram stability checkpoint (10 December 2026)
- [x] Fixed Gemini diagnostics so they probe the configured primary model directly and classify upstream 5xx failures correctly (source commit d0844e51e51fcdd149da8ef9ac2ff3230e8ba2e8).
- [x] Full automated suite passed: 183/183.
- [x] Isolated Cloudflare access check passed: separate D1, health/integration readiness, provider smoke checks, D1 read/write/delete, Telegram/Alice route protection, live cinema recommendations, YouTube song of the day, marketplace comparison, Gemini webhook, and scheduled-route protection.
- [x] Production Worker deployment succeeded (run 48483436454); health and D1 connected, all required integrations and scheduled digests ready, grouped Telegram menu registered with 7 commands, existing webhook unchanged with 0 pending updates, and production Alice webhook smoke test passed.
- [ ] User-side confirmation that /menu and at least one action work in the existing @MyMetalAssistantBot. Do not create a second bot.

Telegram stability audit and production hardening (10 Dec 2026):
- Tighten marketplace product matching so model-family prefixes and short model suffixes must match the requested model; regression coverage explicitly rejects Sony WF-1000XM5 for a Sony WH-1000XM5 query.
- Correct YouTube song-of-day freshness scoring: unrelated text in a search snippet no longer grants a new-release bonus; recommendation wording no longer implies every selection is a new release.
- Save the daily chart comparison snapshot only after Telegram confirms successful delivery, preventing a failed send from becoming the next day's comparison baseline.
- Add a free Gemini fallback model, gemini-3.1-flash-lite, when the configured primary model responds with HTTP 400, 429, or 503. Diagnostics probe the configured primary separately so health checks do not hide primary-model quota issues.
- Automated suite: 184/184 passed.
- Latest isolated Cloudflare access check passed: database separation, Worker health, configured providers, D1 read/write/delete, Telegram/Alice route protection, live cinema, YouTube song of the day, marketplace lookup, and Alice generation through the fallback when the primary Gemini model was rate-limited.
- Production deployment run 48483436454 succeeded. Health/integration readiness passed, hierarchical Telegram menu was registered (7 commands), the existing Telegram webhook URL was unchanged, pending Telegram updates were 0, and the production Alice webhook returned a valid short response. Production D1 contents, secrets, and scheduled digests were preserved.
- Remaining provider limitation: Spotify returned HTTP 429 with a retry-after window of about 20,000 seconds during the isolated check, so a live Spotify recommendation smoke test was skipped. OAuth remains configured; retry the live Spotify check after the provider's limit window clears.
- Marketplace smoke found cards on both platforms but did not obtain a sufficiently reliable comparable price on both, so no winner was announced. This is intentional fail-safe behavior; pricing extraction remains a quality follow-up.
- Actual user-side Telegram delivery of the next scheduled digest still needs confirmation; automated route/provider tests do not prove a message was received in the user's chat.


## Alice voice webhook checkpoint (10 December 2026)
- [x] Alice voice feedback hardening merged and deployed to production (PR #92).
- [x] Automated Alice/worker suite passed 279/279, including ambiguous music feedback clarification, unlinked-account behavior, and no-provider fallback.
- [x] Production POST /api smoke test returned a valid Russian greeting; health, D1, scheduled digests, 7 Telegram root commands, and existing Telegram webhook host verified after deploy.
- [ ] Verify the existing Yandex Dialogs skill's saved Webhook URL is exactly https://personal-assistant.b0r0vlev33.workers.dev/api. The repository and Cloudflare cannot inspect the user's Yandex Dialogs console setting.
- [ ] Later, when the Station is available, check microphone recognition and spoken playback. This is not required for text webhook validation.
