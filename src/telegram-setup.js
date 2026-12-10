export const TELEGRAM_BOT_COMMANDS = [
  { command: "start", description: "Запустить помощника" },
  { command: "menu", description: "Главное меню разделов" },
  { command: "help", description: "Как пользоваться ботом" },
  { command: "news", description: "Главные новости дня" },
  { command: "music", description: "Раздел музыки и Spotify" },
  { command: "cinema", description: "Раздел кино и подборок" },
  { command: "shop", description: "Поиск и сравнение товаров" }
];

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function callTelegramApi(botToken, method, payload, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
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

  try {
    const { response, data } = await callTelegramApi(botToken, "setWebhook", {
      url: webhookUrl,
      secret_token: webhookSecret,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false
    });
    if (!response.ok || data?.ok !== true) {
      const detail = String(data?.description || response.status).slice(0, 200);
      console.error("Telegram webhook registration failed:", detail);
      return Response.json({ ok: false, error: "Telegram webhook registration failed", detail }, { status: 502 });
    }

    let commands = "failed";
    let menuButton = "failed";
    try {
      const menu = await callTelegramApi(botToken, "setMyCommands", { commands: TELEGRAM_BOT_COMMANDS });
      if (menu.response.ok && menu.data?.ok === true) {
        commands = "registered";
      } else {
        console.warn("Telegram command menu registration failed:", menu.data?.description || menu.response.status);
      }

      const button = await callTelegramApi(botToken, "setChatMenuButton", { menu_button: { type: "commands" } });
      if (button.response.ok && button.data?.ok === true) {
        menuButton = "commands";
      } else {
        console.warn("Telegram menu button registration failed:", button.data?.description || button.response.status);
      }
    } catch (error) {
      console.warn("Telegram command menu registration failed:", error?.name || "unknown");
    }

    return Response.json({ ok: true, webhook: "registered", commands, menuButton, url: webhookUrl });
  } catch (error) {
    console.error("Telegram webhook registration failed:", error?.name || "unknown");
    return Response.json({ ok: false, error: "Telegram webhook registration failed" }, { status: 502 });
  }
}
