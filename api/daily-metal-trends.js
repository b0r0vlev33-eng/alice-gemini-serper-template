import { fetchDigestCategory } from "./_rss.js";

const TIME_ZONE = "Europe/Moscow";
const RSS_TIMEOUT_MS = 2600;
const TELEGRAM_TIMEOUT_MS = 3500;
const MAX_RESULTS = 8;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  })[char]);
}
function moscowDateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return fields.year + "-" + fields.month + "-" + fields.day;
}
function previousMoscowDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  return new Date(Date.UTC(fields.year, fields.month - 1, fields.day) - 86400000).toISOString().slice(0, 10);
}
function dateLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric"
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}
export function buildDailyTrendDigest(items, dateKey = previousMoscowDateKey()) {
  const heading = "<b>МУЗЫКАЛЬНЫЕ ТРЕНДЫ · " + escapeHtml(dateLabel(dateKey)) + "</b>\n" +
    "Что набирало популярность в твоих жанрах за вчера. Только найденные публикации, без выдуманных позиций чартов.";
  if (!items.length) return heading + "\n\nЗа этот день в доступных источниках не нашлось подтверждённых публикаций о трендах. Проверю снова завтра.";
  const body = items.slice(0, MAX_RESULTS).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const snippet = escapeHtml(String(item.snippet || "").slice(0, 220));
    const source = escapeHtml(item.source || "Источник");
    const link = /^https?:\/\//i.test(String(item.link || "")) ? String(item.link) : "";
    return (index + 1) + ". <b>" + title + "</b>\n" + source +
      (snippet ? "\n" + snippet : "") +
      (link ? '\n<a href="' + escapeHtml(link) + '">Источник</a>' : "");
  }).join("\n\n");
  return (heading + "\n\n" + body).slice(0, 3900);
}
async function sendTelegram(botToken, chatId, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({chat_id:chatId,text:message,parse_mode:"HTML",disable_web_page_preview:true}),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("Daily trend Telegram delivery failed:", data?.description || response.status);
      return false;
    }
    return true;
  } finally { clearTimeout(timer); }
}
export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ok:false,error:"Method not allowed"});
  }
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ok:false,error:"CRON_SECRET is not configured"});
  if ((req.headers?.authorization || "") !== "Bearer " + secret) return res.status(401).json({ok:false,error:"Unauthorized"});
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return res.status(503).json({ok:false,error:"Telegram configuration is incomplete"});
  try {
    const dateKey = previousMoscowDateKey();
    const fetched = await fetchDigestCategory("music_trends", {
      timeoutMs: RSS_TIMEOUT_MS, maxAgeHours: 72, maxFutureHours: 2, limit: 80
    });
    const items = fetched.filter(item => item.date && moscowDateKey(new Date(item.date)) === dateKey)
      .sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
    const sent = await sendTelegram(botToken, chatId, buildDailyTrendDigest(items, dateKey));
    if (!sent) return res.status(502).json({ok:false,error:"Telegram delivery failed"});
    return res.status(200).json({ok:true,sent:true,date:dateKey,items:Math.min(items.length,MAX_RESULTS)});
  } catch (error) {
    console.error("Daily metal trend digest failed:", error?.name || "unknown");
    return res.status(500).json({ok:false,error:"Digest generation failed"});
  }
}
