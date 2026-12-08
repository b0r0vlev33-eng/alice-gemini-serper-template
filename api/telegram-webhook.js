import { createHash } from "node:crypto";
import { fetchDigestCategory } from "./_rss.js";
import { VIEWING_HISTORY, RECOMMENDATION_CATALOG } from "./_viewing-data.js";

const TIME_ZONE = "Europe/Moscow";
const RSS_TIMEOUT_MS = 4200;
const TELEGRAM_TIMEOUT_MS = 3500;
const MAX_ITEMS = 10;

function isRelevantMetalNews(item) {
  const text = (String(item.title || "") + " " + String(item.snippet || "")).toLocaleLowerCase("ru");
  try { if (new URL(String(item.link || "")).hostname.endsWith("darkside.ru")) return true; } catch {}
  return /\b(?:heavy metal|death metal|black metal|thrash metal|doom metal|power metal|progressive metal|metalcore|deathcore|groove metal|nu metal|metallica|slipknot|gojira|meshuggah|lamb of god|jinjer|iron maiden|judas priest|slayer|megadeth|anthrax|pantera|tool|opeth|sepultura|nightwish|rammstein|ghost|behemoth|amon amarth|arch enemy|parkway drive|bring me the horizon|system of a down|korn|deftones|dream theater|mastodon|sabaton|within temptation)\b|метал[- ]групп|тяж[её]л(?:ая|ой)\s+музык|металкор|дэткор|блэк[- ]метал|дэт[- ]метал|трэш[- ]метал|дум[- ]метал/iu.test(text);
}

function isRelevantRockEvent(item) {
  const text = (String(item.title || "") + " " + String(item.snippet || "")).toLocaleLowerCase("ru");
  const isRock = /\b(?:rock|metal|punk|indie rock|alternative rock)\b|рок|метал|панк|альтернативн(?:ый|ого)\s+рок/iu.test(text);
  const isConcert = /концерт|выступ|тур\b|фестивал|афиш|билет|concert|tour|live show/iu.test(text);
  const isRostov = /ростов(?:-на-дону|е|а|ский|скую|ской)?\b/iu.test(text);
  return isRock && isConcert && isRostov;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}
function localDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return fields.year + "-" + fields.month + "-" + fields.day;
}
function todayLabel() {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric" }).format(new Date());
}
function onlyToday(items) {
  const key = localDateKey();
  return items.filter(item => item.date && localDateKey(new Date(item.date)) === key).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
function renderItems(items, limit = MAX_ITEMS) {
  if (!items.length) return "За сегодня в подключённых открытых источниках пока нет подтверждённых публикаций.";
  return items.slice(0, limit).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const snippet = escapeHtml(String(item.snippet || "").slice(0, 210));
    const source = escapeHtml(item.source || "Источник");
    const link = /^https?:\/\//i.test(String(item.link || "")) ? String(item.link) : "";
    const time = item.date ? new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(new Date(item.date)) : "";
    return (index + 1) + ". <b>" + title + "</b>" + (time ? " · " + time : "") + "\n" + source + "\n" + snippet + "\n" + (link ? '<a href="' + escapeHtml(link) + '">Открыть источник</a>' : "");
  }).join("\n\n");
}
function section(title, items, limit = MAX_ITEMS) {
  return "<b>" + title + "</b>\n" + renderItems(items, limit);
}
async function sendTelegram(botToken, chatId, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) { console.error("Telegram reply failed:", data?.description || response.status); return false; }
    return true;
  } finally { clearTimeout(timer); }
}
async function loadToday(category, limit = 80) {
  const items = await fetchDigestCategory(category, { timeoutMs: RSS_TIMEOUT_MS, maxAgeHours: 48, maxFutureHours: 2, limit });
  return onlyToday(items);
}
function normalizeTitle(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function getRecommendations(kind = "all") {
  const watchedIds = new Set(VIEWING_HISTORY.map(item => item.imdbId).filter(Boolean));
  const watchedTitles = new Set(VIEWING_HISTORY.flatMap(item =>
    [normalizeTitle(item.title), normalizeTitle(item.originalTitle)]
  ).filter(Boolean));
  const unseen = RECOMMENDATION_CATALOG.filter(item =>
    !watchedIds.has(item.id) &&
    !watchedTitles.has(normalizeTitle(item.title)) &&
    !watchedTitles.has(normalizeTitle(item.originalTitle))
  );
  if (kind === "film") return unseen.filter(item => item.type === "film").slice(0, 5);
  if (kind === "series") return unseen.filter(item => item.type === "series").slice(0, 5);
  return [...unseen.filter(item => item.type === "film").slice(0, 4), ...unseen.filter(item => item.type === "series").slice(0, 1)];
}

function renderRecommendations(kind = "all") {
  const items = getRecommendations(kind);
  if (!items.length) return "В текущем каталоге закончились непросмотренные варианты. Добавь свежий экспорт оценок или попроси расширить каталог.";
  const heading = kind === "film" ? "Фильмы на вечер" : kind === "series" ? "Сериалы для просмотра" : "Персональные рекомендации";
  return "<b>" + heading + "</b>\n" + VIEWING_HISTORY.length + " просмотренных позиций исключено.\n\n" +
    items.map((item, index) =>
      (index + 1) + ". <b>" + escapeHtml(item.title) + "</b> (" + item.year + ")\n" +
      "<i>" + escapeHtml(item.originalTitle) + "</i>\n" +
      escapeHtml(item.description) + "\n<b>Почему в подборке:</b> " + escapeHtml(item.why) +
      '\n<a href="https://www.imdb.com/title/' + escapeHtml(item.id) + '/">IMDb</a>'
    ).join("\n\n");
}

function stripHtml(value) {
  return String(value || "").replace(/<[^>]+>/g, " ").replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ").trim();
}

async function fetchRostovRockAgenda() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2800);
  try {
    const response = await fetch("https://61rostov.ru/afisha/rok", {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; AliceDigest/1.0)" },
      signal: controller.signal
    });
    if (!response.ok) return [];
    const html = await response.text();
    const cards = [...html.matchAll(/<article class="city-event">([\s\S]*?)<\/article>/gi)];
    return cards.map(match => {
      const block = match[1];
      const heading = block.match(/<h3>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h3>/i);
      if (!heading) return null;
      const paragraphs = [...block.matchAll(/<p>([\s\S]*?)<\/p>/gi)].map(x => stripHtml(x[1]));
      const price = block.match(/<div class="city-event-badges"><b>([\s\S]*?)<\/b>/i);
      return {
        title: stripHtml(heading[2]),
        dateText: paragraphs[0] || "Дата уточняется",
        venue: paragraphs[1] || "Площадка уточняется",
        price: price ? stripHtml(price[1]) : "",
        link: new URL(heading[1], "https://61rostov.ru").toString()
      };
    }).filter(Boolean);
  } catch (error) {
    console.warn("61Rostov rock agenda unavailable:", error?.name || "Error");
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function renderRockAgenda(items) {
  if (!items.length) return "Не удалось получить актуальные концерты с сайта 61Ростов. Попробуй позже или открой афишу напрямую.";
  return items.slice(0, 10).map((item, index) =>
    (index + 1) + ". <b>" + escapeHtml(item.title) + "</b>\n" +
    escapeHtml(item.dateText) + " · " + escapeHtml(item.venue) +
    (item.price ? "\n" + escapeHtml(item.price) : "") +
    '\n<a href="' + escapeHtml(item.link) + '">Карточка концерта</a>'
  ).join("\n\n");
}

async function handleCommand(command) {
  if (command === "recommend") return renderRecommendations("all");
  if (command === "film") return renderRecommendations("film");
  if (command === "series") return renderRecommendations("series");
  if (command === "music") {
    const items = (await loadToday("music", 100)).filter(isRelevantMetalNews);
    return "<b>Тяжёлая музыка · " + escapeHtml(todayLabel()) + "</b>\nТолько публикации за текущий день по Москве.\n\n" + renderItems(items, 8);
  }
  if (command === "cinema") {
    const items = await loadToday("cinema", 100);
    return section("Кино · новости, премьеры и трейлеры · " + todayLabel(), items, 10) +
      '\n\n<b>Каталог VoKino.pro</b>\n<a href="https://web.vokino.pro">Открыть VoKino</a> · каталог сервиса требует входа. Пока нет подтверждённого публичного RSS/API каталога, поэтому новости кино не выдаются за новые поступления на VoKino.';
  }
  if (command === "rock") {
    const items = await fetchRostovRockAgenda();
    return "<b>Рок-афиша Ростова-на-Дону</b>\nАктуальные события из отдельного раздела афиши 61Ростов.\n\n" +
      renderRockAgenda(items) +
      '\n\n<a href="https://61rostov.ru/afisha/rok">Открыть полную рок-афишу 61Ростов</a>';
  }
  if (command === "rostov") {
    return section("Топ новостей Ростова-на-Дону · " + todayLabel(), await loadToday("rostov", 100), 10);
  }
  if (command === "top") {
    const results = await Promise.all([loadToday("world", 80), loadToday("russia", 100), loadToday("rostov", 100)]);
    const combined = results.flat().sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const seen = new Set();
    const unique = combined.filter(item => {
      const key = String(item.title || "").toLocaleLowerCase("ru").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!key || seen.has(key)) return false;
      seen.add(key); return true;
    });
    return section("Топ-10 новостей дня: мир, Россия и Ростов · " + todayLabel(), unique, 10);
  }
  if (command === "all") {
    const [music, cinema, rock, world, russia, rostov] = await Promise.all([
      loadToday("music", 100), loadToday("cinema", 100),
      fetchRostovRockAgenda(),
      loadToday("world", 80), loadToday("russia", 100), loadToday("rostov", 100)
    ]);
    const metal = music.filter(isRelevantMetalNews);
    const gigs = rock;
    const combined = [...world, ...russia, ...rostov].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 4);
    return [
      "<b>Дайджест дня · " + escapeHtml(todayLabel()) + "</b>",
      section("Тяжёлая музыка", metal, 2),
      section("Кино и премьеры", cinema, 2),
      "<b>Рок-афиша Ростова</b>\n" + renderRockAgenda(gigs.slice(0, 2)),
      section("Главные новости: мир, Россия, Ростов", combined, 4)
    ].join("\n\n");
  }
  return "";
}

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false }); }
  const cronSecret = process.env.CRON_SECRET;
  const expectedSecret = cronSecret ? createHash("sha256").update(cronSecret).digest("hex") : "";
  if (!expectedSecret || req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) return res.status(401).json({ ok: false });

  const update = req.body && typeof req.body === "object" ? req.body : {};
  const message = update.message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.type;
  const text = String(message?.text || "").trim();
  if (!chatId || chatType !== "private" || !text) return res.status(200).json({ ok: true, ignored: true });
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return res.status(503).json({ ok: false });

  const normalized = text.toLocaleLowerCase("ru").replace(/@[a-z0-9_]+/gi, "").trim();
  if (/^\/(?:start|help)(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId,
      "<b>Новостной бот готов.</b>\n\nКоманды:\n• «Музыка сегодня» — тяжёлая музыка\n• «Кино сегодня» — новости кино, премьеры и трейлеры\n• «Рок афиша Ростов» — рок-концерты Ростова-на-Дону\n• «Топ 10» — главные новости мира, России и Ростова\n• «Новости Ростова» — местные новости\n• «Всё» — общий дайджест\n• «Что посмотреть?» — персональные фильмы и сериал без просмотренных повторов\n• «Фильм на вечер» — 5 фильмов\n• «Посоветуй сериал» — 5 сериалов\n\nЕженедельный обзор тяжёлой музыки по пятницам остаётся включён.");
    return res.status(200).json({ ok: true });
  }

  let command = "";
  if (/^\/news(?:\s|$)/i.test(normalized) || /^(?:музыка сегодня|музыкальные новости сегодня|новости музыки|дай новости музыки)(?:[.!?\s]|$)/i.test(normalized)) command = "music";
  else if (/^(?:кино сегодня|новости кино|новинки кино|кино)(?:[.!?\s]|$)/i.test(normalized)) command = "cinema";
  else if (/^(?:рок афиша ростов|рок концерты ростов|афиша рок концертов|концерты ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rock";
  else if (/^(?:новости ростова|ростов сегодня|ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rostov";
  else if (/^(?:топ 10|топ10|главные новости|новости дня|топ)(?:[.!?\s]|$)/i.test(normalized)) command = "top";
  else if (/^(?:всё|все новости|полный дайджест|дайджест)(?:[.!?\s]|$)/i.test(normalized)) command = "all";
  else if (/^(?:\\/(?:recommend|what-to-watch)|что посмотреть|посоветуй фильм и сериал|рекомендации|рекомендации на вечер)(?:[.!?\s]|$)/i.test(normalized)) command = "recommend";
  else if (/^(?:\\/film|фильм на вечер|посоветуй фильм|подбери фильм|фильм)(?:[.!?\s]|$)/i.test(normalized)) command = "film";
  else if (/^(?:\\/series|посоветуй сериал|подбери сериал|сериал)(?:[.!?\s]|$)/i.test(normalized)) command = "series";

  if (!command) {
    await sendTelegram(botToken, chatId, "Не распознал команду. Напиши «Кино сегодня», «Рок афиша Ростов», «Топ 10», «Новости Ростова», «Музыка сегодня», «Что посмотреть?» или «Всё».");
    return res.status(200).json({ ok: true, unsupported: true });
  }
  try {
    const reply = await handleCommand(command);
    const sent = await sendTelegram(botToken, chatId, reply);
    return res.status(200).json({ ok: sent });
  } catch (error) {
    console.error("Telegram digest failed:", command, error?.name || "unknown");
    await sendTelegram(botToken, chatId, "Не удалось собрать этот раздел прямо сейчас. Попробуй повторить запрос немного позже.");
    return res.status(200).json({ ok: true });
  }
}
