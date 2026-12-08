import { deleteObject, getJson, putJson } from "./d1-store.js";
import { handleTelegramWebhook } from "./telegram-handler.js";

/**
 * Cloudflare Worker entry point.
 *
 * Production integrations remain disabled until their handlers and secrets
 * have been migrated and verified. The isolated test Worker exposes a
 * temporary D1 read/write probe only when MIGRATION_TEST_MODE is enabled.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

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

  async scheduled(controller) {
    // Scheduled jobs will be ported individually and tested before activation.
    console.log("Scheduled trigger received", {
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
    });
  },
};
