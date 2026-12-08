/**
 * Cloudflare Worker entry point.
 *
 * This scaffold deliberately does not register Telegram webhooks or replace
 * the production Alice endpoint. Those cutovers happen only after the
 * corresponding handlers and data migration have been tested.
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "personal-assistant",
        stage: "migration-foundation",
        storage: Boolean(env.DB),
      });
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
    // Scheduled jobs will be ported individually and tested before activation.
    console.log("Scheduled trigger received", {
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
    });
  },
};
