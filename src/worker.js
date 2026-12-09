import { deleteObject, getJson, putJson } from "./d1-store.js";
import { handleTelegramWebhook } from "./telegram-handler.js";
import { handleTelegramSetup } from "./telegram-setup.js";
import { handleSpotifyLogin, handleSpotifyCallback } from "./spotify-oauth.js";
import { handleSpotifyCommand, diagnoseSpotifyCatalog } from "./spotify-handler.js";
import { handleYandexConnect, handleYandexPoll, handleYandexStatus } from "./yandex-music.js";
import { handleAliceRequest } from "./alice-handler.js";
import { handleDailyMetalTrends } from "./daily-metal-trends.js";
import { handleWeeklyMetalDigest } from "./weekly-metal-digest.js";
import { handleWeeklyFreeCinema } from "./weekly-free-cinema.js";
import { handleOzonEmail } from "./ozon-email.js";
import { runIntegrationSmokeTest } from "./integration-diagnostics.js";
import { resolveTelegramChatId } from "./telegram-destination.js";
import { syncPublicCouponSources } from "./public-coupon-sources.js";
import { compareMarketplacePrices, listSavedCoupons } from "./marketplace-compare.js";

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

  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname === "/api/alice") {
      return handleAliceRequest(request, env);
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

    if (url.pathname === "/api/telegram-webhook") {
      return handleTelegramWebhook(request, env);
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
      const result = await handleSpotifyCommand(command, "migration-test-spotify", env);
      const recommendationText = typeof result === "string" ? result : String(result?.text || "");
      const trackCount = (recommendationText.match(/\d+\. <b>/g) || []).length;
      return Response.json({
        ok: trackCount > 0,
        readOnly: true,
        mode,
        trackCount,
        recommendationText: recommendationText.slice(0, 1800)
      }, { status: trackCount > 0 ? 200 : 502 });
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
        comparison: String(comparison).slice(0, 3500)
      }, { status: configured ? 200 : 503 });
    }

    if (url.pathname === "/api/integration-smoke-test") {
      if (request.method !== "POST") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
      }
      if (!env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const result = await runIntegrationSmokeTest(env);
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
      const isDaily = controller.cron === "0 4 * * *";
      const isWeekly = controller.cron === "0 16 * * 5";
      if (!isDaily && !isWeekly) {
        console.warn("Unknown scheduled trigger", controller.cron);
        return;
      }

      const path = isDaily ? "/api/daily-metal-trends" : "/api/weekly-metal-digest";
      const request = new Request("https://worker.internal" + path, {
        method: "POST",
        headers: { authorization: env.CRON_SECRET ? "Bearer " + env.CRON_SECRET : "" }
      });
      if (isDaily) {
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
