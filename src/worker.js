import { deleteObject, getJson, putJson } from "./d1-store.js";
import { handleTelegramWebhook } from "./telegram-handler.js";
import { handleTelegramSetup } from "./telegram-setup.js";
import { handleSpotifyLogin, handleSpotifyCallback } from "./spotify-oauth.js";
import { handleAliceRequest } from "./alice-handler.js";
import { handleDailyMetalTrends } from "./daily-metal-trends.js";
import { handleWeeklyMetalDigest } from "./weekly-metal-digest.js";
import { handleOzonEmail } from "./ozon-email.js";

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

    if (url.pathname === "/api/spotify/login") {
      return handleSpotifyLogin(request, env);
    }

    if (url.pathname === "/api/spotify/callback") {
      return handleSpotifyCallback(request, env);
    }

    if (url.pathname === "/api/telegram-setup") {
      return handleTelegramSetup(request, env);
    }

    if (url.pathname === "/api/telegram-webhook") {
      return handleTelegramWebhook(request, env);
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
      const response = isDaily
        ? await handleDailyMetalTrends(request, env)
        : await handleWeeklyMetalDigest(request, env);
      const body = await response.text();
      if (!response.ok) {
        console.error("Scheduled digest failed", { cron: controller.cron, status: response.status, body });
        return;
      }
      console.log("Scheduled digest completed", { cron: controller.cron, result: body });
    };

    if (ctx?.waitUntil) ctx.waitUntil(run());
    else await run();
  },
};
