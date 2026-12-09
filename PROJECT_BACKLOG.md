# Project backlog — recovered from the Vercel-block incident

This is the consolidated record of the feature list agreed on 8 December 2026 when the Vercel project was blocked. It is kept alongside the migration so the hosting work does not erase the original product goals.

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
- [ ] Configure isolated Worker secrets and verify live source responses/delivery.
- [ ] Validate that daily snapshots, previous-day date selection, trend deltas, and duplicate suppression behave correctly with real responses.

## B. Friday heavy-music release digest

- [x] Weekly Friday digest handler ported.
- [x] Added a release-announcement filter so generic band news is excluded; the digest distinguishes publications/announcements from confirmed released albums.
- [ ] Verify real RSS feed quality and that release coverage is not too narrow.
- [ ] Validate Friday schedule and Telegram delivery with isolated test credentials.
- [ ] Preserve the existing Friday mailing/digest behaviour when production is migrated.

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
- [ ] Run the setup endpoint using a separate test bot to register its webhook and command menu.
- [ ] Verify the complete dialogue, inline feedback, and delivery with the test bot, including no-repeat behaviour across personalized, similar-artist, and genre modes.
- [ ] Restore the production Telegram dialogue/webhook only after the migration is approved; do not overwrite the live bot during testing.

## E. Film and series recommendations
- [x] Added a weekly Friday free-cinema report in the Cloudflare Worker: ranks crime/thriller/mystery titles and checks explicit free/ad-supported streaming availability for Germany and Russia; excludes subscription, rental and purchase offers. Requires `TMDB_API_KEY` for live checks.

- [x] Existing viewing history and static recommendation catalogue are in the repository.
- [x] Previously watched items are excluded using the imported viewing history.
- [x] Per-chat recommendation state is stored in D1 to reduce repeats.
- [x] Recommendation history is committed only after Telegram confirms successful delivery.
- [x] Viewing-history title matching includes release year, so a different remake is not hidden by a watched title with the same name.
- [x] Optional dynamic TMDB discovery and D1 caching are implemented.
- [x] Dynamic TMDB discovery supplements the static catalogue; candidate ranking now uses crime/thriller/mystery fit, Bayesian rating confidence, popularity, and penalties for supernatural/fantasy/sci-fi premises.
- [ ] Expand source coverage beyond TMDB and verify whether a supported KinoPoisk data source is available.
- [ ] Preserve exclusions for the full 3,081-entry viewing history (2,763 films and 318 series).
- [ ] Validate no-repeat behaviour, genre fit, ratings, and fallback behaviour with live credentials.
- [ ] Current static recommendation catalogue contains 41 entries (23 films, 18 series); dynamic TMDB discovery remains dependent on `TMDB_API_KEY` and needs live validation.
- [x] Added offline scoring tests for genre fit, rating confidence, supernatural avoidance, and music discovery relevance; one-tap cinema feedback and repeat suppression are covered by webhook tests.
- [ ] Confirm the latest test workflow run and validate dynamic results with live TMDB credentials.
- [ ] Validate that the six-row keyboard and natural-language next-batch shortcuts feel clear in a separate Telegram test bot.
- [ ] Do not claim a title is unseen unless it is checked against the viewing history.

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
- [ ] Configure/verify `SERPER_API_KEY` on the isolated Worker and validate live Ozon results. Public search snippets are not a substitute for reading every full review; unavailable review evidence is explicitly marked.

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
- [ ] Configure `SERPER_API_KEY` in the isolated Worker and validate real card-price extraction against live product pages and checkout.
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
- [ ] Configure a separate test Telegram bot/chat and verify a real Ozon pickup-ready email end to end.
- [ ] Voice announcement on BORK is not implemented: the standard Yandex Dialogs webhook responds during an active user session and is not a general unsolicited TTS channel. Do not claim that the Station can speak proactively until a supported local/third-party TTS bridge is configured.

## H. Hosting and migration gates

- [x] Isolated Cloudflare Worker and D1 database created; /health and D1 storage probe verified.
- [x] Core Alice, Telegram, Spotify, recommendation, and digest handlers ported to the migration branch.
- [x] Automated tests (78/78) and Cloudflare access checks passed on the latest migration commit, including Worker routing, health checks, and D1 storage-probe coverage.
- [x] Blob import workflow is available; one object was imported from the approved prefixes, and the Vercel source was not modified.
- [x] Public-repository security notice added; secrets are excluded from source code and commits.
- [ ] Transfer test-only credentials into GitHub Actions Secrets and then the isolated Worker Secrets using the secure setup flow.
- [ ] Create separate Telegram test bot and separate Yandex Dialogs test skill; never reuse production Telegram credentials for tests.
- [x] Added the isolated-test and future-production Cloudflare Spotify callback URIs alongside the retained Vercel URI; test Worker OAuth refresh and live Spotify `/me` API smoke test verified. Production cutover remains gated by the migration approval.
- [ ] Validate all endpoints, scheduled jobs, retries, rate limits, logs, D1 data parity, and rollback.
- [ ] Only after all checks pass, obtain explicit approval before switching production webhook/skill endpoints or disabling Vercel.

## Current safety boundary

Vercel remains the live production host until a deliberate production cutover. The Cloudflare Worker is an isolated test deployment. Do not remove or alter Vercel production variables, Blob objects, schedules, webhook, or deployment during testing. Never place secrets in this public repository, chat, logs, issues, pull requests, or build artifacts.
