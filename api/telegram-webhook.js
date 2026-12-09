const TELEGRAM_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "Музыка сегодня" }, { text: "Кино сегодня" }, { text: "Рок афиша Ростов" }],
    [{ text: "Топ 10" }, { text: "Новости Ростова" }, { text: "Всё" }],
    [{ text: "Что посмотреть?" }, { text: "Фильм на вечер" }, { text: "Посоветуй сериал" }],
    [{ text: "Подключить Spotify" }, { text: "Включи музыку" }, { text: "Мой музыкальный профиль" }],
    [{ text: "Персональные рекомендации" }, { text: "Ещё" }],
    [{ text: "Включи Gojira" }, { text: "Похожее на Gojira" }, { text: "Жанр progressive metal" }],
    [{ text: "Что играет сейчас" }, { text: "Пауза" }, { text: "Следующий трек" }],
    [{ text: "Громче" }, { text: "Тише" }]
  ],
  is_persistent: true,
  resize_keyboard: true,
  one_time_keyboard: false,
  input_field_placeholder: "Выбери команду или напиши свой запрос"
};

import { createHash } from "node:crypto";
import { get, put } from "@vercel/blob";
import { fetchDigestCategory } from "./_rss.js";
import { VIEWING_HISTORY, RECOMMENDATION_CATALOG } from "./_viewing-data.js";
import { handleSpotifyCommand } from "./_spotify.js";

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
    const payload = typeof message === "string" ? { text: message } : message;
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: TELEGRAM_REPLY_KEYBOARD, ...payload }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) { console.error("Telegram reply failed:", data?.description || response.status); return false; }
    return true;
  } finally { clearTimeout(timer); }
}
async function answerTelegramCallback(botToken, callbackQueryId, message) {
  try {
    await fetch("https://api.telegram.org/bot" + botToken + "/answerCallbackQuery", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text: message, show_alert: false })
    });
  } catch (error) {
    console.warn("Telegram callback acknowledgement failed:", error?.name || "Error");
  }
}
async function rememberTelegramAudio(chatId, audio) {
  const pathname = "music-trends/telegram-audio-chat-" + String(chatId) + ".json";
  let items = [];
  try {
    const blob = await get(pathname, { access: "private", useCache: false });
    if (blob) {
      const parsed = JSON.parse(await new Response(blob.stream).text());
      items = Array.isArray(parsed.items) ? parsed.items : [];
    }
  } catch (error) {
    console.warn("Telegram audio cache unavailable:", error?.name || "Error");
  }
  const fileId = String(audio.file_id || "");
  if (!fileId) return 0;
  const entry = {
    fileId,
    title: String(audio.title || audio.file_name || "").slice(0, 180),
    performer: String(audio.performer || "").slice(0, 120),
    fileName: String(audio.file_name || "").slice(0, 180),
    updatedAt: new Date().toISOString()
  };
  items = [entry, ...items.filter(item => item.fileId !== fileId)].slice(0, 100);
  await put(pathname, JSON.stringify({ items, updatedAt: new Date().toISOString() }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json"
  });
  return items.length;
}
async function recordMusicFeedback(chatId, trackId, vote) {
  const pathname = "music-recommendations/chat-" + String(chatId) + ".json";
  let state = { recentTrackIds: [], recentTrackKeys: [], feedback: {}, trackMeta: {} };
  try {
    const blob = await get(pathname, { access: "private", useCache: false });
    if (blob) state = { ...state, ...JSON.parse(await new Response(blob.stream).text()) };
  } catch (error) {
    console.warn("Could not load music feedback state:", error?.name || "Error");
  }
  const meta = state.trackMeta?.[trackId] || {};
  if (!meta.name) return { ok: false, message: "Не нашёл эту рекомендацию в истории." };
  state.feedback = state.feedback && typeof state.feedback === "object" ? state.feedback : {};
  state.feedback[trackId] = {
    vote,
    name: meta.name,
    artists: meta.artists || "",
    primaryArtist: meta.primaryArtist || "",
    updatedAt: new Date().toISOString()
  };
  await put(pathname, JSON.stringify(state), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json"
  });
  return { ok: true, message: vote === "like" ? "Учту: такие рекомендации тебе нравятся 👍" : "Понял. Буду реже предлагать похожее 👎" };
}
async function loadToday(category, limit = 80) {
  const items = await fetchDigestCategory(category, { timeoutMs: RSS_TIMEOUT_MS, maxAgeHours: 48, maxFutureHours: 2, limit });
  return onlyToday(items);
}
function normalizeTitle(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

async function loadRecommendationState(chatId) {
  const pathname = "recommendations/chat-" + String(chatId) + ".json";
  const blob = await get(pathname, { access: "private", useCache: false });
  if (!blob) return { recentIds: ["712745", "5121669"] };
  const raw = await new Response(blob.stream).text();
  const parsed = JSON.parse(raw);
  return { recentIds: Array.isArray(parsed.recentIds) ? parsed.recentIds.map(String) : [] };
}

async function saveRecommendationState(chatId, state) {
  const pathname = "recommendations/chat-" + String(chatId) + ".json";
  await put(pathname, JSON.stringify(state), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json"
  });
}

