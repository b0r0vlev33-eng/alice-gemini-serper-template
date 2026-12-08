/**
 * Cloudflare Worker entry point.
 *
 * This scaffold deliberately does not register Telegram webhooks or replace
 * the production Alice endpoint. Those cutovers happen only after the
 * corresponding handlers and data migration have been tested.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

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
