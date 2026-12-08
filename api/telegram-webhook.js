import { createHash } from "node:crypto";
import { fetchDigestCategory } from "./_rss.js";

const TIME_ZONE = "Europe/Moscow";
const RSS_TIMEOUT_MS = 5200;
const TELEGRAM_TIMEOUT_MS = 3500;
const MAX_ITEMS = 8;

function isRelevantMetalNews(item) {
  const text = (String(item.title || "") + " " + String(item.snippet || "")).toLocaleLowerCase("ru");
  // DARKSIDE is a specialist heavy-music publication; accept its feed directly.
  try {
    if (new URL(String(item.link || "")).hostname.endsWith("darkside.ru")) return true;
  } catch {}

  // Explicit genre names or well-known heavy bands are strong enough signals.
  // Do not require a second Russian-only "music" keyword: English RSS headlines
  // commonly say "new album", "tour" or simply use the band's name.
  return /\b(?:heavy metal|death metal|black metal|thrash metal|doom metal|power metal|progressive metal|metalcore|deathcore|groove metal|nu metal|metallica|slipknot|gojira|meshuggah|lamb of god|jinjer|iron maiden|judas priest|slayer|megadeth|anthrax|pantera|tool|opeth|sepultura|nightwish|rammstein|ghost|behemoth|amon amarth|arch enemy|parkway drive|bring me the horizon|system of a down|korn|deftones|dream theater|mastodon|sabaton|within temptation)\b|метал[- ]групп|тяж[её]л(?:ая|ой)\s+музык|металкор|дэткор|блэк[- ]метал|дэт[- ]метал|трэш[- ]метал|дум[- ]метал/iu.test(text);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  })[char]);
}

function localDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function buildTodayMessage(items) {
  const today = new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric"
  }).format(new Date());
  const heading = `<b>Музыкальные новости за сегодня</b> · ${escapeHtml(today)}\\nТолько публикации, датированные сегодняшним днём по московскому времени.\\n\\n`;
  if (!items.length) {
    return heading + "В доступных RSS-источниках пока нет подтверждённых музыкальных публикаций за сегодня. Попробуй позже.";
  }
  const blocks = items.slice(0, MAX_ITEMS).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const snippet = escapeHtml(String(item.snippet || "").slice(0, 260));
    const source = escapeHtml(item.source || "Источник");
    const link = /^https:\\/\\//i.test(String(item.link || "")) ? String(item.link) : "";
    const time = new Intl.DateTimeFormat("ru-RU", {
      timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit"
    }).format(new Date(item.date));
    return `${index + 1}. <b>${title}</b> · ${time}\\n${source}\\n${snippet}\\n${link ? `<a href="${escapeHtml(link)}">Источник</a>` : ""}`;
  });
  return (heading + blocks.join("\\n\\n")).slice(0, 3900);
}

async function sendTelegram(botToken, chatId, text) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId, text, parse_mode: "HTML",
        disable_web_page_preview: true
      }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("Telegram reply failed:", data?.description || response.status);
      return false;
    }
    return true;
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false });
  }

  const cronSecret = process.env.CRON_SECRET;
  const expectedSecret = cronSecret ? createHash("sha256").update(cronSecret).digest("hex") : "";
  const receivedSecret = req.headers["x-telegram-bot-api-secret-token"];
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    return res.status(401).json({ ok: false });
  }

  const update = req.body && typeof req.body === "object" ? req.body : {};
  const message = update.message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.type;
  const text = String(message?.text || "").trim();
  if (!chatId || chatType !== "private" || !text) {
    return res.status(200).json({ ok: true, ignored: true });
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return res.status(503).json({ ok: false });

  const normalized = text.toLocaleLowerCase("ru").replace(/@[a-z0-9_]+/gi, "").trim();
  if (/^\\/(?:start|help)(?:\\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId,
      "<b>Привет! Я музыкальный новостной бот.</b>\\n\\nНапиши «Новости сегодня» или /news — пришлю публикации о тяжёлой музыке за текущий день со ссылками.\\n\\nЕженедельный обзор новых релизов продолжит приходить по пятницам.");
    return res.status(200).json({ ok: true });
  }

  if (/^\\/news(?:\\s|$)/i.test(normalized) ||
      /^(?:новости сегодня|новости за сегодня|музыкальные новости сегодня|что нового в музыке сегодня|дай новости музыки)(?:[.!?\\s]|$)/i.test(normalized)) {
    try {
      const feedItems = await fetchDigestCategory("music", {
        timeoutMs: RSS_TIMEOUT_MS,
        maxAgeHours: 36,
        maxFutureHours: 2,
        limit: 100
      });
      const todayKey = localDateKey();
      const todaysItems = feedItems
        .filter(item => item.date && localDateKey(new Date(item.date)) === todayKey && isRelevantMetalNews(item))
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      const sent = await sendTelegram(botToken, chatId, buildTodayMessage(todaysItems));
      return res.status(200).json({ ok: sent });
    } catch (error) {
      console.error("Telegram on-demand news failed:", error?.name || "unknown");
      await sendTelegram(botToken, chatId,
        "Не удалось получить музыкальные новости прямо сейчас. Попробуй повторить запрос немного позже.");
      return res.status(200).json({ ok: true });
    }
  }

  await sendTelegram(botToken, chatId,
    "Я пока понимаю команды «Новости сегодня» и /news. Напиши одну из них, чтобы получить свежие музыкальные новости за текущий день.");
  return res.status(200).json({ ok: true });
}

export { buildTodayMessage, localDateKey };