function getUnseenRecommendations() {
  const watchedImdbIds = new Set(VIEWING_HISTORY.map(item => item.imdbId).filter(Boolean));
  const watchedKinopoiskIds = new Set(VIEWING_HISTORY.map(item => String(item.kinopoiskId || "")).filter(Boolean));
  const watchedTitles = new Set(VIEWING_HISTORY.flatMap(item =>
    [normalizeTitle(item.title), normalizeTitle(item.originalTitle)]
  ).filter(Boolean));
  return RECOMMENDATION_CATALOG.filter(item =>
    (!item.id || !watchedImdbIds.has(item.id)) &&
    !watchedKinopoiskIds.has(String(item.kinopoiskId)) &&
    !watchedTitles.has(normalizeTitle(item.title)) &&
    !watchedTitles.has(normalizeTitle(item.originalTitle))
  );
}

async function getRecommendations(kind = "all", chatId) {
  const unseen = getUnseenRecommendations();
  const state = await loadRecommendationState(chatId);
  const recent = new Set(state.recentIds);
  const pick = (type, count) => {
    const pool = unseen.filter(item => item.type === type);
    return pool
      .filter(item => !recent.has(String(item.kinopoiskId)))
      .slice(0, count);
  };
  let items;
  if (kind === "film") items = pick("film", 5);
  else if (kind === "series") items = pick("series", 5);
  else {
    const films = pick("film", 4);
    const series = pick("series", 1);
    items = [...films, ...series];
    // Always return up to five suggestions when one category has fewer
    // fresh candidates; fill the remaining slots from the other category.
    if (items.length < 5) {
      const filmIds = new Set(films.map(item => String(item.kinopoiskId)));
      const seriesIds = new Set(series.map(item => String(item.kinopoiskId)));
      const extraFilms = unseen.filter(item => item.type === "film" &&
        !recent.has(String(item.kinopoiskId)) && !filmIds.has(String(item.kinopoiskId)));
      const extraSeries = unseen.filter(item => item.type === "series" &&
        !recent.has(String(item.kinopoiskId)) && !seriesIds.has(String(item.kinopoiskId)));
      const fill = films.length < 4 ? extraFilms : extraSeries;
      const alternate = films.length < 4 ? extraSeries : extraFilms;
      items.push(...fill.slice(0, 5 - items.length));
      if (items.length < 5) items.push(...alternate.slice(0, 5 - items.length));
    }
  }
  if (!items.length) return { items: [], unseenCount: unseen.length, remainingCount: unseen.filter(item => !recent.has(String(item.kinopoiskId))).length };
  const nextRecent = [...state.recentIds, ...items.map(item => String(item.kinopoiskId))];
  await saveRecommendationState(chatId, { recentIds: nextRecent, updatedAt: new Date().toISOString() });
  const nextRecentSet = new Set(nextRecent);
  return { items, unseenCount: unseen.length, remainingCount: unseen.filter(item => !nextRecentSet.has(String(item.kinopoiskId))).length };
}

