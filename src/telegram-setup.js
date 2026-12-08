async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Explicit, authenticated one-time Telegram webhook registration.
 * This handler is never called automatically during deployment.
 */
export async function handleTelegramSetup(request, env = {}) {
  if (request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }

  const cronSecret = env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== "Bearer " + cronSecret) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const botToken = env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    return Response.json({ ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" }, { status: 503 });
  }

  const webhookSecret = await sha256Hex(cronSecret);
  const webhookUrl = String(env.TELEGRAM_WEBHOOK_URL || (new URL("/api/telegram-webhook", request.url)).toString());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/setWebhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false
      }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("Telegram webhook registration failed:", data?.description || response.status);
      return Response.json({ ok: false, error: "Telegram webhook registration failed" }, { status: 502 });
    }
    return Response.json({ ok: true, webhook: "registered", url: webhookUrl });
  } catch (error) {
    console.error("Telegram webhook registration failed:", error?.name || "unknown");
    return Response.json({ ok: false, error: "Telegram webhook registration failed" }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
