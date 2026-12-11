import { deleteObject, getJson, putJson } from "./d1-store.js";
import { handleTelegramWebhook, getRecommendations, triggerTelegramSelfTest, getTodayNewsSnapshot, recordMusicFeedback } from "./telegram-handler.js";
import { ensureUserProfile } from "./user-profile.js";
import { handleTelegramSetup } from "./telegram-setup.js";
import { registerTelegramMenu, normalizeTelegramToken } from "./telegram-menu.js";
import { handleSpotifyLogin, handleSpotifyCallback } from "./spotify-oauth.js";
import { handleSpotifyCommand, diagnoseSpotifyCatalog, classifySpotifyRecommendationResult, createMusicExclusionIndex, addEligibleRecommendationTracks, searchDeezerTracks } from "./spotify-handler.js";
import { handleYandexConnect, handleYandexPoll, handleYandexStatus } from "./yandex-music.js";
import { handleAliceRequest } from "./alice-handler.js";
import { handleDailyMetalTrends, getSongOfDayCandidates, chooseSongOfDay } from "./daily-metal-trends.js";
import { handleWeeklyMetalDigest } from "./weekly-metal-digest.js";
import { handleWeeklyFreeCinema, getWeeklyFreeCinemaSnapshot } from "./weekly-free-cinema.js";
import { handleOzonEmail } from "./ozon-email.js";
import { runIntegrationSmokeTest } from "./integration-diagnostics.js";
import { resolveTelegramChatId } from "./telegram-destination.js";
import { syncPublicCouponSources } from "./public-coupon-sources.js";
import { compareMarketplacePrices, listSavedCoupons } from "./marketplace-compare.js";
import { searchOzonProducts } from "./ozon-search.js";
import { searchDirectMarketplace } from "./marketplace-direct.js";
import { attachKinopoiskMetadata } from "./kinopoisk-lookup.js";
import { inspectKinopoiskPublicProfile } from "./kinopoisk-profile.js";
import { scoreCinemaCandidate, scoreMusicDiscoveryTrack } from "./recommendation-scoring.js";
import { attachYoutubeCinemaContext } from "./youtube-cinema.js";
import { refreshMusicCatalog, parseDarksideBandEntries, parseMoreHateBands, mapInBatches } from "./music-catalog.js";

const isolatedMusicProfileSeed = () => {
  const artists = [
    "AMATORY", "Black Veil Brides", "Bring Me The Horizon", "The Plot In You",
    "Gradience", "Trivium", "Carnifex", "Architects", "Gojira", "Meshuggah",
    "Lamb of God", "Jinjer"
  ].map(name => ({ name }));
  return {
    artists,
    libraryArtists: artists.map(item => item.name),
    tracks: [],
    recent: [
      { name: "юность", artists: [{ name: "AMATORY" }] },
      { name: "Moving On", artists: [{ name: "Asking Alexandria" }] },
      { name: "АМНЕЗИЯ", artists: [{ name: "AMATORY" }, { name: "YAMZY" }] }
    ],
    saved: [],
    genres: ["progressive metal", "groove metal", "metalcore", "djent", "deathcore", "post-hardcore", "alternative metal"],
    primaryGenres: ["progressive metal", "groove metal", "metalcore", "djent", "deathcore", "post-hardcore", "alternative metal"],
    snapshotUpdatedAt: new Date().toISOString(),
    snapshotSources: ["isolated-test-known-music-preferences"]
  };
};

const isolatedMusicCandidateSeed = () => {
  const rows = [
    ["101", "4 Words (To Choke Upon)", "Bullet For My Valentine", 96],
    ["102", "Tears Don't Fall", "Bullet For My Valentine", 94],
    ["103", "Nothing Left", "As I Lay Dying", 92],
    ["104", "My Curse", "Killswitch Engage", 90],
    ["105", "Carrion", "Parkway Drive", 89],
    ["106", "Two Weeks", "All That Remains", 88],
    ["107", "Hey Mister", "Miss May I", 87],
    ["108", "White Washed", "August Burns Red", 86],
    ["109", "Danger: Wildman", "The Devil Wears Prada", 85],
    ["110", "My Will Be Done", "Unearth", 84],
    ["111", "In Waves", "Trivium", 83],
    ["112", "The American Nightmare", "Ice Nine Kills", 82],
    ["113", "Another Life", "Motionless In White", 81],
    ["114", "About That Life", "Attila", 80],
    ["115", "Monsters", "Currents", 79],
    ["116", "Circle With Me", "Spiritbox", 78],
    ["117", "Lucid", "Polaris", 77],
    ["118", "Silence Speaks", "While She Sleeps", 76],
    ["119", "Doomsday", "Architects", 75],
    ["120", "Stranded", "Gojira", 74],
    ["121", "Pisces", "Jinjer", 73],
    ["122", "Bleed", "Meshuggah", 72],
    ["123", "Memento Mori", "Lamb of God", 71],
    ["124", "In the End", "Black Veil Brides", 70],
    ["125", "Drown", "Bring Me The Horizon", 69],
    ["126", "FEEL NOTHING", "The Plot In You", 68],
    ["127", "Lie to My Face", "Carnifex", 67],
    ["128", "Сентябрь", "Stigmata", 66],
    ["129", "Юность", "AMATORY", 65],
    ["130", "The Sound of Truth", "As I Lay Dying", 64],
    ["131", "Pull Harder on the Strings of Your Martyr", "Trivium", 63],
    ["132", "The Void", "Parkway Drive", 62],
    ["133", "Hand of Blood", "Bullet For My Valentine", 61],
    ["134", "Confined", "As I Lay Dying", 60],
    ["135", "The End of Heartache", "Killswitch Engage", 59],
    ["136", "Wild Eyes", "Parkway Drive", 58],
    ["137", "This Calling", "All That Remains", 57],
    ["138", "Relentless Chaos", "Miss May I", 56],
    ["139", "Composure", "August Burns Red", 55],
    ["140", "Assistant to the Regional Manager", "The Devil Wears Prada", 54],
    ["141", "Zombie Autopilot", "Unearth", 53],
    ["142", "Funeral Derangements", "Ice Nine Kills", 52],
    ["143", "Reincarnate", "Motionless In White", 51],
    ["144", "The Place I Feel Safest", "Currents", 50],
    ["145", "Holy Roller", "Spiritbox", 49],
    ["146", "The Remedy", "Polaris", 48],
    ["147", "You Are We", "While She Sleeps", 47]
  ];
  return rows.map(([id, name, artist, popularity]) => {
    const query = encodeURIComponent(name + " " + artist);
    return {
      id: "deezer-test-" + id,
      name,
      artists: [{ id: "test-artist-" + artist, name: artist }],
      album: {
        id: "test-album-" + id,
        name: "Isolated test catalogue",
        release_date: "2022-01-01",
        external_urls: {
          spotify: "https://open.spotify.com/search/" + query,
          deezer: "https://www.deezer.com/album/" + id
        }
      },
      external_urls: {
        spotify: "https://open.spotify.com/search/" + query,
        deezer: "https://www.deezer.com/track/" + id
      },
      uri: "https://www.deezer.com/track/" + id,
      popularity,
      _catalogSource: "deezer"
    };
  });
};