async function renderRecommendations(kind = "all", chatId) {
  const result = await getRecommendations(kind, chatId);
  const items = result.items;
  if (!items.length) return result.unseenCount ? "Все непросмотренные варианты этого раздела уже были предложены. Чтобы получить новые без повторов, нужно расширить каталог." : "В каталоге не осталось непросмотренных вариантов. Добавь новые фильмы и сериалы в каталог.";
  const heading = kind === "film" ? "Фильмы на вечер" : kind === "series" ? "Сериалы для просмотра" : "Персональные рекомендации";
  return "<b>" + heading + "</b>\n" + VIEWING_HISTORY.length.toLocaleString("ru-RU") + " записей из истории исключено.\n" +
    "В каталоге ещё не предлагалось: " + result.remainingCount + " из " + result.unseenCount + " непросмотренных вариантов.\n\n" +
    items.map((item, index) => {
      const kpSection = item.type === "series" ? "series" : "film";
      const kpLink = "https://www.kinopoisk.ru/" + kpSection + "/" + item.kinopoiskId + "/";
      const imdbLink = item.id ? '\n<a href="https://www.imdb.com/title/' + escapeHtml(item.id) + '/">IMDb</a>' : "";
      return (index + 1) + ". <b>" + escapeHtml(item.title) + "</b> (" + item.year + ")\n" +
        "<i>" + escapeHtml(item.originalTitle) + "</i>\n" +
        "⭐ Кинопоиск: <b>" + Number(item.kpRating).toFixed(1) + "</b>\n" +
        escapeHtml(item.description) + "\n<b>Почему в подборке:</b> " + escapeHtml(item.why) +
        '\n<a href="' + kpLink + '">Карточка на Кинопоиске</a>' + imdbLink;
    }).join("\n\n");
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

async function handleCommand(command, chatId, originalText = "") {
  if (command === "spotify") return handleSpotifyCommand(originalText, chatId);
  if (command === "spotify-connect") {
    const authUrl = "https://alice-gemini-serper-template-3lmi.vercel.app/api/spotify/login";
    return '<b>Подключение Spotify</b>\nНажми ссылку ниже и разреши доступ. После авторизации скопируй Refresh Token со страницы и добавь его в Vercel как SPOTIFY_REFRESH_TOKEN. Не отправляй токен в Telegram.\n\n<a href="' + authUrl + '">Подключить Spotify</a>';
  }
  if (command === "recommend") return renderRecommendations("all", chatId);
  if (command === "film") return renderRecommendations("film", chatId);
  if (command === "series") return renderRecommendations("series", chatId);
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
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return res.status(503).json({ ok: false });

  const callback = update.callback_query;
  if (callback) {
    const callbackChatId = callback.message?.chat?.id;
    const callbackChatType = callback.message?.chat?.type;
    const match = String(callback.data || "").match(/^mf:(l|d):([A-Za-z0-9]+)$/);
    if (!callback.id || !callbackChatId || callbackChatType !== "private" || !match) {
      await answerTelegramCallback(botToken, callback.id, "Не удалось распознать оценку.");
      return res.status(200).json({ ok: true, ignored: true });
    }
    try {
      const result = await recordMusicFeedback(callbackChatId, match[2], match[1] === "l" ? "like" : "dislike");
      await answerTelegramCallback(botToken, callback.id, result.message);
      return res.status(200).json({ ok: result.ok });
    } catch (error) {
      console.error("Music feedback save failed:", error?.name || "Error");
      await answerTelegramCallback(botToken, callback.id, "Не удалось сохранить оценку. Попробуй ещё раз.");
      return res.status(200).json({ ok: true });
    }
  }

  const message = update.message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.type;
  if (!chatId || chatType !== "private") return res.status(200).json({ ok: true, ignored: true });
  const incomingAudio = message.audio || (
    message.document && String(message.document.mime_type || "").startsWith("audio/")
      ? message.document : null
  );
  if (incomingAudio) {
    try {
      const count = await rememberTelegramAudio(chatId, incomingAudio);
      await sendTelegram(botToken, chatId, "Сохранил аудиозапись для музыкального радара. Если этот трек попадёт в будущую подборку, попробую приложить его прямо к сообщению.");
      return res.status(200).json({ ok: true, audioSaved: true, cached: count });
    } catch (error) {
      console.error("Telegram audio caching failed:", error?.name || "Error");
      await sendTelegram(botToken, chatId, "Не удалось сохранить аудиозапись для будущих подборок.");
      return res.status(200).json({ ok: true, audioSaved: false });
    }
  }
  const text = String(message?.text || "").trim();
  if (!text) return res.status(200).json({ ok: true, ignored: true });

  const normalized = text.toLocaleLowerCase("ru").replace(/@[a-z0-9_]+/gi, "").trim();
  if (/^\/(?:start|help)(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId,
      "<b>Новостной бот готов.</b>\n\nКоманды:\n• «Музыка сегодня» — тяжёлая музыка\n• «Кино сегодня» — новости кино, премьеры и трейлеры\n• «Рок афиша Ростов» — рок-концерты Ростова-на-Дону\n• «Топ 10» — главные новости мира, России и Ростова\n• «Новости Ростова» — местные новости\n• «Всё» — общий дайджест\n• «Что посмотреть?» — персональные фильмы и сериал без просмотренных повторов\n• «Фильм на вечер» — 5 фильмов\n• «Посоветуй сериал» — 5 сериалов\n• «Подключить Spotify» — связать музыкальный аккаунт\n• «Включи музыку», «включи Gojira», «пауза», «следующий трек» — управление Spotify\n• «Мой музыкальный профиль» — анализ вкуса и истории\n• «Персональные рекомендации», «Ещё», «Похожее на Gojira», «Жанр progressive metal» — поиск музыки\n• «Что играет сейчас», «громче», «тише» — статус и громкость Spotify\n\nЕжедневный музыкальный радар приходит около 07:00 МСК. Можешь отправлять боту аудиотреки: если они совпадут с будущими находками, бот приложит сохранённое аудио.\nЕженедельный обзор тяжёлой музыки по пятницам остаётся включён.");
    return res.status(200).json({ ok: true });
  }

  let command = "";
  if (/^\/news(?:\s|$)/i.test(normalized) || /^(?:музыка сегодня|музыкальные новости сегодня|новости музыки|дай новости музыки)(?:[.!?\s]|$)/i.test(normalized)) command = "music";
  else if (/^(?:кино сегодня|новости кино|новинки кино|кино)(?:[.!?\s]|$)/i.test(normalized)) command = "cinema";
  else if (/^(?:рок афиша ростов|рок концерты ростов|афиша рок концертов|концерты ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rock";
  else if (/^(?:новости ростова|ростов сегодня|ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rostov";
  else if (/^(?:топ 10|топ10|главные новости|новости дня|топ)(?:[.!?\s]|$)/i.test(normalized)) command = "top";
  else if (/^(?:всё|все новости|полный дайджест|дайджест)(?:[.!?\s]|$)/i.test(normalized)) command = "all";
  else if (/^(?:\/(?:recommend|what-to-watch)|что посмотреть|посоветуй фильм и сериал|рекомендации|рекомендации на вечер)(?:[.!?\s]|$)/i.test(normalized)) command = "recommend";
  else if (/^(?:\/film|фильм на вечер|посоветуй фильм|подбери фильм|фильм)(?:[.!?\s]|$)/i.test(normalized)) command = "film";
  else if (/^(?:подключить spotify|spotify подключить|\/spotify)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify-connect";
  else if (/^(?:\\/(?:music_profile|music_recommend)|\\/(?:similar|genre)(?:\\s|$)|мой музыкальный профиль|мой музыкальный вкус|музыкальный профиль|анализ музыки|spotify профиль|персональные рекомендации|подбери мне музыку|посоветуй музыку|что мне послушать|ещё|еще|ещё рекомендации|еще рекомендации|ещё музыку|еще музыку|другие варианты|следующую подборку)(?:[.!?\\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:(?:похожее на|похоже на|музыка похожая на|найди похожее на|в стиле|жанр|подборка по жанру|музыка для настроения|настроение)\\s+.+)$/i.test(normalized)) command = "spotify";
  else if (/^(?:включи|запусти|поставь|проиграй)\\s+.+$/i.test(normalized) || /^(?:включи музыку|запусти музыку|проиграй музыку|пауза|останови|поставь на паузу|продолжи|возобнови|следующий трек|переключи трек|предыдущий трек|перемешай|включи перемешивание|что играет сейчас|громче|тише|громкость|звук|включи плейлист|мой плейлист|мои плейлисты|любимые треки|мои любимые|включи любимые|найди плейлист|поищи плейлист|подбери плейлист)(?:[.!?\\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:\/series|посоветуй сериал|подбери сериал|сериал)(?:[.!?\s]|$)/i.test(normalized)) command = "series";

  if (!command) {
    await sendTelegram(botToken, chatId, "Не распознал команду. Напиши «Кино сегодня», «Рок афиша Ростов», «Топ 10», «Новости Ростова», «Музыка сегодня», «Что посмотреть?» или «Всё».");
    return res.status(200).json({ ok: true, unsupported: true });
  }
  try {
    const reply = await handleCommand(command, chatId, text);
    const sent = await sendTelegram(botToken, chatId, reply);
    return res.status(200).json({ ok: sent });
  } catch (error) {
    console.error("Telegram digest failed:", command, error?.name || "unknown");
    await sendTelegram(botToken, chatId, "Не удалось собрать этот раздел прямо сейчас. Попробуй повторить запрос немного позже.");
    return res.status(200).json({ ok: true });
  }
}
