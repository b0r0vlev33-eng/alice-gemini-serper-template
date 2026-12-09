import { fetchDigestCategory } from "../api/_rss.js";
import { resolveTelegramChatId } from "./telegram-destination.js";

const RSS_TIMEOUT_MS = 2600;
const TELEGRAM_TIMEOUT_MS = 8000;
const MAX_RESULTS = 7;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;"
  })[char]);
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

function getMoscowDate() {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Moscow"
  }).format(new Date());
}

export function isNewReleaseUpdate(item) {
  const text = (String(item?.title || "") + " " + String(item?.snippet || "")).toLocaleLowerCase("ru");
  const releaseTerms = /\b(?:new\s+(?:album|record|ep|single|track)|latest\s+(?:album|single|ep)|debut\s+album|album\s+(?:out|released|release)|out\s+now|new\s+music|release\s+date|announced?\s+(?:a\s+)?new\s+(?:album|record|single)|streaming\s+now|premiere(?:d)?\s+(?:a\s+)?new\s+(?:track|single))\b|нов(?:ый|ого|ом)\s+(?:альбом|сингл|трек|релиз)|нов(?:ый|ого)\s+мини-альбом|выш(?:ел|ла|ли|ел\s+в\s+свет)|выпустил(?:а|и)?\s+(?:новый\s+)?(?:альбом|сингл|трек)|представил(?:а|и)?\s+(?:новый\s+)?(?:альбом|сингл|трек)|дата\s+выхода|релиз(?:\s+альбома)?/iu;
  return releaseTerms.test(text);
}

function buildDigest(items) {
  const heading = `<b>METAL RELEASE RADAR</b> · ${escapeHtml(getMoscowDate())}\nСвежие публикации о тяжёлой музыке за последние 7 дней. Анонсы и обзоры не означают, что альбом уже вышел.\n`;
  if (!items.length) {
    return heading + "\nЗа последнюю неделю в бесплатных RSS-источниках не нашлось свежих публикаций. Следующий обзор придёт в пятницу.";
  }

  const blocks = items.slice(0, MAX_RESULTS).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const snippet = escapeHtml(String(item.snippet || "").slice(0, 300));
    const source = escapeHtml(item.source || "Источник");
    const link = String(item.link || "");
    const safeLink = /^https:\/\//i.test(link) ? link : "";
    const date = item.date ? ` · ${escapeHtml(new Date(item.date).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" }))}` : "";
    return `${index + 1}. <b>${title}</b>${date}\nИсточник: ${source}\n${snippet}\n${safeLink ? `<a href="${escapeHtml(safeLink)}">Открыть публикацию</a>` : ""}`;
  });
  return (heading + "\n" + blocks.join("\n\n")).slice(0, 3900);
}

async function handler(req, res, env = {}) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = env.CRON_SECRET;
  if (!expectedSecret) {
    return res.status(503).json({ ok: false, error: "CRON_SECRET is not configured" });
  }
  const authorization = req.headers?.authorization || "";
  if (authorization !== `Bearer ${expectedSecret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = await resolveTelegramChatId(env);
  if (!botToken || !chatId) {
    return res.status(503).json({
      ok: false,
      error: "Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID"
    });
  }

  try {
    const publications = await fetchDigestCategory("music", {
      timeoutMs: RSS_TIMEOUT_MS,
      maxAgeHours: 168,
      limit: 30
    });
    const items = publications.filter(isNewReleaseUpdate).slice(0, MAX_RESULTS);
    const message = buildDigest(items);
    const telegram = await fetchJson(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      },
      TELEGRAM_TIMEOUT_MS
    );

    if (!telegram.response.ok || telegram.data?.ok !== true) {
      console.error("Telegram send failed:", telegram.data?.description || telegram.response.status);
      return res.status(502).json({ ok: false, error: "Telegram delivery failed" });
    }

    return res.status(200).json({ ok: true, sent: true, items: items.length, publicationsChecked: publications.length, source: "free-rss" });
  } catch (error) {
    console.error("Weekly metal digest failed:", error?.name || "unknown");
    return res.status(500).json({ ok: false, error: "Digest generation failed" });
  }
}

export { buildDigest, escapeHtml };


function createResponseAdapter() {
  let statusCode = 200;
  let body = "";
  const headers = new Headers();
  return {
    status(code) { statusCode = Number(code) || 200; return this; },
    setHeader(name, value) { headers.set(name, String(value)); return this; },
    json(value) { headers.set("Content-Type", "application/json; charset=utf-8"); body = JSON.stringify(value); return this; },
    send(value) { body = String(value ?? ""); return this; },
    end(value = "") { body = String(value ?? ""); return this; },
    toResponse() { return new Response(body, { status: statusCode, headers }); }
  };
}

export async function handleWeeklyMetalDigest(request, env) {
  let body = {};
  if (request.method === "POST") {
    try { body = await request.json(); } catch { body = {}; }
  }
  const req = {
    method: request.method,
    headers: Object.fromEntries(request.headers.entries()),
    body
  };
  const res = createResponseAdapter();
  await handler(req, res, env);
  return res.toResponse();
}