/**
 * Cloudflare Worker entry point.
 *
 * Production integrations remain disabled until their handlers and secrets
 * have been migrated and verified. The isolated test Worker exposes a
 * temporary D1 read/write probe only when MIGRATION_TEST_MODE is enabled.
 */
export default {
  async email(message, env) {
    await handleOzonEmail(message, env);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname === "/api/alice") {
      return handleAliceRequest(request, env, ctx);
    }

    if (url.pathname === "/api/daily-metal-trends") {
      return handleDailyMetalTrends(request, env);
    }

    if (url.pathname === "/api/weekly-metal-digest") {
      return handleWeeklyMetalDigest(request, env);
    }

    if (url.pathname === "/api/weekly-free-cinema") {
      return handleWeeklyFreeCinema(request, env);
    }

    if (url.pathname === "/api/music/song-of-day-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      try {
        const discovery = await getSongOfDayCandidates(env.SERPER_API_KEY);
        const candidates = discovery.candidates;
        const song = chooseSongOfDay(candidates);
        return Response.json({
          ok: Boolean(song),
          testOnly: true,
          telegramDelivery: false,
          candidateCount: candidates.length,
          serperCandidateCount: discovery.serperCandidateCount,
          fallbackUsed: discovery.fallbackUsed,
          fallbackSource: discovery.fallbackSource,
          songOfDay: song ? {
            title: song.title,
            artist: song.artists.map(artist => artist.name).join(", "),
            url: song.url,
            source: song.source,
            officialLabel: song.officialLabel
          } : null,
          candidates: candidates.slice(0, 5).map(item => ({
            title: item.title,
            artist: item.artists.map(artist => artist.name).join(", "),
            url: item.url,
            officialLabel: item.officialLabel,
            snippet: String(item.youtubeSnippet || "").slice(0, 180),
            relevanceScore: item.relevanceScore
          }))
        }, { status: song ? 200 : 502 });
      } catch (error) {
        console.error("YouTube song-of-day smoke test failed:", error?.name || "Error");
        return Response.json({ ok: false, testOnly: true, error: "YouTube song discovery failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/cinema/recommendation-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.TMDB_API_KEY || !env.DB) {
        return Response.json({ ok: false, error: "TMDB_API_KEY and isolated D1 are required" }, { status: 503 });
      }
      let payload = {};
      try { payload = await request.json(); } catch {}
      const kind = payload.kind === "series" ? "series" : "film";
      try {
        const result = await getRecommendations(kind, "migration-cinema-smoke-" + kind, env.DB, env);
        let items = Array.isArray(result.items) ? result.items.slice(0, 5) : [];
        if (items.length && env.SERPER_API_KEY) {
          items = await attachKinopoiskMetadata(items, env, env.DB);
        }
        const youtube = await attachYoutubeCinemaContext(items, kind, env, env.DB);
        items = youtube.items;
        const candidates = items.map(item => {
          const kpRating = Number(item.kpRating || 0);
          const tmdbRating = Number(item.tmdbRating || 0);
          const hasKpRating = kpRating >= 5 && kpRating <= 10;
          const kpSection = item.type === "series" ? "series" : "film";
          return {
            title: item.title,
            originalTitle: item.originalTitle,
            year: item.year,
            type: item.type,
            rating: hasKpRating ? kpRating : tmdbRating,
            ratingSource: hasKpRating ? "Кинопоиск" : "TMDB",
            score: scoreCinemaCandidate(item),
            tmdbBacked: Boolean(item.tmdbId),
            kinopoiskUrl: item.kinopoiskUrl || (item.kinopoiskId ? "https://www.kinopoisk.ru/" + kpSection + "/" + item.kinopoiskId + "/" : ""),
            tmdbUrl: item.tmdbUrl || "",
            youtubeReviews: (item.youtubeReviews || []).map(review => ({
              title: review.title, url: review.url, tone: review.tone, snippet: review.snippet
            })),
            why: item.why || ""
          };
        });
        return Response.json({
          ok: candidates.length > 0 && candidates.every(item => Number(item.rating) >= 5),
          testOnly: true,
          telegramDelivery: false,
          recommendationStateCommitted: false,
          kind,
          candidateCount: candidates.length,
          minimumRating: 5,
          allRatingsAtLeastMinimum: candidates.every(item => Number(item.rating) >= 5),
          youtubeEnabled: youtube.enabled,
          youtubeReviewCount: candidates.reduce((sum, item) => sum + item.youtubeReviews.length, 0),
          youtubeCuratedCount: youtube.curated.length,
          youtubeCurated: youtube.curated,
          dynamicCount: result.dynamicCount || 0,
          staticCount: result.staticCount || 0,
          unseenCount: result.unseenCount || 0,
          remainingCount: result.remainingCount || 0,
          candidates
        }, { status: candidates.length > 0 && candidates.every(item => Number(item.rating) >= 5) ? 200 : 502 });
      } catch (error) {
        console.error("Cinema recommendation smoke test failed:", error?.name || "Error");
        return Response.json({ ok: false, testOnly: true, error: "Cinema recommendation test failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/cinema/free-digest-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.TMDB_API_KEY) return Response.json({ ok: false, error: "TMDB_API_KEY is not configured" }, { status: 503 });
      try {
        const snapshot = await getWeeklyFreeCinemaSnapshot(env.TMDB_API_KEY, [], false, { maxCandidates: 8, maxResults: 7 });
        return Response.json({
          ok: true,
          readOnly: true,
          telegramDelivery: false,
          candidatesDiscovered: snapshot.candidatesDiscovered,
          watchedExcludedCount: snapshot.watchedExcludedCount,
          candidatesChecked: snapshot.candidatesChecked,
          availableCount: snapshot.availableCount,
          freeTitles: snapshot.freeTitles,
          newFreeTitles: snapshot.newFreeTitles,
          minimumRating: 5,
          allRatingsAtLeastMinimum: snapshot.items.every(item => Number(item.vote_average) >= 5),
          items: snapshot.items.map(item => ({
            title: item.title,
            originalTitle: item.originalTitle,
            year: item.year,
            kind: item.kind,
            rating: Number(item.vote_average || 0),
            ratingSource: "TMDB",
            availability: item.availability
          }))
        });
      } catch (error) {
        console.warn("Free cinema diagnostic failed:", error?.name || "Error");
        return Response.json({ ok: false, readOnly: true, error: "cinema_fetch_failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/news/digest-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      try {
        const snapshot = await getTodayNewsSnapshot();
        // Warm only the isolated migration-test D1 so the following Alice
        // voice scenario exercises the same cached path used after the daily cron.
        await putJson(env.DB, "news/today-snapshot.json", snapshot);
        return Response.json({
          ok: true,
          testOnly: true,
          cacheWarmed: true,
          telegramDelivery: false,
          date: snapshot.date,
          groups: snapshot.groups,
          currentDayCount: snapshot.currentDayCount,
          recentFallbackCount: snapshot.recentFallbackCount,
          sourceCount: snapshot.sourceCount,
          availableItemCounts: snapshot.availableItemCounts,
          availableSourceCounts: snapshot.availableSourceCounts,
          sourceAvailability: snapshot.sourceAvailability,
          selectedSourceCounts: snapshot.selectedSourceCounts,
          items: snapshot.items.map(item => ({
            group: item.newsGroup,
            title: item.title,
            source: item.source,
            date: item.date,
            recentFallback: Boolean(item.recentFallback),
            link: item.link
          }))
        });
      } catch (error) {
        console.warn("News digest diagnostic failed:", error?.name || "Error");
        return Response.json({ ok: false, readOnly: true, error: "news_fetch_failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/marketplace/direct-search-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      let payload = {};
      try { payload = await request.json(); } catch {}
      const result = await searchDirectMarketplace(payload.marketplace, payload.query);
      return Response.json({ testOnly: true, readOnly: true, ...result }, { status: 200 });
    }

    if (url.pathname === "/api/ozon/search-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      let payload = {};
      try { payload = await request.json(); } catch {}
      const query = String(payload.query || "").trim().slice(0, 160);
      if (!query) return Response.json({ ok: false, testOnly: true, error: "query_required" }, { status: 400 });
      try {
        const result = await searchOzonProducts(query, env);
        const productLinks = [...String(result).matchAll(/href=["'](https?:\/\/(?:www\.)?ozon\.ru\/product\/[^"']+)["']/gi)]
          .map(match => match[1]).slice(0, 5);
        return Response.json({
          ok: productLinks.length > 0,
          testOnly: true,
          readOnly: true,
          query,
          productCount: productLinks.length,
          productLinks,
          result: String(result).slice(0, 3000)
        }, { status: productLinks.length > 0 ? 200 : 502 });
      } catch (error) {
        console.warn("Ozon search diagnostic failed:", error?.name || "Error");
        return Response.json({ ok: false, testOnly: true, readOnly: true, error: "ozon_search_failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/kinopoisk/profile-diagnostic") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      let payload = {};
      try { payload = await request.json(); } catch {}
      const result = await inspectKinopoiskPublicProfile(payload.userId, fetch, env.KINOPOISK_API_TOKEN || "");
      return Response.json({ readOnly: true, ...result }, { status: 200 });
    }

    if (url.pathname === "/api/spotify/login") {
      return handleSpotifyLogin(request, env);
    }

    if (url.pathname === "/api/spotify/callback") {
      return handleSpotifyCallback(request, env);
    }

    if (url.pathname === "/api/yandex/connect") {
      return handleYandexConnect(request, env);
    }

    if (url.pathname === "/api/yandex/poll") {
      return handleYandexPoll(request, env);
    }

    if (url.pathname === "/api/yandex/status") {
      return handleYandexStatus(request, env);
    }

    if (url.pathname === "/api/telegram-setup") {
      return handleTelegramSetup(request, env);
    }

    if (url.pathname === "/api/telegram-menu") {
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.TELEGRAM_BOT_TOKEN) return Response.json({ ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" }, { status: 503 });
      // The bot token itself is the existing production credential available to the deploy workflow.
      // This endpoint only updates Bot API command metadata and never calls setWebhook.
      let providedToken = "";
      let configuredToken = "";
      try {
        providedToken = normalizeTelegramToken(String(request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
        configuredToken = normalizeTelegramToken(env.TELEGRAM_BOT_TOKEN);
      } catch {}
      if (!providedToken || providedToken !== configuredToken) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      try {
        const result = await registerTelegramMenu(env.TELEGRAM_BOT_TOKEN);
        return Response.json({ ok: true, ...result });
      } catch (error) {
        console.error("Telegram command menu update failed:", error?.name || "Error");
        return Response.json({ ok: false, error: "Telegram command menu update failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/telegram-selftest") {
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      const expectedToken = String(env.TELEGRAM_BOT_TOKEN || "");
      const providedToken = String(request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!expectedToken || !providedToken || providedToken !== expectedToken) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      try {
        const result = await triggerTelegramSelfTest(env);
        return Response.json(result, { status: result.ok ? 200 : 503 });
      } catch (error) {
        console.error("Telegram self-test failed:", error?.name || "Error");
        return Response.json({ ok: false, error: "Telegram self-test failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/telegram-webhook") {
      return handleTelegramWebhook(request, env, ctx);
    }

    if (url.pathname === "/api/music/catalog-refresh") {
      if (env.MIGRATION_TEST_MODE === "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.TELEGRAM_BOT_TOKEN || request.headers.get("authorization") !== "Bearer " + env.TELEGRAM_BOT_TOKEN) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.DB) return Response.json({ ok: false, error: "Production D1 is required" }, { status: 503 });
      try {
        const result = await refreshMusicCatalog(env.DB, { timeoutMs: 10000 });
        return Response.json({ ok: true, testOnly: false, telegramDelivery: false, ...result }, {
          headers: { "Cache-Control": "no-store" }
        });
      } catch (error) {
        console.error("Production music catalog refresh failed:", error?.name || "Error");
        return Response.json({ ok: false, testOnly: false, error: "Music catalog refresh failed" }, { status: 502 });
      }
    }

    if (url.pathname === "/api/music/catalog-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.DB) return Response.json({ ok: false, error: "Isolated D1 is required" }, { status: 503 });
      try {
        const result = await refreshMusicCatalog(env.DB, { timeoutMs: 8500 });
        return Response.json({ ok: true, testOnly: true, telegramDelivery: false, ...result });
      } catch (error) {
        return Response.json({ ok: false, testOnly: true, error: String(error?.message || error).slice(0, 180) }, { status: 502 });
      }
    }

    if (url.pathname === "/api/music/source-probe-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const targets = [
        { name: "DARKSIDE bands", url: "https://darkside.ru/bands/index.phtml?letter=R", timeoutMs: 15000 },
        { name: "DARKSIDE full band directory", url: "https://www.darkside.ru/bands/", timeoutMs: 20000 },
        { name: "DARKSIDE official links W", url: "https://www.darkside.ru/links/bands/W/", timeoutMs: 15000 },
        { name: "DARKSIDE official links X", url: "https://www.darkside.ru/links/bands/X/", timeoutMs: 15000 },
        { name: "DARKSIDE W page 25s", url: "https://darkside.ru/bands/index.phtml?letter=W", timeoutMs: 25000 },
        { name: "DARKSIDE X page 25s", url: "https://darkside.ru/bands/index.phtml?letter=X", timeoutMs: 25000 },
        { name: "MelodicMetal", url: "https://melodicmetal.ru/" },
        { name: "MelodicMetal www", url: "https://www.melodicmetal.ru/" },
        { name: "MelodicMetal HTTP", url: "http://melodicmetal.ru/" },
        { name: "MelodicMetal bands path", url: "https://melodicmetal.ru/bands/" },
        { name: "RockNRostov archive", url: "https://rock-n-rostov.ru/" },
        { name: "RockNRostov www", url: "https://www.rock-n-rostov.ru/" },
        { name: "VK mobile supplied URL", url: "https://m.vk.ru/rocknrostov" },
        { name: "VK public alias", url: "https://vk.com/rocknrostov" },
        { name: "VK public id page", url: "https://m.vk.com/public242527" },
        { name: "VK FOAF profile", url: "https://vk.com/foaf.php?id=242527" },
        { name: "VK group wall direct", url: "https://m.vk.com/wall-242527" },
        { name: "VK group wall Chrome UA", url: "https://m.vk.com/wall-242527", headers: {
          "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
          "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "ru-RU,ru;q=0.9,en-US;q=0.8"
        } },
        { name: "VK group wall offset", url: "https://m.vk.com/wall-242527?offset=0" },
        { name: "VK group wall .ru Chrome UA", url: "https://m.vk.ru/wall-242527", headers: {
          "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
          "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "ru-RU,ru;q=0.9,en-US;q=0.8"
        } },
        { name: "VK wall section", url: "https://m.vk.com/rocknrostov?act=wall" },
        { name: "VK wall section parameter", url: "https://m.vk.com/rocknrostov?section=wall" },
        { name: "VK RSSHub group feed", url: "https://rsshub.app/vk/group/242527" },
        { name: "VK RSSHub alternate feed", url: "https://rsshub.rssforever.com/vk/group/242527" },
        { name: "VK public group API", url: "https://api.vk.com/method/groups.getById?group_ids=rocknrostov&v=5.199" },
        { name: "VK Rock-on-Don community", url: "https://vk.com/rus_rock_rostov" },
        { name: "MelodicMetal Wayback CDX", url: "https://web.archive.org/cdx/search/cdx?url=melodicmetal.ru/*&output=json&filter=statuscode:200&filter=mimetype:text/html&collapse=urlkey&limit=20" },
        { name: "TheMetalNet Russian metal catalog", url: "https://themetalnet.com/country/ru" },
        { name: "IMUDB Russian melodic death metal", url: "https://imudb.co/genre/melodic-death-metal/russia/" },
        { name: "IMUDB Russian atmospheric black metal", url: "https://imudb.co/genre/atmospheric-black-metal/russia/", timeoutMs: 12000 },
        { name: "IMUDB Russian gothic metal", url: "https://imudb.co/genre/gothic-metal/russia/", timeoutMs: 12000 },
        { name: "IMUDB Russian thrash metal", url: "https://imudb.co/genre/thrash-metal/russia/", timeoutMs: 12000 },
        { name: "Metal Underground Russia", url: "https://www.metalunderground.com/bands/country/Russia/page/1/" },
        { name: "Strah Rostov metal scene", url: "https://strahmusic.com/city/ru/rostov-on-don/" },
        { name: "IMUDB Rostov scene", url: "https://imudb.co/place/rostov-on-don/" },
        { name: "RealMusic Rostov metal", url: "https://www.realrocks.ru/artists/metal?city=rostov_na_donu" },
        { name: "More Hate Russian metal label catalog", url: "https://www.morehate.com/bands?id=345" }
      ];
      const results = await mapInBatches(targets, 6, async target => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), target.timeoutMs || 9000);
        try {
          const response = await fetch(target.url, {
            redirect: "follow",
            headers: target.headers || { "user-agent": "Mozilla/5.0 (compatible; PersonalAssistantCatalogProbe/1.0)" },
            signal: controller.signal
          });
          const contentType = response.headers.get("content-type") || "";
          const buffer = await response.arrayBuffer();
          const charset = contentType.match(/charset=([^;]+)/i)?.[1]?.trim() || "utf-8";
          let body;
          try { body = new TextDecoder(charset).decode(buffer); }
          catch { body = new TextDecoder().decode(buffer); }
          const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "";
          let vkPrefetch = [];
          if (target.name.startsWith("VK") && !target.name.includes("public group API")) {
            const prefetchMatch = body.match(/window\.cur\.apiPrefetchCache\s*=\s*(\[[\s\S]*?\]);/);
            if (prefetchMatch) {
              try { vkPrefetch = JSON.parse(prefetchMatch[1]); }
              catch (error) { console.warn("VK public prefetch data was not valid JSON", error?.name || "Error"); }
            }
          }
          return {
            name: target.name, status: response.status, finalUrl: response.url,
            contentType: response.headers.get("content-type") || "",
            bytes: body.length, title: title.slice(0, 160),
            bandLinkCount: (body.match(/<a\b[^>]*href=["'][^"']*(?:band|group|artist)[^"']*["']/gi) || []).length,
            ...(target.name.startsWith("DARKSIDE") ? {
              parsedBandCount: parseDarksideBandEntries(body).length,
              parsedRussianBandCount: parseDarksideBandEntries(body).filter(item => item.country === "Россия").length,
              parsedBandSamples: parseDarksideBandEntries(body).slice(0, 8)
            } : {}),
            ...(target.name === "More Hate Russian metal label catalog" ? {
              parsedBandCount: parseMoreHateBands(body).length,
              parsedBandSamples: parseMoreHateBands(body).slice(0, 12)
            } : {}),
            genreLinkCount: (body.match(/<a\b[^>]*href=["'][^"']*(?:genre|style)[^"']*["']/gi) || []).length,
            russianLabelCount: (body.match(/Россия/g) || []).length,
            catalogLinkSamples: [...body.matchAll(/<a\b[^>]*href=["']([^"']*(?:band|group|artist)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 8).map(match => ({ href: match[1].slice(0, 140), label: match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) })),
            bandCardSamples: [...body.matchAll(/<a\b[^>]*href=["']([^"']*\/band\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].filter(match => match[1].split("?")[0].split("/").filter(Boolean).length === 2).slice(0, 10).map(match => {
              const context = body.slice(Math.max(0, match.index - 260), Math.min(body.length, match.index + match[0].length + 520));
              const genreLabels = [...context.matchAll(/<a\b[^>]*href=["'][^"']*\/genre\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)].map(item => item[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
              const text = context.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
              return { href: match[1].slice(0, 160), label: match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 80), genreLabels: [...new Set(genreLabels)].slice(0, 5), context: text.slice(0, 260) };
            }),
            genreLinkSamples: [...body.matchAll(/<a\b[^>]*href=["']([^"']*\/genre\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 12).map(match => ({ href: match[1].slice(0, 120), label: match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) })),
            sampleText: body.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim().slice(0, 280),
            ...(target.name.startsWith("VK") ? {
              metaSamples: [...body.matchAll(/<meta\b[^>]*(?:property|name)=["']([^"']+)["'][^>]*content=["']([^"']*)["'][^>]*>/gi)].slice(0, 16).map(match => ({ key: match[1], value: match[2].slice(0, 220) })),
              scriptSrcSamples: [...body.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)].slice(0, 12).map(match => match[1].slice(0, 180)),
              embeddedGroupSignals: [...body.matchAll(/.{0,100}(?:rocknrostov|public242527|242527|group_id|wall-[0-9]+|club[0-9]+).{0,180}/gi)].slice(0, 10).map(match => match[0].replace(/\s+/g, " ").slice(0, 260)),
              prefetchMethods: vkPrefetch.map(item => ({
                method: item.method,
                responseKeys: Object.keys(item.response || {}),
                groupsCount: Array.isArray(item.response?.groups) ? item.response.groups.length : 0,
                postsCount: Array.isArray(item.response?.items) ? item.response.items.length : 0,
                group: item.response?.groups?.[0] ? {
                  id: item.response.groups[0].id,
                  name: item.response.groups[0].name,
                  screen_name: item.response.groups[0].screen_name,
                  description: String(item.response.groups[0].description || "").slice(0, 1000)
                } : null,
                posts: Array.isArray(item.response?.items) ? item.response.items.slice(0, 8).map(post => ({
                  id: post.id,
                  date: post.date,
                  text: String(post.text || "").slice(0, 650)
                })) : []
              })).slice(0, 16),
              rawHead: body.slice(0, 900)
            } : {}),
            ...(target.name.includes("RSSHub") ? {
              feedItems: [...body.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 8).map(match => ({
                title: (match[1].match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
                description: (match[1].match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400)
              })),
              feedItemCount: (body.match(/<item>/gi) || []).length
            } : {}),
            ...(target.name.includes("Wayback CDX") ? {
              archiveSample: body.split(/\r?\n/).slice(0, 12).map(line => line.slice(0, 240)),
              archiveRecordCount: Math.max(0, body.trim().split(/\\r?\\n/).length - 1)
            } : {}),
            hasGroupSignals: /групп|исполнител|рок|metal|band/i.test(body),
            loginOrCaptcha: /login|sign in|captcha|войдите|подтвердите/i.test(body.slice(0, 12000))
          };
        } catch (error) {
          return { name: target.name, error: error?.name || "Error" };
        } finally { clearTimeout(timer); }
      });
      return Response.json({ ok: true, testOnly: true, telegramDelivery: false, results });
    }

    if (url.pathname === "/api/spotify/catalog-diagnostic") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false }, { status: 401 });
      }
      try {
        const diagnostic = await diagnoseSpotifyCatalog(env);
        return Response.json({ ok: diagnostic.ok, readOnly: true, ...diagnostic }, { status: diagnostic.ok ? 200 : 502 });
      } catch (error) {
        return Response.json({ ok: false, readOnly: true, error: String(error?.message || error).slice(0, 240) }, { status: 502 });
      }
    }

    if (url.pathname === "/api/music/profile-seed-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.DB) return Response.json({ ok: false, error: "Isolated D1 is required" }, { status: 503 });
      const profile = String(url.searchParams.get("profile") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100);
      if (!profile) return Response.json({ ok: false, error: "Profile ID is required" }, { status: 400 });
      await putJson(env.DB, "music-profile/chat-" + profile + ".json", isolatedMusicProfileSeed());
      return Response.json({
        ok: true,
        testOnly: true,
        profileSeed: "known music preferences",
        artists: 12,
        knownListenedTracksExcluded: 3,
        spotifySnapshot: "not copied",
        productionDataAccessed: false
      });
    }

    if (url.pathname === "/api/music/feedback-test") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      if (!env.DB) return Response.json({ ok: false, error: "Isolated D1 is required" }, { status: 503 });
      const suffix = String(url.searchParams.get("profile") || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
      const platformUserId = "migration-feedback-" + suffix;
      const keyFor = track => {
        const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
        const title = normalize(track?.title);
        const artist = normalize(track?.primaryArtist);
        return title && artist ? title + "|" + artist : "";
      };
      const recommend = async (command = "персональные рекомендации") => {
        const profile = await ensureUserProfile(env.DB, "telegram", platformUserId);
        await putJson(env.DB, "music-profile/chat-" + profile.id + ".json", isolatedMusicProfileSeed());
        const profileEnv = {
          ...env,
          USER_PROFILE_ID: profile.id,
          USER_PROFILE_PREFERENCES: profile.profile.preferences || []
        };
        const result = await handleSpotifyCommand(command, profile.id, profileEnv, {
          testCandidateTracks: isolatedMusicCandidateSeed()
        });
        const summary = classifySpotifyRecommendationResult(result);
        const tracks = Array.isArray(result?.voiceRecommendations) ? result.voiceRecommendations : [];
        if (typeof result?.afterSend === "function" && tracks.length) await result.afterSend(tracks.length);
        return { profile, result, summary, tracks };
      };
      try {
        const before = await recommend();
        if (before.tracks.length < 2) {
          return Response.json({ ok: false, stage: "baseline", status: before.summary.status, trackCount: before.tracks.length }, { status: 502 });
        }
        const seededArtistCounts = new Map();
        for (const track of isolatedMusicCandidateSeed()) {
          const artist = String(track.artists?.[0]?.name || "").toLocaleLowerCase("ru");
          seededArtistCounts.set(artist, (seededArtistCounts.get(artist) || 0) + 1);
        }
        const likedTrack = before.tracks.find(track =>
          String(track.primaryArtist || "").toLocaleLowerCase("ru") === "bullet for my valentine"
        ) || before.tracks.find(track =>
          (seededArtistCounts.get(String(track.primaryArtist || "").toLocaleLowerCase("ru")) || 0) >= 2
        );
        if (!likedTrack) {
          return Response.json({ ok: false, stage: "baseline-no-repeatable-artist", trackCount: before.tracks.length }, { status: 502 });
        }
        const dislikedTrack = before.tracks.find(track =>
          String(track.id) !== String(likedTrack.id) &&
          String(track.primaryArtist || "").toLocaleLowerCase("ru") !==
            String(likedTrack.primaryArtist || "").toLocaleLowerCase("ru")
        ) || before.tracks.find(track => String(track.id) !== String(likedTrack.id));
        const liked = await recordMusicFeedback(before.profile.id, likedTrack.id, "like", env.DB, platformUserId, "telegram");
        const disliked = await recordMusicFeedback(before.profile.id, dislikedTrack.id, "dislike", env.DB, platformUserId, "telegram");
        const profileAfterFeedback = await ensureUserProfile(env.DB, "telegram", platformUserId);
        const likePreferenceSaved = profileAfterFeedback.profile.preferences.some(item =>
          item.category === "music" && item.sentiment === "like" &&
          String(item.text || "").toLocaleLowerCase("ru").includes(String(likedTrack.primaryArtist || "").toLocaleLowerCase("ru"))
        );
        // Keep the liked song out of the next batch. Remove ordinary history for
        // the disliked song so its explicit feedback is the only reason it stays out.
        const dislikedKey = keyFor(dislikedTrack);
        const stateKey = "music-recommendations/chat-" + before.profile.id + ".json";
        const state = await getJson(env.DB, stateKey, {});
        await putJson(env.DB, stateKey, {
          ...state,
          recentTrackIds: [String(likedTrack.id)],
          recentTrackKeys: [keyFor(likedTrack)].filter(Boolean)
        });
        const likedArtistName = String(likedTrack.primaryArtist || "").trim();
        // Run the real recommendation pipeline again after feedback. The disliked
        // track is removed from ordinary history below, so only explicit feedback
        // can keep it out of the next batch; the liked artist should be promoted.
        const afterFeedback = await recommend();
        const nextTracks = afterFeedback.tracks;
        const dislikedTrackRepeated = nextTracks.some(track =>
          String(track.id) === String(dislikedTrack.id) || keyFor(track) === dislikedKey
        );
        const likedArtistReturned = nextTracks.some(track =>
          String(track.primaryArtist || "").toLocaleLowerCase("ru") === likedArtistName.toLocaleLowerCase("ru")
        );
        const likedNeighborhood = {
          "bullet for my valentine": ["trivium", "killswitch engage", "as i lay dying", "all that remains", "miss may i", "parkway drive", "august burns red", "the devil wears prada", "unearth"]
        };
        const likedPreferenceInfluencedNextBatch = likedArtistReturned || nextTracks.some(track =>
          (likedNeighborhood[likedArtistName.toLocaleLowerCase("ru")] || []).includes(
            String(track.primaryArtist || "").toLocaleLowerCase("ru")
          )
        );
        const ok = liked.ok && disliked.ok && likePreferenceSaved &&
          likedPreferenceInfluencedNextBatch && !dislikedTrackRepeated && nextTracks.length >= 1;
        return Response.json({
          ok,
          testOnly: true,
          telegramDelivery: false,
          before: before.tracks.map(track => ({ title: track.title, artist: track.primaryArtist })),
          like: {
            accepted: liked.ok,
            track: likedTrack.title,
            artist: likedTrack.primaryArtist,
            preferenceSaved: likePreferenceSaved,
            likedArtistReturnedInNextBatch: likedArtistReturned,
            likedPreferenceInfluencedNextBatch
          },
          dislike: {
            accepted: disliked.ok,
            track: dislikedTrack.title,
            artist: dislikedTrack.primaryArtist,
            excludedAfterRemovingHistoryExclusion: !dislikedTrackRepeated
          },
          nextRecommendations: nextTracks.map(track => ({
            title: track.title || track.name,
            artist: track.primaryArtist || (track.artists || []).map(item => item.name).join(", ")
          })),
          nextRecommendationCount: nextTracks.length,
          nextStatus: "live-next-recommendation-batch",
          likedArtistReturned
        }, { status: ok ? 200 : 502 });
      } catch (error) {
        console.error("Isolated music feedback test failed:", error?.name || "Error");
        return Response.json({ ok: false, testOnly: true, error: String(error?.message || error).slice(0, 180) }, { status: 502 });
      }
    }

    if (url.pathname === "/api/spotify/recommendation-test") {
      if (env.MIGRATION_TEST_MODE !== "true") {
        return Response.json({ ok: false, error: "Not found" }, { status: 404 });
      }
      if (request.method !== "POST") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const commands = {
        personal: "персональные рекомендации",
        adjacent: "расширь поиск",
        familiar: "знакомые исполнители",
        foreign: "зарубежная музыка",
        metalcore: "жанр metalcore",
        progressiveMetal: "жанр progressive metal",
        similarGojira: "похожее на Gojira"
      };
      const mode = url.searchParams.get("mode") || "personal";
      const command = commands[mode];
      if (!command) return Response.json({ ok: false, error: "Unknown test mode" }, { status: 400 });
      // Give each CI run a fresh recommendation-history key. Reusing one
      // persistent test identity eventually exhausts its unseen-track pool.
      const profileSuffix = String(url.searchParams.get("profile") || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
      const testProfileId = "migration-test-spotify-" + profileSuffix;
      const result = await handleSpotifyCommand(command, testProfileId, env);
      const summary = classifySpotifyRecommendationResult(result);
      return Response.json({
        ok: summary.ok,
        readOnly: true,
        mode,
        status: summary.status,
        trackCount: summary.trackCount,
        recommendationText: summary.recommendationText.slice(0, 1800)
      }, { status: summary.ok ? 200 : 502 });
    }

    if (url.pathname === "/_internal/coupon-source-check") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false }, { status: 401 });
      }
      const result = await syncPublicCouponSources(env.DB);
      return Response.json({ readOnly: false, ...result }, { status: 200 });
    }

    if (url.pathname === "/_internal/marketplace-compare-check") {
      if (env.MIGRATION_TEST_MODE !== "true") return Response.json({ ok: false }, { status: 404 });
      if (request.method !== "POST") return Response.json({ ok: false }, { status: 405 });
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false }, { status: 401 });
      }
      let payload = {};
      try { payload = await request.json(); } catch {}
      const query = String(payload.query || "Sony WH-1000XM5").trim().slice(0, 120);
      const coupons = await listSavedCoupons(env.DB, "migration-marketplace-check");
      const comparison = await compareMarketplacePrices(query, env, coupons);
      const configured = Boolean(env.SERPER_API_KEY);
      return Response.json({
        ok: configured,
        configured,
        query,
        savedCouponsAvailable: coupons.length,
        ozonCardFound: comparison.includes('href="https://www.ozon.ru/product/') || comparison.includes('href="https://ozon.ru/product/'),
        yandexCardFound: comparison.includes('href="https://market.yandex.ru/product--') || comparison.includes('href="https://market.yandex.ru/card/'),
        wildberriesCardFound: comparison.includes('href="https://www.wildberries.ru/catalog/'),
        comparison: String(comparison).slice(0, 3500)
      }, { status: configured ? 200 : 503 });
    }

    if (url.pathname === "/api/integration-smoke-test") {
      if (request.method !== "POST") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }
      const authorization = String(request.headers.get("authorization") || "");
      const cronAuthorized = Boolean(env.CRON_SECRET && authorization === "Bearer " + env.CRON_SECRET);
      let telegramAuthorized = false;
      if (env.TELEGRAM_BOT_TOKEN) {
        try {
          const supplied = normalizeTelegramToken(authorization.replace(/^Bearer\s+/i, ""));
          const configured = normalizeTelegramToken(env.TELEGRAM_BOT_TOKEN);
          telegramAuthorized = Boolean(supplied && supplied === configured);
        } catch {}
      }
      if (!cronAuthorized && !telegramAuthorized) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      let diagnosticOptions = {};
      try { diagnosticOptions = await request.json(); } catch {}
      const result = await runIntegrationSmokeTest(env, {
        skipSpotify: diagnosticOptions.skipSpotify === true,
        skipGemini: diagnosticOptions.skipGemini === true,
        forceBing: diagnosticOptions.forceBing === true,
        forceAlternativeSearch: diagnosticOptions.forceAlternativeSearch === true,
        alternativeSearchProviders: Array.isArray(diagnosticOptions.alternativeSearchProviders) ? diagnosticOptions.alternativeSearchProviders : undefined
      });
      return Response.json(result);
    }

    if (url.pathname === "/health/integrations") {
      if (request.method !== "GET") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }

      const configured = name => typeof env[name] === "string" && env[name].trim().length > 0;
      const hasTelegramChat = Boolean(await resolveTelegramChatId(env));
      let database = "unavailable";
      try {
        const result = env.DB ? await env.DB.prepare("SELECT 1 AS ok").first() : null;
        database = result?.ok === 1 ? "connected" : "unavailable";
      } catch {
        database = "unavailable";
      }

      return Response.json({
        ok: true,
        service: "personal-assistant",
        stage: "integration-readiness",
        database,
        integrations: {
          telegramWebhook: configured("TELEGRAM_BOT_TOKEN"),
          telegramDigest: configured("TELEGRAM_BOT_TOKEN") && hasTelegramChat,
          gemini: configured("GEMINI_API_KEY"),
          ozonSearch: configured("SERPER_API_KEY"),
          cinema: configured("TMDB_API_KEY"),
          spotifyOAuth: configured("SPOTIFY_CLIENT_ID") && configured("SPOTIFY_CLIENT_SECRET") && configured("SPOTIFY_REDIRECT_URI"),
          spotifyApi: configured("SPOTIFY_CLIENT_ID") && configured("SPOTIFY_CLIENT_SECRET") && configured("SPOTIFY_REFRESH_TOKEN"),
          cronSecret: configured("CRON_SECRET"),
          migrationTestMode: env.MIGRATION_TEST_MODE === "true",
          scheduledDigests: env.MIGRATION_TEST_MODE !== "true" && configured("CRON_SECRET") && configured("TELEGRAM_BOT_TOKEN") && hasTelegramChat
        }
      });
    }

    if (url.pathname === "/health") {
      if (request.method !== "GET") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }

      try {
        if (!env.DB) throw new Error("D1 binding DB is missing");
        const result = await env.DB.prepare("SELECT 1 AS ok").first();
        const databaseOk = result?.ok === 1;

        return Response.json(
          {
            ok: databaseOk,
            service: "personal-assistant",
            stage: "migration-foundation",
            database: databaseOk ? "connected" : "query_failed",
          },
          { status: databaseOk ? 200 : 503 },
        );
      } catch (error) {
        console.error("Health check failed", error);
        return Response.json(
          {
            ok: false,
            service: "personal-assistant",
            stage: "migration-foundation",
            database: "unavailable",
          },
          { status: 503 },
        );
      }
    }

    if (url.pathname === "/_internal/storage-check") {
      if (env.MIGRATION_TEST_MODE !== "true") {
        return Response.json({ ok: false, error: "Not found" }, { status: 404 });
      }
      if (request.method !== "POST") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }

      const key = "__migration_probe__/" + crypto.randomUUID();
      const payload = { probe: true, createdAt: new Date().toISOString() };
      try {
        await putJson(env.DB, key, payload);
        const stored = await getJson(env.DB, key);
        const verified = stored?.probe === true && stored?.createdAt === payload.createdAt;
        if (!verified) throw new Error("D1 storage round-trip verification failed");
        return Response.json({ ok: true, storage: "read_write", database: "connected" });
      } catch (error) {
        console.error("D1 storage probe failed", error);
        return Response.json({ ok: false, error: "D1 storage probe failed" }, { status: 503 });
      } finally {
        try { await deleteObject(env.DB, key); }
        catch (error) { console.error("D1 storage probe cleanup failed", error); }
      }
    }

    return Response.json(
      {
        ok: false,
        error: "Migration is not complete",
        message: "Production integrations remain on the existing host.",
      },
      { status: 503 },
    );
  },

  async scheduled(controller, env, ctx) {
    // Keep scheduled notifications disabled on the isolated migration test Worker.
    if (env.MIGRATION_TEST_MODE === "true") {
      console.log("Scheduled trigger skipped in migration test mode", controller.cron);
      return;
    }

    const run = async () => {
      // The Free account currently has two production Cron slots. Run the
      // daily catalog refresh at the existing 07:00 MSK radar trigger.
      const isCatalog = controller.cron === "0 3 * * *" || controller.cron === "0 4 * * *";
      const isDaily = controller.cron === "0 4 * * *";
      const isWeekly = controller.cron === "0 16 * * 5";
      if (!isCatalog && !isDaily && !isWeekly) {
        console.warn("Unknown scheduled trigger", controller.cron);
        return;
      }
      if (isCatalog) {
        try {
          const result = await refreshMusicCatalog(env.DB);
          console.log("Music catalog refreshed", result);
        } catch (error) {
          console.warn("Music catalog refresh failed:", error?.name || "Error");
        }
        if (!isDaily) return;
      }

      const path = isDaily ? "/api/daily-metal-trends" : "/api/weekly-metal-digest";
      const request = new Request("https://worker.internal" + path, {
        method: "POST",
        headers: { authorization: env.CRON_SECRET ? "Bearer " + env.CRON_SECRET : "" }
      });
      if (isDaily) {
        const newsSnapshotPromise = getTodayNewsSnapshot()
          .then(async snapshot => {
            await putJson(env.DB, "news/today-snapshot.json", snapshot);
            console.log("Current-day news snapshot cached", {
              currentDayCount: snapshot.currentDayCount,
              recentFallbackCount: snapshot.recentFallbackCount,
              sourceCount: snapshot.sourceCount
            });
          })
          .catch(error => console.warn("Current-day news snapshot refresh failed:", error?.name || "Error"));
        try {
          const coupons = await syncPublicCouponSources(env.DB);
          console.log("Public coupon sources synchronized", coupons);
        } catch (error) {
          console.warn("Public coupon source sync failed", error?.name || "Error");
        }
        const response = await handleDailyMetalTrends(request, env);
        const body = await response.text();
        if (!response.ok) console.error("Daily music radar failed", { status: response.status, body });
        else console.log("Daily music radar completed", { result: body });
        await newsSnapshotPromise;
        return;
      }

      const metalResponse = await handleWeeklyMetalDigest(request, env);
      const metalBody = await metalResponse.text();
      if (!metalResponse.ok) console.error("Weekly metal digest failed", { status: metalResponse.status, body: metalBody });
      else console.log("Weekly metal digest completed", { result: metalBody });

      const cinemaResponse = await handleWeeklyFreeCinema(request, env);
      const cinemaBody = await cinemaResponse.text();
      if (!cinemaResponse.ok) console.error("Weekly free cinema digest failed", { status: cinemaResponse.status, body: cinemaBody });
      else console.log("Weekly free cinema digest completed", { result: cinemaBody });
    };

    if (ctx?.waitUntil) ctx.waitUntil(run());
    else await run();
  },
};
