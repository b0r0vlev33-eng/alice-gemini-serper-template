export const TELEGRAM_BOT_COMMANDS = [
  { command: "start", description: "Запустить бота" },
  { command: "help", description: "Справка и список команд" },
  { command: "news", description: "Новости дня: мир, Россия, Ростов" },
  { command: "music_today", description: "Новости тяжёлой музыки" },
  { command: "cinema_today", description: "Новости кино и премьеры" },
  { command: "rock_rostov", description: "Рок-афиша Ростова-на-Дону" },
  { command: "top10", description: "Топ-10 новостей дня" },
  { command: "rostov", description: "Новости Ростова-на-Дону" },
  { command: "digest", description: "Общий ежедневный дайджест" },
  { command: "recommend", description: "Персональные рекомендации" },
  { command: "film", description: "Подобрать фильм" },
  { command: "series", description: "Подобрать сериал" },
  { command: "products", description: "Поиск товаров на Ozon" },
  { command: "compare", description: "Сравнить цены Ozon и Яндекс Маркета" },
  { command: "coupons", description: "Мои сохранённые купоны" },
  { command: "spotify_connect", description: "Подключить Spotify" },
  { command: "music_profile", description: "Мой музыкальный профиль" },
  { command: "music_recommend", description: "Персональная музыка" },
  { command: "music_ru", description: "Русская тяжёлая музыка" },
  { command: "music_foreign", description: "Зарубежная тяжёлая музыка" },
  { command: "similar", description: "Найти похожую музыку" },
  { command: "genre", description: "Подборка по жанру" },
  { command: "expand", description: "Расширить поиск смежными жанрами" },
  { command: "familiar", description: "Новые треки знакомых исполнителей" },
];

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
    let commands = "failed";
    let menuButton = "failed";
    try {
      const menuResponse = await fetch("https://api.telegram.org/bot" + botToken + "/setMyCommands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands: TELEGRAM_BOT_COMMANDS }),
        signal: controller.signal
      });
      const menuData = await menuResponse.json().catch(() => ({}));
      if (menuResponse.ok && menuData?.ok === true) {
        commands = "registered";
      } else {
        console.warn("Telegram command menu registration failed:", menuData?.description || menuResponse.status);
      }
      const buttonResponse = await fetch("https://api.telegram.org/bot" + botToken + "/setChatMenuButton", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ menu_button: { type: "commands" } }),
        signal: controller.signal
      });
      const buttonData = await buttonResponse.json().catch(() => ({}));
      if (buttonResponse.ok && buttonData?.ok === true) {
        menuButton = "commands";
      } else {
        console.warn("Telegram menu button registration failed:", buttonData?.description || buttonResponse.status);
      }
    } catch (error) {
      console.warn("Telegram command menu registration failed:", error?.name || "unknown");
    }
    return Response.json({ ok: true, webhook: "registered", commands, menuButton, url: webhookUrl });
  } catch (error) {
    console.error("Telegram webhook registration failed:", error?.name || "unknown");
    return Response.json({ ok: false, error: "Telegram webhook registration failed" }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
