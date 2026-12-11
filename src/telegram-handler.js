import { deleteObject, getJson, putJson } from "./d1-store.js";
import { handleSpotifyCommand } from "./spotify-handler.js";
import { extractOzonQuery, isOzonShoppingIntent, searchOzonProducts } from "./ozon-search.js";
import { compareMarketplacePrices, extractCompareQuery, isMarketplaceCompareIntent, listSavedCoupons, renderSavedCoupons, saveCouponMessage } from "./marketplace-compare.js";
import { sendPendingOzonNotifications } from "./ozon-email.js";
import { fetchDigestCategory } from "../api/_rss.js";
import { VIEWING_HISTORY, RECOMMENDATION_CATALOG } from "../api/_viewing-data.js";
import { scoreCinemaCandidate, explainCinemaCandidate, isCinemaCandidateEligible } from "./recommendation-scoring.js";
import { attachKinopoiskMetadata } from "./kinopoisk-lookup.js";
import { attachYoutubeCinemaContext } from "./youtube-cinema.js";
import { addUserPreference, createProfileLinkCode, ensureUserProfile, findUserProfile, getUserProfile, listUserProfileEvents, parsePreferenceUtterance, recordProfileEvent, removeUserPreferences, summarizeUserProfile } from "./user-profile.js";

const TIME_ZONE = "Europe/Moscow";
const RSS_TIMEOUT_MS = 8500;
const TELEGRAM_TIMEOUT_MS = 8000;
const MAX_ITEMS = 10;

const COMMAND_MENU_SECTIONS = {
  home: {
    title: "Главное меню",
    intro: "Выбери основной раздел. Внутри — конкретные команды и функции.",
    rows: [
      [{ text: "📰 Новости", callback_data: "mm:news" }, { text: "🎸 Музыка", callback_data: "mm:music" }],
      [{ text: "🎬 Кино", callback_data: "mm:cinema" }, { text: "🛒 Покупки", callback_data: "mm:shop" }],
      [{ text: "👤 Мой профиль", callback_data: "mm:profile" }, { text: "⚙️ Настройки и помощь", callback_data: "mm:settings" }]
    ]
  },
  news: {
    title: "📰 Новости",
    intro: "Выбери, что посмотреть в новостной ленте.",
    rows: [
      [{ text: "Главные новости", callback_data: "mm:run:news" }, { text: "Топ-10 дня", callback_data: "mm:run:top" }],
      [{ text: "Ростов и область", callback_data: "mm:run:rostov" }, { text: "Рок-афиша Ростова", callback_data: "mm:run:rock" }],
      [{ text: "Новости тяжёлой музыки", callback_data: "mm:run:music_today" }, { text: "Новости кино", callback_data: "mm:run:cinema_today" }],
      [{ text: "↩️ Все разделы", callback_data: "mm:home" }]
    ]
  },
  music: {
    title: "🎸 Музыка",
    intro: "Новости, персональные рекомендации и управление музыкальным профилем.",
    rows: [
      [{ text: "Музыкальные новости", callback_data: "mm:run:music_today" }, { text: "Рекомендации", callback_data: "mm:run:music_recommend" }],
      [{ text: "Мой музыкальный профиль", callback_data: "mm:run:music_profile" }, { text: "Каталог и аналитика", callback_data: "mm:run:music_catalog" }],
      [{ text: "Русская тяжёлая сцена", callback_data: "mm:run:music_ru" }, { text: "Зарубежная сцена", callback_data: "mm:run:music_foreign" }],
      [{ text: "Похожая музыка", callback_data: "mm:run:similar" }, { text: "Знакомые исполнители", callback_data: "mm:run:familiar" }],
      [{ text: "Расширить жанры", callback_data: "mm:run:expand" }, { text: "Синхр. Яндекс Музыки", callback_data: "mm:run:yandex_sync" }],
      [{ text: "Подключить Spotify", callback_data: "mm:run:spotify_connect" }],
      [{ text: "↩️ Все разделы", callback_data: "mm:home" }]
    ]
  },
  cinema: {
    title: "🎬 Кино",
    intro: "Подборки учитывают просмотренное и твои предпочтения. Можно отдельно выбрать фильмы или сериалы.",
    rows: [
      [{ text: "Подобрать фильмы", callback_data: "mm:run:film" }, { text: "Подобрать сериалы", callback_data: "mm:run:series" }],
      [{ text: "Фильмы и сериалы", callback_data: "mm:run:recommend" }, { text: "Новости кино", callback_data: "mm:run:cinema_today" }],
      [{ text: "↩️ Все разделы", callback_data: "mm:home" }]
    ]
  },
  shop: {
    title: "🛒 Покупки",
    intro: "Поиск товаров, сравнение предложений и сохранённые промокоды.",
    rows: [
      [{ text: "Найти товар на Ozon", callback_data: "mm:run:products" }],
      [{ text: "Сравнить Ozon и Маркет", callback_data: "mm:run:compare" }, { text: "Мои купоны", callback_data: "mm:run:coupons" }],
      [{ text: "↩️ Все разделы", callback_data: "mm:home" }]
    ]
  },
  profile: {
    title: "👤 Мой профиль",
    intro: "Общие предпочтения ассистента. Профиль используется в Telegram и после привязки — в навыке Алисы.",
    rows: [
      [{ text: "Посмотреть мой профиль", callback_data: "mm:run:profile" }],
      [{ text: "Связать Telegram и Алису", callback_data: "mm:run:link_alice" }],
      [{ text: "Забыть мои предпочтения", callback_data: "mm:run:forget" }],
      [{ text: "↩️ Все разделы", callback_data: "mm:home" }]
    ]
  },
  settings: {
    title: "⚙️ Настройки и помощь",
    intro: "Ежедневный дайджест — около 07:00, музыкальный обзор по пятницам — около 19:00 (время Москвы). Здесь собраны общие действия и переход к справке.",
    rows: [
      [{ text: "Полный дайджест", callback_data: "mm:run:digest" }],
      [{ text: "Показать главное меню", callback_data: "mm:home" }]
    ]
  }
};

const COMMAND_MENU_ACTIONS = {
  news: { command: "news", text: "/news" },
  top: { command: "top", text: "/top10" },
  rostov: { command: "rostov", text: "/rostov" },
  rock: { command: "rock", text: "/rock_rostov" },
  music_today: { command: "music", text: "/music_today" },
  cinema_today: { command: "cinema", text: "/cinema_today" },
  music_recommend: { command: "spotify", text: "/music_recommend" },
  music_profile: { command: "spotify", text: "/music_profile" },
  music_catalog: { command: "spotify", text: "/music_catalog" },
  music_ru: { command: "spotify", text: "/music_ru" },
  music_foreign: { command: "spotify", text: "/music_foreign" },
  similar: { command: "spotify", text: "/similar" },
  familiar: { command: "spotify", text: "/familiar" },
  expand: { command: "spotify", text: "/expand" },
  yandex_sync: { command: "spotify", text: "/yandex_sync" },
  spotify_connect: { command: "spotify-connect", text: "/spotify_connect" },
  film: { command: "film", text: "/film" },
  series: { command: "series", text: "/series" },
  recommend: { command: "recommend", text: "/recommend" },
  products: { command: "ozon", text: "/products" },
  compare: { command: "compare", text: "/compare" },
  coupons: { command: "coupons", text: "/coupons" },
  digest: { command: "all", text: "/digest" },
  profile: { command: "profile", text: "/profile" },
  link_alice: { command: "link_alice", text: "/link_alice" },
  forget: { command: "forget", text: "/forget" }
};

function renderCommandMenu(sectionKey = "home") {
  const section = COMMAND_MENU_SECTIONS[sectionKey] || COMMAND_MENU_SECTIONS.home;
  return {
    text: "<b>" + section.title + "</b>\n" + section.intro,
    reply_markup: { inline_keyboard: section.rows }
  };
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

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

const ROSTOV_REGION_PATTERN = /ростов|дончан|донск|таганрог|шахт(?:ы|ах|инск|инске|инска)|новочеркас|волгодон|батайск|азов(?:е|а)?|аксай|новошахтин|сальск|миллеров|каменск-шахтин|белая калитва|морозовск|зерноград|неклинов|усть-донец|чертков|шолохов|верхнедон|красный сулин/iu;
const MAJOR_NATIONAL_PATTERN = /президент|правительств|госдум|государственн(?:ая|ой) дума|кремл|центральн(?:ый|ого) банк|\bцб\b|бензин|нефт|тариф|налог|пенси(?:я|и|й|ями|ях)|социальн(?:ые|ых) выплат|инфляц|ключев(?:ая|ую) ставк|федеральн(?:ый|ого) закон|орви|грипп|здравоохран/iu;
const OTHER_REGION_PATTERN = /ураль|екатеринбург|краснояр|москв|петербург|волгоград|кубан|сибир|примор|нижегород|казан|новосибир|челябин|омск|перм|самар|воронеж/iu;

export function isRostovRegionNews(item) {
  const title = String(item.title || "");
  const snippet = String(item.snippet || "");
  // A passing mention (for example, an actor's birthplace) must not turn a
  // national story into local news. A place in the headline is strong evidence;
  // a place mentioned only in the snippet needs a local event/current-affairs cue.
  if (ROSTOV_REGION_PATTERN.test(title)) return true;
  const hasLocalPlace = ROSTOV_REGION_PATTERN.test(snippet);
  const hasLocalEventContext = /(?:открыл|закрыл|постро|ремонт|убрал|перекрыл|отключ|авари|дтп|пожар|взрыв|затоп|подтоп|снег|дожд|погода|транспорт|дорог|коммунал|водоканал|трамва|автобус|троллейбус|благоустрой|набережн|концерт|фестивал|выстав|матч|фк\s+ростов|ростов\s+арен)/iu.test(snippet);
  return hasLocalPlace && hasLocalEventContext;
}
function rostovNewsScore(item) {
  const title = String(item.title || "");
  const snippet = String(item.snippet || "");
  return (ROSTOV_REGION_PATTERN.test(title) ? 5 : 0) +
    (ROSTOV_REGION_PATTERN.test(snippet) ? 2 : 0) +
    (/ростов|таганрог|шахт|новочеркас|волгодон|батайск|азов|аксай/iu.test(title) ? 2 : 0);
}
function isMajorNationalNews(item) {
  const text = String(item.title || "") + " " + String(item.snippet || "");
  return MAJOR_NATIONAL_PATTERN.test(text) && !OTHER_REGION_PATTERN.test(text);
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
  if (!items.length) return "В подключённых источниках пока нет подтверждённых публикаций за последние 48 часов.";
  return items.slice(0, limit).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const source = escapeHtml(item.source || "Источник");
    const link = /^https?:\/\//i.test(String(item.link || "")) ? String(item.link) : "";
    const time = item.date ? new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(new Date(item.date)) : "";
    const fallbackDate = item.recentFallback && item.date ? " · " + new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, day: "numeric", month: "short" }).format(new Date(item.date)) : "";
    return (index + 1) + ". <b>" + title + "</b>" + (time ? " · " + time + fallbackDate : "") + "\n" + source + (link ? '\n<a href="' + escapeHtml(link) + '">Открыть источник</a>' : "");
  }).join("\n\n");
}
function renderNewsDetails(items) {
  let previousGroup = "";
  return items.map((item, index) => {
    const group = String(item.newsGroup || "");
    const groupHeading = group && group !== previousGroup ? (previousGroup ? "\n\n" : "") + "<b>" + escapeHtml(group) + "</b>\n" : "";
    if (group) previousGroup = group;
    const snippet = escapeHtml(String(item.snippet || "Краткое содержание пока недоступно.").slice(0, 140));
    const source = escapeHtml(item.source || "Источник");
    const link = /^https?:\/\//i.test(String(item.link || "")) ? String(item.link) : "";
    return groupHeading + (index + 1) + ". <b>" + escapeHtml(item.title || "Без заголовка") + "</b>\n" +
      snippet + "\nИсточник: " + source + (link ? '\n<a href="' + escapeHtml(link) + '">Читать источник</a>' : "");
  }).join("\n\n");
}
function newsReply(title, items, limit = MAX_ITEMS) {
  const selected = items.slice(0, limit);
  if (!selected.length) return "<b>" + escapeHtml(title) + "</b>\nНет подтверждённых публикаций за выбранный период.";
  return "<b>" + escapeHtml(title) + "</b>\n\n" + renderNewsDetails(selected);
}
function section(title, items, limit = MAX_ITEMS) {
  return "<b>" + title + "</b>\n" + renderItems(items, limit);
}
async function sendTelegramDetailed(botToken, chatId, message) {
  const payload = typeof message === "string" ? { text: message } : message;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
    try {
      const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true, ...payload }),
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok !== true) {
        console.error("Telegram reply failed:", data?.description || response.status);
        return null;
      }
      return data.result || null;
    } catch (error) {
      console.error("Telegram reply transport failed:", error?.name || "Error");
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 250));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
async function sendTelegram(botToken, chatId, message) {
  return Boolean(await sendTelegramDetailed(botToken, chatId, message));
}
async function editNewsMessage(botToken, chatId, messageId, text, replyMarkup) {
  const response = await fetch("https://api.telegram.org/bot" + botToken + "/editMessageText", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: replyMarkup })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true) throw new Error(data?.description || "Telegram message edit failed");
  return true;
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
async function isTelegramOwner(env, chatId, userId) {
  let configured = String(env.TELEGRAM_ADMIN_USER_ID || env.TELEGRAM_CHAT_ID || "").trim();
  if (!configured && env.DB) {
    try { configured = String(await getJson(env.DB, "ozon:telegram-chat-id", "") || "").trim(); } catch {}
  }
  return /^-?\d+$/.test(configured) &&
    configured === String(chatId || "") &&
    configured === String(userId || "");
}

async function readTelegramApi(botToken, method) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/" + method, {
      method: "GET",
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      throw new Error(data?.description || ("Telegram " + method + " HTTP " + response.status));
    }
    return data.result || {};
  } finally {
    clearTimeout(timer);
  }
}

async function runTelegramSelfTest(botToken, chatId, env) {
  const checks = [];
  let botName = "не определён";
  try {
    const me = await readTelegramApi(botToken, "getMe");
    botName = me.username ? "@" + me.username : String(me.first_name || "бот");
    checks.push({ label: "Telegram Bot API", ok: Boolean(me.id), detail: botName });
  } catch (error) {
    checks.push({ label: "Telegram Bot API", ok: false, detail: error?.name === "AbortError" ? "тайм-аут" : "ошибка авторизации/API" });
  }

  try {
    const webhook = await readTelegramApi(botToken, "getWebhookInfo");
    let matchesProduction = false;
    try {
      const url = new URL(String(webhook.url || ""));
      matchesProduction = url.hostname === "personal-assistant.b0r0vlev33.workers.dev" &&
        url.pathname === "/api/telegram-webhook";
    } catch {}
    checks.push({
      label: "Production webhook",
      ok: matchesProduction,
      detail: matchesProduction
        ? "подключён к текущему Cloudflare Worker"
        : webhook.url ? "адрес отличается от ожидаемого production webhook" : "webhook не установлен",
      pending: Number(webhook.pending_update_count || 0),
      lastError: webhook.last_error_message ? String(webhook.last_error_message).slice(0, 120) : ""
    });
  } catch (error) {
    checks.push({ label: "Production webhook", ok: false, detail: error?.name === "AbortError" ? "тайм-аут" : "не удалось прочитать состояние" });
  }

  try {
    const result = env.DB ? await env.DB.prepare("SELECT 1 AS ok").first() : null;
    checks.push({ label: "D1 database", ok: result?.ok === 1, detail: result?.ok === 1 ? "чтение доступно" : "нет соединения" });
  } catch {
    checks.push({ label: "D1 database", ok: false, detail: "ошибка чтения" });
  }

  const expectedSections = ["home", "news", "music", "cinema", "shop", "profile", "settings"];
  const sectionKeys = Object.keys(COMMAND_MENU_SECTIONS);
  const sectionsOk = expectedSections.every(key =>
    Boolean(COMMAND_MENU_SECTIONS[key]) &&
    Array.isArray(COMMAND_MENU_SECTIONS[key].rows) &&
    COMMAND_MENU_SECTIONS[key].rows.length > 0
  ) && sectionKeys.length === expectedSections.length;
  checks.push({
    label: "Menu sections",
    ok: sectionsOk,
    detail: sectionsOk ? "главный экран и все 6 подразделов имеют кнопки" : "отсутствует раздел или список кнопок"
  });

  const menuCallbacks = Object.values(COMMAND_MENU_SECTIONS)
    .flatMap(section => section.rows.flat())
    .map(button => String(button?.callback_data || ""));
  const invalidCallbacks = menuCallbacks.filter(data => {
    const sectionMatch = data.match(/^mm:(home|news|music|cinema|shop|profile|settings)$/);
    if (sectionMatch) return !COMMAND_MENU_SECTIONS[sectionMatch[1]];
    const actionMatch = data.match(/^mm:run:([a-z_]+)$/);
    return !actionMatch || !COMMAND_MENU_ACTIONS[actionMatch[1]];
  });
  const actionKeys = Object.keys(COMMAND_MENU_ACTIONS);
  const callbacksMatchActions = actionKeys.every(key => menuCallbacks.includes("mm:run:" + key));
  const callbacksOk = menuCallbacks.length > 0 && invalidCallbacks.length === 0 && callbacksMatchActions;
  checks.push({
    label: "Menu buttons",
    ok: callbacksOk,
    detail: callbacksOk
      ? menuCallbacks.length + " кнопок проверены; все действия имеют маршруты"
      : "неверные callback: " + invalidCallbacks.length + "; проверь сопоставление кнопок"
  });

  const supportedHandlers = new Set([
    "news", "top", "rostov", "rock", "music", "cinema", "spotify",
    "spotify-connect", "film", "series", "recommend", "ozon", "compare",
    "coupons", "all", "profile", "link_alice", "forget"
  ]);
  const unmappedHandlers = actionKeys.filter(key => !supportedHandlers.has(COMMAND_MENU_ACTIONS[key]?.command));
  const handlersOk = actionKeys.length > 0 && unmappedHandlers.length === 0;
  checks.push({
    label: "Command handlers",
    ok: handlersOk,
    detail: handlersOk
      ? actionKeys.length + " команд сопоставлены с поддерживаемыми обработчиками"
      : "команды без обработчика: " + unmappedHandlers.join(", ")
  });

  const passed = checks.filter(check => check.ok).length;
  const lines = checks.map(check =>
    (check.ok ? "✅ " : "❌ ") + "<b>" + escapeHtml(check.label) + "</b> — " + escapeHtml(check.detail) +
    (check.pending ? " · ожидают обновления: " + check.pending : "") +
    (check.lastError ? "\nПоследняя ошибка: " + escapeHtml(check.lastError) : "")
  );
  const message = {
    text: "<b>Полная самопроверка " + escapeHtml(botName) + "</b>\n" +
      "Результат: <b>" + passed + " из " + checks.length + "</b> проверок пройдено.\n\n" +
      lines.join("\n") +
      "\n\nПроверены маршруты, а не запуск команд с побочными эффектами: профиль, предпочтения и история не изменялись.\n" +
      "Нажми кнопку, чтобы отдельно проверить доставку нажатий inline-клавиатуры.",
    reply_markup: {
      inline_keyboard: [[{ text: "Проверить кнопку", callback_data: "st:ping" }]]
    }
  };
  const sent = await sendTelegramDetailed(botToken, chatId, message);
  return Boolean(sent);
}
export async function triggerTelegramSelfTest(env = {}) {
  const botToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  let chatId = String(env.TELEGRAM_CHAT_ID || "").trim();
  if (!/^-?\d+$/.test(chatId) && env.DB) {
    try { chatId = String(await getJson(env.DB, "ozon:telegram-chat-id", "") || "").trim(); } catch {}
  }
  if (!botToken || !/^-?\d+$/.test(chatId)) {
    return { ok: false, error: "telegram_destination_unavailable" };
  }
  const runtimeEnv = { ...env, TELEGRAM_CHAT_ID: chatId };
  const sent = await runTelegramSelfTest(botToken, chatId, runtimeEnv);
  return { ok: sent, sent };
}

async function rememberTelegramAudio(chatId, audio, db) {
  const pathname = "music-trends/telegram-audio-chat-" + String(chatId) + ".json";
  let items = [];
  try {
    const parsed = await getJson(db, pathname, { items: [] });
    items = Array.isArray(parsed?.items) ? parsed.items : [];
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
  await putJson(db, pathname, { items, updatedAt: new Date().toISOString() });
  return items.length;
}
export async function recordMusicFeedback(chatId, trackId, vote, db, userId = chatId, platform = "telegram") {
  const sharedProfile = await findUserProfile(db, platform, userId).catch(() => null);
  const stateKey = sharedProfile?.id || String(chatId);
  const pathname = "music-recommendations/chat-" + String(stateKey) + ".json";
  let state = { recentTrackIds: [], recentTrackKeys: [], feedback: {}, trackMeta: {} };
  try {
    state = { ...state, ...(await getJson(db, pathname, {}) || {}) };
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
    genres: Array.isArray(meta.genres) ? meta.genres : [],
    updatedAt: new Date().toISOString()
  };
  await putJson(db, pathname, state);
  if (platform !== "alice" || sharedProfile) {
    try {
      await recordProfileEvent(db, platform, userId, "music_feedback", {
        category: "music", vote, track: meta.name, artists: meta.artists || "", primaryArtist: meta.primaryArtist || "",
        genres: Array.isArray(meta.genres) ? meta.genres : []
      });
      const artist = String(meta.primaryArtist || "").trim();
      if (artist) {
        const artistKey = artist.toLocaleLowerCase("ru");
        const dislikedTracks = new Set(Object.values(state.feedback)
          .filter(item => item?.vote === "dislike" && String(item.primaryArtist || "").toLocaleLowerCase("ru") === artistKey)
          .map(item => String(item.name || "").toLocaleLowerCase("ru").trim())
          .filter(Boolean));
        const repeatedDislike = dislikedTracks.size >= 2;
        if (vote === "like" || repeatedDislike) {
          await addUserPreference(db, platform, userId, {
            category: "music", sentiment: vote === "like" ? "like" : "avoid",
            text: "Исполнитель: " + artist, source: "music_feedback"
          });
        }
      }
      const genres = [...new Set((Array.isArray(meta.genres) ? meta.genres : []).map(value => String(value || "").trim()).filter(Boolean))];
      for (const genre of genres) {
        const genreKey = genre.toLocaleLowerCase("ru");
        const dislikedGenreTracks = new Set(Object.values(state.feedback)
          .filter(item => item?.vote === "dislike" && (item.genres || []).some(value => String(value || "").toLocaleLowerCase("ru") === genreKey))
          .map(item => String(item.name || "").toLocaleLowerCase("ru").trim())
          .filter(Boolean));
        if (vote === "like" || dislikedGenreTracks.size >= 2) {
          await addUserPreference(db, platform, userId, {
            category: "music",
            sentiment: vote === "like" ? "like" : "avoid",
            text: "Жанр: " + genre,
            source: "music_feedback"
          });
        }
      }
    } catch (error) {
      console.warn("Shared music profile update failed:", error?.name || "Error");
    }
  }
  return { ok: true, message: vote === "like" ? "Учту: такие рекомендации тебе нравятся 👍" : "Понял. Буду реже предлагать похожее 👎" };
}
async function loadToday(category, limit = 80) {
  const items = await fetchDigestCategory(category, { timeoutMs: RSS_TIMEOUT_MS, maxAgeHours: 72, maxFutureHours: 2, limit });
  const today = onlyToday(items);
  if (today.length) return today;
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  return items
    .filter(item => Date.parse(item.date) >= cutoff && Date.parse(item.date) <= Date.now() + 2 * 60 * 60 * 1000)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .map(item => ({ ...item, recentFallback: true }));
}

export async function getTodayNewsSnapshot() {
  const [worldFeed, russiaFeed, rostovFeed] = await Promise.all([
    loadToday("world", 80),
    loadToday("russia", 100),
    loadToday("rostov", 120)
  ]);
  const seen = new Set();
  const selectUnique = (items, limit, maxPerSource = 2) => {
    const selected = [];
    const localSeen = new Set();
    const sourceCounts = new Map();
    const add = (item, enforceSourceLimit) => {
      const key = normalizeTitle(item.title);
      if (!key || seen.has(key) || localSeen.has(key)) return false;
      const source = String(item.source || "Источник");
      const count = sourceCounts.get(source) || 0;
      if (enforceSourceLimit && count >= maxPerSource) return false;
      selected.push(item);
      localSeen.add(key);
      seen.add(key);
      sourceCounts.set(source, count + 1);
      return true;
    };
    for (const item of items) {
      if (selected.length >= limit) break;
      add(item, true);
    }
    // If only one source has fresh items, fill the remaining slots rather than returning an artificially short digest.
    if (selected.length < limit) {
      for (const item of items) {
        if (selected.length >= limit) break;
        add(item, false);
      }
    }
    return selected;
  };
  // Local stories can also arrive through national/world RSS feeds when the dedicated Rostov feeds are unavailable.
  const localCandidates = [...rostovFeed, ...russiaFeed, ...worldFeed]
    .filter(isRostovRegionNews)
    .sort((a, b) => rostovNewsScore(b) - rostovNewsScore(a) || Date.parse(b.date) - Date.parse(a.date));
  const local = selectUnique(localCandidates, 4, 2);
  const nationalCandidates = [
    ...russiaFeed.filter(isMajorNationalNews),
    ...russiaFeed.filter(item => !isMajorNationalNews(item) && !isRostovRegionNews(item))
  ].sort((a, b) =>
    Number(isMajorNationalNews(b)) - Number(isMajorNationalNews(a)) || Date.parse(b.date) - Date.parse(a.date)
  );
  // Reallocate unused local slots to Russia, then World, so the digest can still reach ten distinct headlines.
  const nationalLimit = Math.min(7, 3 + (4 - local.length));
  const national = selectUnique(nationalCandidates, nationalLimit, 2);
  const worldLimit = Math.max(0, 10 - local.length - national.length);
  const world = selectUnique(worldFeed
    .filter(item => !isRostovRegionNews(item) && !isMajorNationalNews(item))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)), worldLimit, 2);
  const items = [
    ...local.map(item => ({ ...item, newsGroup: "Ростов и Ростовская область" })),
    ...national.map(item => ({ ...item, newsGroup: "Россия" })),
    ...world.map(item => ({ ...item, newsGroup: "Мир" }))
  ].slice(0, 10);
  const sources = feed => [...new Set(feed.map(item => String(item.source || "")).filter(Boolean))].sort();
  const selectedSources = group => [...new Set(group.map(item => String(item.source || "")).filter(Boolean))].sort();
  return {
    date: todayLabel(),
    groups: { rostov: local.length, russia: national.length, world: world.length },
    currentDayCount: items.filter(item => !item.recentFallback).length,
    recentFallbackCount: items.filter(item => item.recentFallback).length,
    sourceCount: new Set(items.map(item => item.source).filter(Boolean)).size,
    availableItemCounts: { rostov: rostovFeed.length, russia: russiaFeed.length, world: worldFeed.length },
    availableSourceCounts: { rostov: sources(rostovFeed).length, russia: sources(russiaFeed).length, world: sources(worldFeed).length },
    sourceAvailability: { rostov: sources(rostovFeed), russia: sources(russiaFeed), world: sources(worldFeed) },
    selectedSourceCounts: { rostov: selectedSources(local).length, russia: selectedSources(national).length, world: selectedSources(world).length },
    items
  };
}
function normalizeTitle(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

async function loadRecommendationState(chatId, db) {
  const pathname = "recommendations/chat-" + String(chatId) + ".json";
  const parsed = await getJson(db, pathname, null);
  if (!parsed) return { recentIds: ["712745", "5121669"], recentTitleKeys: [], watchedKeys: [], dislikedKeys: [], recommendationMeta: {} };
  return {
    recentIds: Array.isArray(parsed.recentIds) ? parsed.recentIds.map(String) : [],
    recentTitleKeys: Array.isArray(parsed.recentTitleKeys) ? parsed.recentTitleKeys.map(String) : [],
    watchedKeys: Array.isArray(parsed.watchedKeys) ? parsed.watchedKeys.map(String) : [],
    dislikedKeys: Array.isArray(parsed.dislikedKeys) ? parsed.dislikedKeys.map(String) : [],
    recommendationMeta: parsed.recommendationMeta && typeof parsed.recommendationMeta === "object" ? parsed.recommendationMeta : {},
    tmdbQueueFilm: Array.isArray(parsed.tmdbQueueFilm) ? parsed.tmdbQueueFilm : [],
    tmdbQueueSeries: Array.isArray(parsed.tmdbQueueSeries) ? parsed.tmdbQueueSeries : [],
    tmdbNextPageFilm: Math.max(1, Number(parsed.tmdbNextPageFilm) || 1),
    tmdbNextPageSeries: Math.max(1, Number(parsed.tmdbNextPageSeries) || 1),
    tmdbTotalPagesFilm: Math.max(1, Number(parsed.tmdbTotalPagesFilm) || 500),
    tmdbTotalPagesSeries: Math.max(1, Number(parsed.tmdbTotalPagesSeries) || 500),
    tmdbLaneCursorFilm: parsed.tmdbLaneCursorFilm && typeof parsed.tmdbLaneCursorFilm === "object"
      ? parsed.tmdbLaneCursorFilm
      : { core: { page: Math.max(1, Number(parsed.tmdbNextPageFilm) || 1), totalPages: Math.max(1, Number(parsed.tmdbTotalPagesFilm) || 500) } },
    tmdbLaneCursorSeries: parsed.tmdbLaneCursorSeries && typeof parsed.tmdbLaneCursorSeries === "object"
      ? parsed.tmdbLaneCursorSeries
      : { core: { page: Math.max(1, Number(parsed.tmdbNextPageSeries) || 1), totalPages: Math.max(1, Number(parsed.tmdbTotalPagesSeries) || 500) } },
    tmdbLaneIndexFilm: Math.max(0, Number(parsed.tmdbLaneIndexFilm) || 0),
    tmdbLaneIndexSeries: Math.max(0, Number(parsed.tmdbLaneIndexSeries) || 0)
  };
}

async function saveRecommendationState(chatId, state, db) {
  const pathname = "recommendations/chat-" + String(chatId) + ".json";
  await putJson(db, pathname, state);
}

function recommendationTitleKeys(item) {
  const year = String(item?.year || "");
  return [item?.title, item?.originalTitle]
    .map(title => normalizeTitle(title) + "|" + year)
    .filter(key => key !== "|" + year);
}
function isCinemaFeedbackExcluded(item, excludedKeys) {
  return recommendationTitleKeys(item).some(key => excludedKeys.has(key));
}

export async function recordCinemaFeedback(chatId, recommendationId, vote, db, userId = chatId, platform = "telegram") {
  const sharedProfile = await findUserProfile(db, platform, userId).catch(() => null);
  const stateKey = sharedProfile?.id || chatId;
  const pathname = "recommendations/chat-" + String(stateKey) + ".json";
  const state = await loadRecommendationState(stateKey, db);
  const meta = state.recommendationMeta?.[recommendationId];
  if (!meta?.title) return { ok: false, message: "Не нашёл эту рекомендацию в истории." };
  const keys = recommendationTitleKeys(meta);
  if (vote === "watched") state.watchedKeys = [...new Set([...(state.watchedKeys || []), ...keys])];
  else state.dislikedKeys = [...new Set([...(state.dislikedKeys || []), ...keys])];
  state.recentIds = [...new Set([...(state.recentIds || []), recommendationId])];
  state.recentTitleKeys = [...new Set([...(state.recentTitleKeys || []), ...keys])];
  state.updatedAt = new Date().toISOString();
  await putJson(db, pathname, state);
  if (platform !== "alice" || sharedProfile) {
    try {
      await recordProfileEvent(db, platform, userId, "cinema_feedback", {
        category: "cinema", vote, title: meta.title, originalTitle: meta.originalTitle || "", year: meta.year || null
      });
      if (vote === "disliked") await addUserPreference(db, platform, userId, {
        category: "cinema", sentiment: "avoid",
        text: "Не предлагать: " + meta.title + (meta.year ? " (" + meta.year + ")" : ""),
        source: "cinema_feedback"
      });
    } catch (error) {
      console.warn("Shared cinema profile update failed:", error?.name || "Error");
    }
  }
  return {
    ok: true,
    message: vote === "watched" ? "Отметил просмотренным — больше не предложу этот фильм или сериал." : "Понял — исключу этот вариант из будущих рекомендаций."
  };
}

function getUnseenRecommendations() {
  const watchedImdbIds = new Set(VIEWING_HISTORY.map(item => item.imdbId).filter(Boolean));
  const watchedKinopoiskIds = new Set(VIEWING_HISTORY.map(item => String(item.kinopoiskId || "")).filter(Boolean));
  const watchedKeys = watchedTitleKeys();
  return RECOMMENDATION_CATALOG.filter(item =>
    (!item.id || !watchedImdbIds.has(item.id)) &&
    !watchedKinopoiskIds.has(String(item.kinopoiskId)) &&
    !isWatchedDynamic(item, watchedKeys)
  );
}

function recommendationKey(item) {
  return String(item.recommendationId || item.kinopoiskId || item.id || "");
}

export function mergeCinemaCandidates(groups = []) {
  const merged = [];
  const titleIndex = new Map();
  const idIndex = new Map();
  for (const item of groups.flat().filter(Boolean)) {
    const id = recommendationKey(item);
    const titleKeys = recommendationTitleKeys(item);
    const duplicateIndex = titleKeys.map(key => titleIndex.get(key)).find(index => index !== undefined);
    if (duplicateIndex !== undefined) {
      const existing = merged[duplicateIndex];
      // Keep the curated/Kinopoisk entry when available, while borrowing the
      // richer TMDB metadata needed for discovery and future deduplication.
      merged[duplicateIndex] = {
        ...item,
        ...existing,
        tmdbId: existing.tmdbId || item.tmdbId,
        tmdbUrl: existing.tmdbUrl || item.tmdbUrl,
        tmdbRating: existing.tmdbRating ?? item.tmdbRating,
        voteCount: existing.voteCount || item.voteCount,
        popularity: existing.popularity || item.popularity,
        genreIds: existing.genreIds?.length ? existing.genreIds : item.genreIds,
        overview: existing.overview || item.overview
      };
      for (const key of titleKeys) titleIndex.set(key, duplicateIndex);
      if (id) idIndex.set(id, duplicateIndex);
      continue;
    }
    if (id && idIndex.has(id)) continue;
    const index = merged.push(item) - 1;
    if (id) idIndex.set(id, index);
    for (const key of titleKeys) titleIndex.set(key, index);
  }
  return merged;
}

function watchedTitleKeys() {
  return new Set(VIEWING_HISTORY.flatMap(item => [
    normalizeTitle(item.title) + "|" + String(item.year || ""),
    normalizeTitle(item.originalTitle) + "|" + String(item.year || "")
  ]).filter(Boolean));
}

export function isWatchedDynamic(item, watchedKeys) {
  const year = String(item.year || "");
  return [
    normalizeTitle(item.title) + "|" + year,
    normalizeTitle(item.originalTitle) + "|" + year
  ].some(key => watchedKeys.has(key));
}

const TMDB_DISCOVERY_LANES = ["core", "popular", "recent", "crime", "psychological", "underseen", "serialKiller", "missingPersons", "coldCases", "nordic", "dystopian"];

function tmdbLaneParams(kind, lane) {
  const isFilm = kind === "film";
  const crimeGenres = isFilm ? "80|9648|53" : "80|9648|53|18";
  const params = {
    core: { sort: "vote_average.desc", genres: isFilm ? "53|80|9648|27" : "80|9648|53|18" },
    popular: { sort: "popularity.desc", genres: isFilm ? "53|80|9648|27" : "80|9648|53|18" },
    recent: { sort: isFilm ? "primary_release_date.desc" : "first_air_date.desc", genres: isFilm ? "53|80|9648|27" : "80|9648|53|18" },
    crime: { sort: "vote_average.desc", genres: crimeGenres },
    psychological: { sort: "vote_average.desc", genres: isFilm ? "53|9648|18|27" : "53|9648|18|80" },
    underseen: { sort: "popularity.desc", genres: isFilm ? "80|53|9648|18|27" : "80|53|9648|18" },
    serialKiller: { sort: "vote_average.desc", genres: crimeGenres, keyword: "serial killer" },
    missingPersons: { sort: "vote_average.desc", genres: crimeGenres, keyword: "missing person" },
    coldCases: { sort: "vote_average.desc", genres: crimeGenres, keyword: "cold case" },
    nordic: { sort: "vote_average.desc", genres: crimeGenres, keyword: "nordic noir" },
    dystopian: { sort: "vote_average.desc", genres: isFilm ? "53,878" : "80,10765" }
  };
  return params[lane] || params.core;
}

async function getTmdbKeywordId(query, env, db) {
  const normalized = normalizeTitle(query);
  const cacheKey = "cinema/tmdb-keyword/" + normalized.replace(/[^a-z0-9]+/g, "-") + ".json";
  const cached = await getJson(db, cacheKey, null).catch(() => null);
  if (cached?.expiresAt > Date.now()) return cached.id || null;

  const params = new URLSearchParams({ api_key: env.TMDB_API_KEY, query, page: "1" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch("https://api.themoviedb.org/3/search/keyword?" + params, {
      headers: { Accept: "application/json" }, signal: controller.signal
    });
    if (!response.ok) throw new Error("TMDB keyword search HTTP " + response.status);
    const data = await response.json();
    const results = Array.isArray(data.results) ? data.results : [];
    const exact = results.find(item => normalizeTitle(item.name) === normalized);
    const selected = exact || results[0];
    const id = Number(selected?.id) || null;
    await putJson(db, cacheKey, {
      id,
      expiresAt: Date.now() + (id ? 30 : 7) * 24 * 60 * 60 * 1000
    }).catch(() => {});
    return id;
  } finally {
    clearTimeout(timer);
  }
}

async function getTmdbPage(kind, page, env, db, lane = "core") {
  const cacheKey = lane === "core"
    ? "cinema/tmdb-cache/" + kind + "/" + page + ".json"
    : "cinema/tmdb-cache/" + kind + "/" + lane + "/" + page + ".json";
  const cached = await getJson(db, cacheKey, null).catch(() => null);
  if (cached?.expiresAt && cached.expiresAt > Date.now() && Array.isArray(cached.results)) {
    return { results: cached.results, totalPages: Math.min(500, Math.max(1, Number(cached.totalPages) || 500)) };
  }

  const params = new URLSearchParams({
    api_key: env.TMDB_API_KEY,
    language: "ru-RU",
    sort_by: tmdbLaneParams(kind, lane).sort,
    "vote_average.gte": "5.0",
    "vote_average.lte": lane === "underseen" ? "8.0" : "7.8",
    "vote_count.gte": lane === "underseen" ? "40" : "100",
    include_adult: "false",
    page: String(page)
  });
  const isFilm = kind === "film";
  const laneConfig = tmdbLaneParams(kind, lane);
  params.set("with_genres", laneConfig.genres);
  params.set("without_genres", isFilm ? "14,16,10751" : "14,16,10762,10751");
  if (laneConfig.keyword) {
    try {
      const keywordId = await getTmdbKeywordId(laneConfig.keyword, env, db);
      if (keywordId) params.set("with_keywords", String(keywordId));
    } catch (error) {
      console.warn("TMDB keyword lookup unavailable:", laneConfig.keyword, error?.name || "Error");
    }
  }
  if (!isFilm) params.set("first_air_date.gte", "1990-01-01");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch("https://api.themoviedb.org/3/discover/" + (isFilm ? "movie" : "tv") + "?" + params, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error("TMDB HTTP " + response.status);
    const data = await response.json();
    const results = Array.isArray(data.results) ? data.results : [];
    const totalPages = Math.min(500, Math.max(1, Number(data.total_pages) || 1));
    await putJson(db, cacheKey, {
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      totalPages,
      results
    });
    return { results, totalPages };
  } finally {
    clearTimeout(timer);
  }
}

export async function getTmdbPageCandidates(kind, page, env, db, lane = "core") {
  if (!env.TMDB_API_KEY) return { items: [], totalPages: 0 };
  const pageData = await getTmdbPage(kind, page, env, db, lane);
  const isFilm = kind === "film";
  const watchedKeys = watchedTitleKeys();
  const items = pageData.results.map(item => {
    const title = String(isFilm ? item.title || "" : item.name || "");
    const originalTitle = String(isFilm ? item.original_title || "" : item.original_name || "");
    const date = String(isFilm ? item.release_date || "" : item.first_air_date || "");
    const year = date.slice(0, 4);
    const id = String(item.id || "");
    return {
      recommendationId: "tmdb:" + kind + ":" + id,
      tmdbId: id,
      tmdbUrl: "https://www.themoviedb.org/" + (isFilm ? "movie/" : "tv/") + id,
      id: null,
      title,
      originalTitle,
      year: year || "—",
      type: kind,
      tmdbRating: Number(item.vote_average || 0),
      ratingSource: "TMDB",
      genreIds: Array.isArray(item.genre_ids) ? item.genre_ids : [],
      voteCount: Number(item.vote_count || 0),
      popularity: Number(item.popularity || 0),
      overview: String(item.overview || ""),
      description: String(item.overview || "Описание пока отсутствует."),
      why: "Ранжировано по близости к криминальным триллерам и детективам, качеству рейтинга и отсутствию мистики."
    };
  }).filter(item =>
    item.tmdbId && item.title && isCinemaCandidateEligible(item, 5) &&
    item.voteCount >= (lane === "underseen" ? 40 : 100) &&
    !isWatchedDynamic(item, watchedKeys)
  ).map(item => ({
    ...item,
    why: explainCinemaCandidate(item),
    recommendationScore: scoreCinemaCandidate(item)
  }))
    .sort((a, b) => b.recommendationScore - a.recommendationScore);
  return { items, totalPages: pageData.totalPages };
}

export async function getRecommendations(kind = "all", chatId, db, env = {}, identityOverride = null) {
  const identityPlatform = identityOverride?.platform || "telegram";
  const identityUserId = identityOverride?.userId || chatId;
  const sharedProfile = await findUserProfile(db, identityPlatform, identityUserId).catch(() => null);
  const stateKey = sharedProfile?.id || String(chatId);
  const cinemaEvents = sharedProfile
    ? await listUserProfileEvents(db, sharedProfile.id, "cinema", 250).catch(() => [])
    : [];
  const eventFeedbackKeys = cinemaEvents
    .filter(event => event.eventType === "cinema_feedback" && ["watched", "disliked"].includes(event.payload?.vote))
    .flatMap(event => {
      const year = String(event.payload?.year || "");
      return [event.payload?.title, event.payload?.originalTitle]
        .map(title => normalizeTitle(title) + "|" + year)
        .filter(key => key !== "|" + year);
    });
  const canonicalRaw = stateKey !== String(chatId)
    ? await getJson(db, "recommendations/chat-" + stateKey + ".json", null)
    : null;
  const legacyRaw = stateKey !== String(chatId)
    ? await getJson(db, "recommendations/chat-" + String(chatId) + ".json", null)
    : null;
  let state = await loadRecommendationState(stateKey, db);
  if (!canonicalRaw && legacyRaw) {
    state = await loadRecommendationState(chatId, db);
  } else if (canonicalRaw && legacyRaw) {
    const legacy = await loadRecommendationState(chatId, db);
    const mergeKeys = (a, b) => [...new Set([...(a || []), ...(b || [])])];
    const mergeQueue = (a, b) => {
      const merged = new Map();
      for (const item of [...(a || []), ...(b || [])]) merged.set(recommendationKey(item), item);
      return [...merged.values()];
    };
    state = {
      ...legacy, ...state,
      recentIds: mergeKeys(state.recentIds, legacy.recentIds),
      recentTitleKeys: mergeKeys(state.recentTitleKeys, legacy.recentTitleKeys),
      watchedKeys: mergeKeys(state.watchedKeys, legacy.watchedKeys),
      dislikedKeys: mergeKeys(state.dislikedKeys, legacy.dislikedKeys),
      recommendationMeta: { ...(legacy.recommendationMeta || {}), ...(state.recommendationMeta || {}) },
      tmdbQueueFilm: mergeQueue(state.tmdbQueueFilm, legacy.tmdbQueueFilm),
      tmdbQueueSeries: mergeQueue(state.tmdbQueueSeries, legacy.tmdbQueueSeries)
    };
  }
  const cinemaPreferences = (sharedProfile?.preferences || []).filter(item => item?.category === "cinema");
  const feedbackExcluded = new Set([...(state.watchedKeys || []), ...(state.dislikedKeys || []), ...eventFeedbackKeys]);
  const staticUnseen = getUnseenRecommendations().filter(item =>
    isCinemaCandidateEligible(item, 5) && !isCinemaFeedbackExcluded(item, feedbackExcluded)
  );
  const recent = new Set(state.recentIds);
  const recentTitleKeys = new Set(state.recentTitleKeys || []);
  const isAlreadyRecommended = item => recent.has(recommendationKey(item)) ||
    recommendationTitleKeys(item).some(key => recentTitleKeys.has(key));
  const requestedLimit = Math.max(1, Math.min(5, Number(identityOverride?.limit) || 5));
  const requestedFilmCount = kind === "series" ? 0 : kind === "film" ? requestedLimit : Math.max(1, requestedLimit - 1);
  const requestedSeriesCount = kind === "film" ? 0 : kind === "series" ? requestedLimit : 1;

  let queueFilm = (state.tmdbQueueFilm || []).filter(item =>
    item?.tmdbId && item.title && isCinemaCandidateEligible(item, 5) && !isWatchedDynamic(item, watchedTitleKeys()) &&
    !isCinemaFeedbackExcluded(item, feedbackExcluded) && !isAlreadyRecommended(item)
  );
  let queueSeries = (state.tmdbQueueSeries || []).filter(item =>
    item?.tmdbId && item.title && isCinemaCandidateEligible(item, 5) && !isWatchedDynamic(item, watchedTitleKeys()) &&
    !isCinemaFeedbackExcluded(item, feedbackExcluded) && !isAlreadyRecommended(item)
  );
  let laneCursorFilm = { ...(state.tmdbLaneCursorFilm || {}) };
  let laneCursorSeries = { ...(state.tmdbLaneCursorSeries || {}) };
  if (!laneCursorFilm.core) laneCursorFilm.core = { page: state.tmdbNextPageFilm || 1, totalPages: state.tmdbTotalPagesFilm || 500 };
  if (!laneCursorSeries.core) laneCursorSeries.core = { page: state.tmdbNextPageSeries || 1, totalPages: state.tmdbTotalPagesSeries || 500 };
  let laneIndexFilm = state.tmdbLaneIndexFilm || 0;
  let laneIndexSeries = state.tmdbLaneIndexSeries || 0;
  let nextFilmPage = laneCursorFilm.core.page || 1;
  let nextSeriesPage = laneCursorSeries.core.page || 1;
  let totalFilmPages = laneCursorFilm.core.totalPages || 500;
  let totalSeriesPages = laneCursorSeries.core.totalPages || 500;

  // Each lane has its own TMDB 500-page ceiling and sort order. Rotate lanes
  // only when the saved queue is low, keeping the catalogue progressive and deduplicated.
  const replenish = async (type, target) => {
    if (!env.TMDB_API_KEY) return;
    let queue = type === "film" ? queueFilm : queueSeries;
    let cursors = type === "film" ? laneCursorFilm : laneCursorSeries;
    let laneIndex = type === "film" ? laneIndexFilm : laneIndexSeries;
    let loadedThisTurn = 0;
    let skippedExhaustedLanes = 0;
    while (queue.length < target && laneIndex < TMDB_DISCOVERY_LANES.length &&
      loadedThisTurn < 3 && skippedExhaustedLanes < TMDB_DISCOVERY_LANES.length) {
      const lane = TMDB_DISCOVERY_LANES[laneIndex];
      const cursor = cursors[lane] || { page: 1, totalPages: 500 };
      if (cursor.page > cursor.totalPages) {
        laneIndex += 1;
        skippedExhaustedLanes += 1;
        continue;
      }
      try {
        const pageResult = await getTmdbPageCandidates(type, cursor.page, env, db, lane);
        const totalPages = pageResult.totalPages || cursor.totalPages || 500;
        const known = new Set(queue.map(recommendationKey));
        queue.push(...pageResult.items.filter(item => !known.has(recommendationKey(item))));
        cursors[lane] = { page: cursor.page + 1, totalPages };
        loadedThisTurn += 1;
        skippedExhaustedLanes = 0;
        // Sample each discovery lane in turn instead of exhausting hundreds of
        // pages from the first lane before ever reaching the others.
        laneIndex += 1;
      } catch (error) {
        console.warn("TMDB catalogue page unavailable:", type, lane, cursor.page, error?.name || "Error");
        break;
      }
    }
    if (type === "film") {
      queueFilm = queue;
      laneCursorFilm = cursors;
      laneIndexFilm = laneIndex;
      nextFilmPage = laneCursorFilm.core?.page || 1;
      totalFilmPages = laneCursorFilm.core?.totalPages || 500;
    } else {
      queueSeries = queue;
      laneCursorSeries = cursors;
      laneIndexSeries = laneIndex;
      nextSeriesPage = laneCursorSeries.core?.page || 1;
      totalSeriesPages = laneCursorSeries.core?.totalPages || 500;
    }
  };

  if (kind !== "series") await replenish("film", Math.max(5, requestedFilmCount));
  if (kind !== "film") await replenish("series", Math.max(5, requestedSeriesCount));
  let catalogue = [...staticUnseen, ...queueFilm, ...queueSeries];

  const uniqueCatalogue = mergeCinemaCandidates([catalogue
    .filter(item => isCinemaCandidateEligible(item, 5) && !isCinemaFeedbackExcluded(item, feedbackExcluded))])
    .sort((a, b) => scoreCinemaCandidate(b, cinemaPreferences) - scoreCinemaCandidate(a, cinemaPreferences) ||
      Number(b.popularity || 0) - Number(a.popularity || 0) ||
      String(b.year || "").localeCompare(String(a.year || "")));
  const pick = (type, count) => uniqueCatalogue
    .filter(item => item.type === type && !isAlreadyRecommended(item))
    .slice(0, count);

  let items;
  if (kind === "film") items = pick("film", requestedFilmCount);
  else if (kind === "series") items = pick("series", requestedSeriesCount);
  else {
    const films = pick("film", requestedFilmCount);
    const series = pick("series", requestedSeriesCount);
    items = [...films, ...series];
    if (items.length < 5) {
      const selected = new Set(items.map(recommendationKey));
      const fill = uniqueCatalogue.filter(item => !isAlreadyRecommended(item) && !selected.has(recommendationKey(item)));
      items.push(...fill.slice(0, 5 - items.length));
    }
  }

  const remaining = uniqueCatalogue.filter(item => !isAlreadyRecommended(item));
  if (!items.length) {
    await saveRecommendationState(stateKey, {
      ...state,
      tmdbQueueFilm: queueFilm,
      tmdbQueueSeries: queueSeries,
      tmdbNextPageFilm: nextFilmPage,
      tmdbNextPageSeries: nextSeriesPage,
      tmdbTotalPagesFilm: totalFilmPages,
      tmdbTotalPagesSeries: totalSeriesPages,
      tmdbLaneCursorFilm: laneCursorFilm,
      tmdbLaneCursorSeries: laneCursorSeries,
      tmdbLaneIndexFilm: laneIndexFilm,
      tmdbLaneIndexSeries: laneIndexSeries,
      updatedAt: new Date().toISOString()
    }, db).catch(error => console.warn("TMDB catalogue cursor could not be saved:", error?.name || "Error"));
    return { items: [], unseenCount: uniqueCatalogue.length, remainingCount: remaining.length, dynamicCount: uniqueCatalogue.filter(item => item.tmdbId).length, staticCount: uniqueCatalogue.filter(item => !item.tmdbId).length };
  }
  // Do not consume recommendations until Telegram confirms delivery.
  // Keep the full history: truncating it would eventually allow old repeats.
  const nextRecent = [...new Set([...state.recentIds, ...items.map(recommendationKey)])];
  const nextRecentSet = new Set(nextRecent);
  const nextRecentTitleKeys = [...new Set([...(state.recentTitleKeys || []), ...items.flatMap(recommendationTitleKeys)])];
  const nextRecommendationMeta = { ...(state.recommendationMeta || {}) };
  for (const item of items) {
    nextRecommendationMeta[recommendationKey(item)] = { title: item.title, originalTitle: item.originalTitle, year: item.year };
  }
  return {
    items,
    stateKey,
    lastRecommendations: items.map(item => ({ id: recommendationKey(item), title: item.title, year: item.year, type: item.type })),
    nextRecentIds: nextRecent,
    nextRecentTitleKeys,
    nextRecommendationMeta,
    watchedKeys: state.watchedKeys || [],
    dislikedKeys: state.dislikedKeys || [],
    nextTmdbQueueFilm: queueFilm.filter(item => !items.some(selected => recommendationKey(selected) === recommendationKey(item))),
    nextTmdbQueueSeries: queueSeries.filter(item => !items.some(selected => recommendationKey(selected) === recommendationKey(item))),
    tmdbNextPageFilm: nextFilmPage,
    tmdbNextPageSeries: nextSeriesPage,
    tmdbTotalPagesFilm: totalFilmPages,
    tmdbTotalPagesSeries: totalSeriesPages,
    tmdbLaneCursorFilm: laneCursorFilm,
    tmdbLaneCursorSeries: laneCursorSeries,
    tmdbLaneIndexFilm: laneIndexFilm,
    tmdbLaneIndexSeries: laneIndexSeries,
    unseenCount: uniqueCatalogue.length,
    dynamicCount: uniqueCatalogue.filter(item => item.tmdbId).length,
    staticCount: uniqueCatalogue.filter(item => !item.tmdbId).length,
    remainingCount: uniqueCatalogue.filter(item => !nextRecentSet.has(recommendationKey(item)) && !recommendationTitleKeys(item).some(key => nextRecentTitleKeys.includes(key))).length
  };
}

export async function clearRecommendationFeedback(profileId, category = "", db) {
  if (!db || !profileId) return false;
  const target = String(category || "").toLowerCase();
  if (!target || target === "cinema") {
    const cinemaState = await loadRecommendationState(profileId, db).catch(() => null);
    if (cinemaState) {
      await saveRecommendationState(profileId, {
        ...cinemaState,
        watchedKeys: [],
        dislikedKeys: []
      }, db);
    }
  }
  if (!target || target === "music") {
    const key = "music-recommendations/chat-" + String(profileId) + ".json";
    const musicState = await getJson(db, key, null).catch(() => null);
    if (musicState) await putJson(db, key, { ...musicState, feedback: {} });
  }
  return true;
}

export async function commitRecommendationResult(result, db) {
  if (!result?.stateKey || !Array.isArray(result.items) || !result.items.length) return false;
  await saveRecommendationState(result.stateKey, {
    recentIds: result.nextRecentIds,
    recentTitleKeys: result.nextRecentTitleKeys,
    watchedKeys: result.watchedKeys,
    dislikedKeys: result.dislikedKeys,
    recommendationMeta: result.nextRecommendationMeta,
    tmdbQueueFilm: result.nextTmdbQueueFilm,
    tmdbQueueSeries: result.nextTmdbQueueSeries,
    tmdbNextPageFilm: result.tmdbNextPageFilm,
    tmdbNextPageSeries: result.tmdbNextPageSeries,
    tmdbTotalPagesFilm: result.tmdbTotalPagesFilm,
    tmdbTotalPagesSeries: result.tmdbTotalPagesSeries,
    tmdbLaneCursorFilm: result.tmdbLaneCursorFilm,
    tmdbLaneCursorSeries: result.tmdbLaneCursorSeries,
    tmdbLaneIndexFilm: result.tmdbLaneIndexFilm,
    tmdbLaneIndexSeries: result.tmdbLaneIndexSeries,
    updatedAt: new Date().toISOString()
  }, db);
  return true;
}

async function renderRecommendations(kind = "all", chatId, db, env = {}) {
  const result = await getRecommendations(kind, chatId, db, env);
  let items = result.items;
  let youtubeCurated = [];
  if (items.length && env.SERPER_API_KEY) {
    items = await attachKinopoiskMetadata(items, env, db);
    const youtube = await attachYoutubeCinemaContext(items, kind, env, db);
    items = youtube.items;
    youtubeCurated = youtube.curated;
  }
  if (!items.length) {
    return {
      text: env.TMDB_API_KEY
        ? "Все найденные непросмотренные варианты уже предложены. Каталог TMDB будет обновляться автоматически по мере появления новых подходящих фильмов и сериалов."
        : "Все непросмотренные варианты текущего каталога уже предложены. Чтобы расширить каталог, нужно подключить бесплатный API-ключ TMDB."
    };
  }
  const heading = kind === "film" ? "Фильмы на вечер" : kind === "series" ? "Сериалы для просмотра" : "Персональные рекомендации";
  const newlySelected = items.length;
  const header = "<b>" + heading + "</b>\n" +
    VIEWING_HISTORY.length.toLocaleString("ru-RU") + " записей из истории исключено.\n" +
    "Новых рекомендаций в этой подборке: " + newlySelected + ".\n" +
    "Ещё доступно для будущих подборок: " + result.remainingCount + " из " + result.unseenCount + " найденных непросмотренных вариантов.\n\n";
  const messages = items.map((item, index) => {
    const isTmdb = item.ratingSource === "TMDB";
    const kpSection = item.type === "series" ? "series" : "film";
    const cardUrl = item.kinopoiskUrl || (item.kinopoiskId
      ? "https://www.kinopoisk.ru/" + kpSection + "/" + item.kinopoiskId + "/"
      : item.tmdbUrl);
    const hasKinopoiskCard = Boolean(item.kinopoiskUrl || item.kinopoiskId);
    const cardLabel = hasKinopoiskCard ? "Карточка на Кинопоиске" : "Карточка TMDB";
    const kpRating = Number(item.kpRating || 0);
    const hasKinopoiskRating = Number.isFinite(kpRating) && kpRating >= 5 && kpRating <= 10;
    const rating = hasKinopoiskRating ? kpRating : Number(item.tmdbRating || 0);
    const ratingLabel = hasKinopoiskRating ? "Кинопоиск" : "TMDB";
    const imdbLink = item.id ? '\n<a href="https://www.imdb.com/title/' + escapeHtml(item.id) + '/">IMDb</a>' : "";
    const youtubeLines = (item.youtubeReviews || []).map(review => {
      const tone = review.tone === "positive" ? " · позитивная оценка" :
        review.tone === "negative" ? " · критический отзыв" :
        review.tone === "mixed" ? " · смешанная оценка" : "";
      const excerpt = review.snippet ? "\n<i>" + escapeHtml(review.snippet.slice(0, 180)) + "</i>" : "";
      return '\n🎬 <a href="' + escapeHtml(review.url) + '">YouTube: ' + escapeHtml(review.title) + "</a>" + tone + excerpt;
    }).join("");
    const cardText = (index + 1) + ". <b>" + escapeHtml(item.title) + "</b> (" + item.year + ")\n" +
      "<i>" + escapeHtml(item.originalTitle) + "</i>\n" +
      "⭐ " + ratingLabel + ": <b>" + rating.toFixed(1) + "</b>\n" +
      escapeHtml(item.description) + "\n<b>Почему в подборке:</b> " + escapeHtml(item.why) +
      '\n<a href="' + escapeHtml(cardUrl) + '">' + cardLabel + "</a>" + imdbLink + youtubeLines;
    const key = recommendationKey(item);
    return {
      text: (index === 0 ? header : "") + cardText,
      reply_markup: {
        inline_keyboard: [[
          { text: "Уже смотрел", callback_data: "cf:w:" + key },
          { text: "Не интересно", callback_data: "cf:d:" + key }
        ]]
      }
    };
  });
  const attribution = items.some(item => item.ratingSource === "TMDB")
    ? "\n\nДанные каталога: TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB."
    : "";
  if (messages.length && youtubeCurated.length) {
    const listLines = youtubeCurated.map((item, index) =>
      (index + 1) + '. <a href="' + escapeHtml(item.url) + '">' + escapeHtml(item.title) + "</a>"
    ).join("\n");
    messages[messages.length - 1].text += "\n\n<b>Тематические подборки YouTube</b>\n" + listLines +
      "\n<i>Ссылки на открытые видео-подборки; это дополнительный источник, не рейтинг качества фильма.</i>";
  }
  if (messages.length && attribution) messages[messages.length - 1].text += attribution;
  if (messages.length) {
    const moreLabel = kind === "series" ? "Ещё сериалы" : kind === "film" ? "Ещё фильмы" : "Ещё фильмы";
    const moreKind = kind === "series" ? "s" : "f";
    const keyboard = messages[messages.length - 1].reply_markup.inline_keyboard;
    keyboard.push([{ text: moreLabel, callback_data: "cf:m:" + moreKind }]);
  }
  return {
    messages,
    afterSend: () => commitRecommendationResult(result, db)
  };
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

async function handleCommand(command, chatId, originalText = "", env = {}) {
  const profileUserId = String(env.PROFILE_USER_ID || chatId);
  if (command === "profile") {
    const profile = await getUserProfile(env.DB, "telegram", profileUserId);
    return "<b>Мой общий профиль интересов</b>\n" + escapeHtml(summarizeUserProfile(profile)) +
      "\n\nДобавить предпочтение: <code>/remember люблю мрачные детективы без мистики</code>." +
      "\nСвязать с Алисой: <code>/link_alice</code>.";
  }
  if (command === "link_alice") {
    const link = await createProfileLinkCode(env.DB, "telegram", profileUserId);
    return "<b>Связь Telegram и Алисы</b>\nКод: <code>" + escapeHtml(link.code) +
      "</code>\n\nСкажи навыку Алисы: «Привяжи мой Telegram, код " + escapeHtml(link.code) +
      "». Код действует 10 минут и используется один раз.";
  }
  if (command === "remember") {
    const preference = parsePreferenceUtterance(originalText);
    if (!preference) return "Напиши, что именно запомнить. Например: /remember люблю мрачные детективы без мистики.";
    const saved = await addUserPreference(env.DB, "telegram", profileUserId, preference);
    return "Запомнил. Добавил в раздел «" + escapeHtml(preference.category) + "».\n" +
      escapeHtml(summarizeUserProfile(saved.profile));
  }
  if (command === "forget") {
    const raw = String(originalText || "").toLowerCase();
    const category = /музык|music/.test(raw) ? "music" :
      /кино|фильм|сериал|cinema/.test(raw) ? "cinema" :
      /новост|news/.test(raw) ? "news" :
      /покуп|товар|shopping/.test(raw) ? "shopping" : "";
    const result = await removeUserPreferences(env.DB, "telegram", profileUserId, category);
    await clearRecommendationFeedback(result.profileId, category, env.DB).catch(error => console.warn("Recommendation feedback reset failed:", error?.name || "Error"));
    return result.removed
      ? "Удалил " + result.removed + (category ? " предпочтений из выбранного раздела." : " сохранённых предпочтений.")
      : "В этом разделе пока нет сохранённых предпочтений.";
  }
  if (command === "compare") {
    const query = extractCompareQuery(originalText);
    if (!query) {
      if (env.DB) await putJson(env.DB, "marketplace-compare/pending-chat-" + String(chatId), { expiresAt: Date.now() + 10 * 60 * 1000 });
      return "Какой товар сравнить на Ozon и Яндекс Маркете? Напиши точную модель, например: «Sony WH-1000XM5».";
    }
    if (env.DB) await deleteObject(env.DB, "marketplace-compare/pending-chat-" + String(chatId));
    const coupons = await listSavedCoupons(env.DB, chatId);
    return compareMarketplacePrices(query, env, coupons);
  }
  if (command === "coupons") {
    return renderSavedCoupons(await listSavedCoupons(env.DB, chatId));
  }
  if (command === "ozon") {
    const query = extractOzonQuery(originalText);
    if (!query) {
      if (env.DB) await putJson(env.DB, "ozon-search/pending-chat-" + String(chatId), { expiresAt: Date.now() + 10 * 60 * 1000 });
      return "Что ищем на Ozon? Напиши товар, бюджет и важные характеристики. Например: «робот-пылесос для квартиры до 15000 рублей».";
    }
    if (env.DB) await deleteObject(env.DB, "ozon-search/pending-chat-" + String(chatId));
    return searchOzonProducts(query, env);
  }
  if (command === "spotify") {
    const sharedProfile = await ensureUserProfile(env.DB, "telegram", profileUserId).catch(() => null);
    const isRussianMusicRequest = /^\\/music_ru(?:\\s|$)/i.test(String(originalText || "").trim());
    return handleSpotifyCommand(originalText, sharedProfile?.id || chatId, {
      ...env,
      USER_PROFILE_PREFERENCES: sharedProfile?.preferences || [],
      USER_PROFILE_ID: sharedProfile?.id || ""
    }, { fast: !isRussianMusicRequest, telegram: true });
  }
  if (command === "spotify-connect") {
    const baseUrl = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    if (!baseUrl) return "Не удалось определить адрес Cloudflare Worker. Повтори команду позже.";
    return '<b>Подключение Spotify</b>\n<a href="' + escapeHtml(baseUrl + "/api/spotify/login") + '">Открыть авторизацию Spotify</a>\nПосле входа Spotify покажет токен, который нужно сохранить в Cloudflare Worker как секрет SPOTIFY_REFRESH_TOKEN. Старый бот и его подключение не затрагиваются.';
  }
  if (command === "recommend") return renderRecommendations("all", chatId, env.DB, env);
  if (command === "film") return renderRecommendations("film", chatId, env.DB, env);
  if (command === "series") return renderRecommendations("series", chatId, env.DB, env);
  if (command === "news") {
    const snapshot = await getTodayNewsSnapshot();
    if (!snapshot.items.length) return newsReply("Новости сегодня · " + snapshot.date, [], 10);
    return newsReply("Новости сегодня · " + snapshot.date, snapshot.items, 10);
  }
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
    const items = await loadToday("rostov", 160);
    const localItems = items.filter(isRostovRegionNews).sort((a, b) => rostovNewsScore(b) - rostovNewsScore(a) || Date.parse(b.date) - Date.parse(a.date));
    const local = localItems.slice(0, 10);
    const remaining = Math.max(0, 10 - local.length);
    const national = remaining ? items.filter(item => !isRostovRegionNews(item) && isMajorNationalNews(item))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, remaining) : [];
    const blocks = [];
    if (local.length) blocks.push(section("Ростов и Ростовская область", local, 10));
    if (national.length) blocks.push(section("Важные новости России (дополнение)", national, remaining));
    if (!blocks.length) return "За последние 48 часов не нашёл подтверждённых новостей, относящихся непосредственно к Ростову и области.";
    const selected = [
      ...local.map(item => ({ ...item, newsGroup: "Ростов и Ростовская область" })),
      ...national.map(item => ({ ...item, newsGroup: "Важные новости России" }))
    ].slice(0, 10);
    return "<b>Новости Ростова-на-Дону · " + todayLabel() + "</b>\n\n" + renderNewsDetails(selected);
  }
  if (command === "top") {
    const snapshot = await getTodayNewsSnapshot();
    return newsReply("Топ-10 новостей дня: Ростов, Россия и мир · " + snapshot.date, snapshot.items, 10);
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

async function handler(req, res, env = {}, executionContext = null) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false }); }
  const cronSecret = env.CRON_SECRET;
  const expectedSecret = cronSecret ? await sha256Hex(cronSecret) : "";
  if (!expectedSecret || req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) return res.status(401).json({ ok: false });

  const update = req.body && typeof req.body === "object" ? req.body : {};
  const botToken = env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return res.status(503).json({ ok: false });

  const callback = update.callback_query;
  if (callback) {
    const callbackChatId = callback.message?.chat?.id;
    const callbackChatType = callback.message?.chat?.type;
    const callbackData = String(callback.data || "");
    const newsMatch = callbackData.match(/^rn:(\d{1,2})$/);
    const musicMatch = callbackData.match(/^mf:(l|d):([A-Za-z0-9_-]+)$/);
    const cinemaMatch = callbackData.match(/^cf:(w|d):([A-Za-z0-9:_-]{1,48})$/);
    const moreCinemaMatch = callbackData.match(/^cf:m:(f|s)$/);
    const menuSectionMatch = callbackData.match(/^mm:(home|news|music|cinema|shop|profile|settings)$/);
    const menuActionMatch = callbackData.match(/^mm:run:([a-z_]+)$/);
    const forgetMatch = callbackData.match(/^pf:forget:(confirm|cancel)$/);
    const selfTestPing = callbackData === "st:ping";
    if (!callback.id || !callbackChatId || callbackChatType !== "private" || (!musicMatch && !cinemaMatch && !moreCinemaMatch && !menuSectionMatch && !menuActionMatch && !forgetMatch && !selfTestPing)) {
      await answerTelegramCallback(botToken, callback.id, "Не удалось распознать действие.");
      return res.status(200).json({ ok: true, ignored: true });
    }
    try {
      if (selfTestPing) {
        const callbackUserId = callback.from?.id || "";
        if (!await isTelegramOwner(env, callbackChatId, callbackUserId)) {
          await answerTelegramCallback(botToken, callback.id, "Недоступно.");
          return res.status(200).json({ ok: true, ignored: true });
        }
        await answerTelegramCallback(botToken, callback.id, "Кнопка работает.");
        await sendTelegram(botToken, callbackChatId, "✅ Проверка пройдена: Telegram передал нажатие, а Worker обработал callback.");
        return res.status(200).json({ ok: true, selfTestCallback: true });
      }
      if (forgetMatch) {
        if (forgetMatch[1] === "cancel") {
          await answerTelegramCallback(botToken, callback.id, "Удаление отменено.");
          await sendTelegram(botToken, callbackChatId, "Удаление предпочтений отменено. Ничего не изменено.");
          return res.status(200).json({ ok: true, preferencesDeleted: false, cancelled: true });
        }
        await answerTelegramCallback(botToken, callback.id, "Удаляю предпочтения…");
        const reply = await handleCommand("forget", callbackChatId, "/forget", {
          ...env, PROFILE_USER_ID: callback.from?.id || callbackChatId
        });
        const sent = await sendTelegram(botToken, callbackChatId, reply);
        return res.status(200).json({ ok: sent, preferencesDeleted: sent });
      }
      if (menuSectionMatch) {
        const menu = renderCommandMenu(menuSectionMatch[1]);
        await answerTelegramCallback(botToken, callback.id, "Открываю раздел…");
        try {
          await editNewsMessage(botToken, callbackChatId, callback.message.message_id, menu.text, menu.reply_markup);
          return res.status(200).json({ ok: true, menu: menuSectionMatch[1], delivery: "edited" });
        } catch (editError) {
          console.warn("Telegram menu edit failed; sending a new menu message:", editError?.name || "Error");
          const sent = await sendTelegram(botToken, callbackChatId, {
            text: menu.text,
            reply_markup: menu.reply_markup
          });
          if (!sent) throw new Error("Telegram menu fallback send failed");
          return res.status(200).json({ ok: true, menu: menuSectionMatch[1], delivery: "new_message" });
        }
      }
      if (menuActionMatch) {
        const action = COMMAND_MENU_ACTIONS[menuActionMatch[1]];
        if (!action) {
          await answerTelegramCallback(botToken, callback.id, "Эта команда пока недоступна.");
          return res.status(200).json({ ok: false, menuAction: "unknown" });
        }
        await answerTelegramCallback(botToken, callback.id, "Готовлю ответ…");
        const menuActionTask = (async () => {
          try {
            if (menuActionMatch[1] === "forget") {
              const sent = await sendTelegram(botToken, callbackChatId, {
                text: "<b>Удалить все сохранённые предпочтения?</b>\nЭто очистит персональные настройки рекомендаций и связанные с ними оценки. Действие нельзя отменить.",
                reply_markup: {
                  inline_keyboard: [[
                    { text: "Да, удалить", callback_data: "pf:forget:confirm" },
                    { text: "Отмена", callback_data: "pf:forget:cancel" }
                  ]]
                }
              });
              return sent;
            }
            const reply = await handleCommand(action.command, callbackChatId, action.text, { ...env, PROFILE_USER_ID: callback.from?.id || callbackChatId });
            let sent = false;
            if (Array.isArray(reply?.messages)) {
              sent = reply.messages.length > 0;
              for (const payload of reply.messages) {
                if (!await sendTelegram(botToken, callbackChatId, payload)) { sent = false; break; }
              }
            } else {
              const telegramPayload = typeof reply === "string" ? reply : {
                text: reply.text,
                ...(reply.reply_markup ? { reply_markup: reply.reply_markup } : {})
              };
              sent = await sendTelegram(botToken, callbackChatId, telegramPayload);
            }
            if (sent && typeof reply?.afterSend === "function") await reply.afterSend();
            if (!sent) await sendTelegram(botToken, callbackChatId, "Не удалось выполнить команду. Попробуй ещё раз через меню.");
            return sent;
          } catch (error) {
            console.error("Telegram menu action failed:", error?.name || "Error", String(error?.message || "").slice(0, 160));
            await sendTelegram(botToken, callbackChatId, "Не удалось выполнить команду. Попробуй ещё раз через меню.");
            return false;
          }
        })();
        if (executionContext && typeof executionContext.waitUntil === "function") {
          executionContext.waitUntil(menuActionTask);
          return res.status(200).json({ ok: true, menuAction: menuActionMatch[1], queued: true });
        }
        const sent = await menuActionTask;
        return res.status(200).json({ ok: sent, menuAction: menuActionMatch[1] });
      }
      if (moreCinemaMatch) {
        await answerTelegramCallback(botToken, callback.id, "Ищу следующую подборку…");
        const next = await renderRecommendations(moreCinemaMatch[1] === "f" ? "film" : "series", callbackChatId, env.DB, env);
        let sent = Array.isArray(next?.messages) && next.messages.length > 0;
        if (sent) {
          for (const payload of next.messages) {
            if (!await sendTelegram(botToken, callbackChatId, payload)) { sent = false; break; }
          }
        } else {
          sent = await sendTelegram(botToken, callbackChatId, typeof next === "string" ? next : next.text);
        }
        if (sent && typeof next?.afterSend === "function") await next.afterSend();
        if (!sent) await sendTelegram(botToken, callbackChatId, "Не удалось отправить следующую подборку. Нажми «Ещё фильмы» ещё раз.");
        return res.status(200).json({ ok: sent, moreCinema: true });
      }
      const callbackUserId = callback.from?.id || callbackChatId;
      const result = cinemaMatch
        ? await recordCinemaFeedback(callbackChatId, cinemaMatch[2], cinemaMatch[1] === "w" ? "watched" : "disliked", env.DB, callbackUserId, "telegram")
        : await recordMusicFeedback(callbackChatId, musicMatch[2], musicMatch[1] === "l" ? "like" : "dislike", env.DB, callbackUserId);
      await answerTelegramCallback(botToken, callback.id, result.message);
      return res.status(200).json({ ok: result.ok });
    } catch (error) {
      console.error("Telegram callback action failed:", error?.name || "Error", String(error?.message || "").slice(0, 160));
      await answerTelegramCallback(botToken, callback.id, "Не удалось выполнить действие. Попробуй ещё раз.");
      await sendTelegram(botToken, callbackChatId, "Не удалось выполнить это действие. Попробуй ещё раз через несколько секунд.");
      return res.status(200).json({ ok: true, handled: false });
    }
  }

  const message = update.message;
  const chatId = message?.chat?.id;
  const telegramUserId = message?.from?.id || chatId;
  const chatType = message?.chat?.type;
  if (!chatId || chatType !== "private") return res.status(200).json({ ok: true, ignored: true });
  const incomingText = String(message?.text || "").trim();
  if (/^\/selftest(?:@\w+)?$/i.test(incomingText)) {
    if (!await isTelegramOwner(env, chatId, telegramUserId)) {
      await sendTelegram(botToken, chatId, "Команда самопроверки доступна только владельцу бота.");
      return res.status(200).json({ ok: true, selfTest: "forbidden" });
    }
    const sent = await runTelegramSelfTest(botToken, chatId, env);
    return res.status(200).json({ ok: sent, selfTest: sent ? "sent" : "delivery_failed" });
  }
  if (env.DB) {
    try {
      await putJson(env.DB, "ozon:telegram-chat-id", String(chatId));
      await sendPendingOzonNotifications(env, chatId);
    } catch (error) {
      console.warn("Ozon notification queue check failed:", error?.name || "Error");
    }
  }
  const incomingAudio = message.audio || (
    message.document && String(message.document.mime_type || "").startsWith("audio/")
      ? message.document : null
  );
  if (incomingAudio) {
    try {
      const count = await rememberTelegramAudio(chatId, incomingAudio, env.DB);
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

  if (env.DB) {
    try {
      const saved = await saveCouponMessage(env.DB, chatId, text);
      if (saved.saved) {
        const expiry = saved.coupon.expiresAt ? " Срок: до " + new Date(saved.coupon.expiresAt).toLocaleDateString("ru-RU") + "." : " Срок действия не указан — проверяй перед применением.";
        await sendTelegram(botToken, chatId, "Сохранил промокод <b>" + escapeHtml(saved.coupon.code) + "</b>." + expiry + "\nПосмотреть список: /coupon");
        return res.status(200).json({ ok: true, couponSaved: true });
      }
    } catch (error) {
      console.warn("Coupon save failed:", error?.name || "Error");
    }
  }
  const normalized = text.toLocaleLowerCase("ru").replace(/@[a-z0-9_]+/gi, "").trim();
  if (/^\/(?:start|help)(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId, {
      text: "<b>Привет! Я твой персональный помощник.</b>\nКоманды теперь собраны по основным разделам. Нажми нужный блок ниже — внутри будут конкретные функции. Можно также писать обычным текстом.",
      ...renderCommandMenu("home")
    });
    return res.status(200).json({ ok: true });
  }
  if (/^\/menu(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId, renderCommandMenu("home"));
    return res.status(200).json({ ok: true, menu: "home" });
  }
  if (/^\/music(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId, renderCommandMenu("music"));
    return res.status(200).json({ ok: true, menu: "music" });
  }
  if (/^\/cinema(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId, renderCommandMenu("cinema"));
    return res.status(200).json({ ok: true, menu: "cinema" });
  }
  if (/^\/shop(?:\s|$)/i.test(normalized)) {
    await sendTelegram(botToken, chatId, renderCommandMenu("shop"));
    return res.status(200).json({ ok: true, menu: "shop" });
  }

  let command = "";
  if (!/^\/(?:start|help)(?:\s|$)/i.test(normalized) && env.DB) {
    try {
      const comparePending = await getJson(env.DB, "marketplace-compare/pending-chat-" + String(chatId), null);
      if (comparePending?.expiresAt > Date.now()) {
        command = "compare";
        await deleteObject(env.DB, "marketplace-compare/pending-chat-" + String(chatId));
      } else if (comparePending) {
        await deleteObject(env.DB, "marketplace-compare/pending-chat-" + String(chatId));
      }
      const pending = command ? null : await getJson(env.DB, "ozon-search/pending-chat-" + String(chatId), null);
      if (pending?.expiresAt > Date.now()) {
        command = "ozon";
        await deleteObject(env.DB, "ozon-search/pending-chat-" + String(chatId));
      } else if (pending) {
        await deleteObject(env.DB, "ozon-search/pending-chat-" + String(chatId));
      }
    } catch (error) {
      console.warn("Ozon search context unavailable:", error?.name || "Error");
    }
  }
  if (!command && /^\/profile(?:\s|$)/i.test(normalized)) command = "profile";
  else if (!command && /^(?:что ты обо мне знаешь|покажи мой профиль|мой общий профиль)(?:[.!?\s]|$)/iu.test(normalized)) command = "profile";
  else if (!command && /^\/link_alice(?:\s|$)/i.test(normalized)) command = "link_alice";
  else if (!command && (/^\/remember(?:\s|$)/i.test(normalized) || /^(?:запомни(?:,?\s+что)?|учти(?:,?\s+что)?|мне нрав(?:ится|ятся)|я люблю|люблю|мне не нрав(?:ится|ятся)|я не люблю|не люблю|не предлагай(?: мне)?)\s+.+$/iu.test(normalized))) command = "remember";
  else if (!command && /^\/forget(?:\s|$)/i.test(normalized)) command = "forget";
  else if (!command && /^(?:удали|забудь) мои предпочтения(?:\s+.*)?$/iu.test(normalized)) command = "forget";
  else if (!command && isMarketplaceCompareIntent(normalized)) command = "compare";
  else if (!command && /^\/(?:coupon|coupons)(?:\s|$)/i.test(normalized)) command = "coupons";
  else if (!command && /^(?:мои купоны|мои промокоды)(?:[.!?\s]|$)/i.test(normalized)) command = "coupons";
  else if (!command && (/^\/(?:ozon|products|shop)(?:\s|$)/i.test(normalized) || /^(?:найти на ozon|найти на озоне|найди на озоне|подбери на озоне|поиск ozon|озон\s*:|ozon\s*:)/i.test(normalized) || isOzonShoppingIntent(normalized))) command = "ozon";
  else if (!command && /^\/(?:music_today)(?:\s|$)/i.test(normalized)) command = "music";
  else if (!command && /^\/(?:cinema_today)(?:\s|$)/i.test(normalized)) command = "cinema";
  else if (!command && /^\/(?:rock_rostov)(?:\s|$)/i.test(normalized)) command = "rock";
  else if (!command && /^\/(?:top10)(?:\s|$)/i.test(normalized)) command = "top";
  else if (!command && /^\/(?:rostov)(?:\s|$)/i.test(normalized)) command = "rostov";
  else if (!command && /^\/(?:digest)(?:\s|$)/i.test(normalized)) command = "all";
  else if (!command && (normalized === "/yandex_sync" || /^(?:синхронизируй(?:\s+историю)?\s+яндекс\s+музык(?:и|у)|обнови(?:\s+историю)?\s+яндекс\s+музык(?:и|у))(?:[.!?\s]|$)/i.test(normalized))) command = "spotify";
  else if (!command && /^\/(?:spotify_connect)(?:\s|$)/i.test(normalized)) command = "spotify-connect";
  else if (/^\/news(?:\s|$)/i.test(normalized) || /^(?:новости сегодня|главные новости сегодня|главное за сегодня|главные события дня|что произошло сегодня|что нового в мире|новости мира|новости россии|сводка новостей)(?:[.!?\s]|$)/i.test(normalized)) command = "news";
  else if (/^(?:музыка сегодня|музыкальные новости сегодня|новости музыки|дай новости музыки)(?:[.!?\s]|$)/i.test(normalized)) command = "music";
  else if (/^(?:кино сегодня|новости кино|новинки кино|кино)(?:[.!?\s]|$)/i.test(normalized)) command = "cinema";
  else if (/^(?:рок афиша ростов|рок концерты ростов|афиша рок концертов|концерты ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rock";
  else if (/^(?:новости ростова|ростов сегодня|ростов)(?:[.!?\s]|$)/i.test(normalized)) command = "rostov";
  else if (/^(?:топ 10|топ10|главные новости|новости дня|топ)(?:[.!?\s]|$)/i.test(normalized)) command = "top";
  else if (/^(?:всё|все новости|полный дайджест|дайджест)(?:[.!?\s]|$)/i.test(normalized)) command = "all";
  else if (/^(?:что посмотреть вечером|кино на выходные|триллер на вечер|детектив на вечер|фильм с неожиданной концовкой|посоветуй напряж[её]нный фильм|хочу криминальный фильм)(?:[.!?\s]|$)/i.test(normalized)) command = "film";
  else if (/^(?:сериал про расследование|криминальный сериал|детективный сериал|триллер сериал)(?:[.!?\s]|$)/i.test(normalized)) command = "series";
  else if (/^(?:\/(?:recommend|what-to-watch)|что посмотреть|посоветуй фильм и сериал|рекомендации|рекомендации на вечер)(?:[.!?\s]|$)/i.test(normalized)) command = "recommend";
  else if (/^(?:\/film|фильм на вечер|посоветуй фильм|подбери фильм|фильм)(?:[.!?\s]|$)/i.test(normalized) || /^(?:ещ[её]\s+)?(?:фильмы|кино)\s+ещ[её]$/i.test(normalized) || /^ещ[её]\s+фильмы$/i.test(normalized)) command = "film";
  else if (/^(?:русская музыка|российская музыка|русский рок|русский металл|русская подборка|\/music_ru)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:зарубежная музыка|иностранная музыка|зарубежный рок|зарубежный металл|зарубежная подборка|\/music_foreign)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:подключить spotify|spotify подключить|\/spotify)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify-connect";
  else if (/^(?:\/expand|расширь поиск|расширь жанры|смежные жанры)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:\/familiar|знакомые исполнители|включи знакомых исполнителей|новые треки знакомых)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:\/music_profile|\/music_recommend|\/similar(?:\s|$)|\/genre(?:\s|$)|мой музыкальный профиль|мой музыкальный вкус|музыкальный профиль|анализ музыки|spotify профиль|персональные рекомендации|подбери мне музыку|посоветуй музыку|что мне послушать|ещё|еще|ещё рекомендации|еще рекомендации|ещё музыку|еще музыку|другие варианты|следующую подборку)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:(?:похожее на|похоже на|музыка похожая на|найди похожее на|в стиле|жанр|подборка по жанру|музыка для настроения|настроение)\s+.+)$/i.test(normalized)) command = "spotify";
  else if (/^(?:музыка|подборка)\s+(?:для|на)\s+(?:тренировк|спорт|бег|работ|концентрац|уч[её]б|дорог|поездк|машин|ночн|мрач|т[её]мн|атмосфер|спокой|расслаб|отдых|энерг|бодр).+$/iu.test(normalized)) command = "spotify";
  else if (/^(?:включи|запусти|поставь|проиграй)\s+.+$/i.test(normalized) || /^(?:включи музыку|запусти музыку|проиграй музыку|пауза|останови|поставь на паузу|продолжи|возобнови|следующий трек|переключи трек|предыдущий трек|перемешай|включи перемешивание|что играет сейчас|громче|тише|громкость|звук|включи плейлист|мой плейлист|мои плейлисты|любимые треки|мои любимые|включи любимые|найди плейлист|поищи плейлист|подбери плейлист)(?:[.!?\s]|$)/i.test(normalized)) command = "spotify";
  else if (/^(?:\/series|посоветуй сериал|подбери сериал|сериал)(?:[.!?\s]|$)/i.test(normalized) || /^ещ[её]\s+сериалы$/i.test(normalized)) command = "series";

  if (!command) {
    await sendTelegram(botToken, chatId, "Не совсем понял запрос. Нажми /help — покажу, что умею, или выбери раздел на клавиатуре. Можно написать обычной фразой: «Что посмотреть?», «Включи Gojira», «Найти на Ozon» или «Сравнить цены».");
    return res.status(200).json({ ok: true, unsupported: true });
  }
  try {
    const reply = await handleCommand(command, chatId, text, { ...env, PROFILE_USER_ID: telegramUserId });
    let sent = false;
    if (Array.isArray(reply?.messages)) {
      sent = reply.messages.length > 0;
      for (const messagePayload of reply.messages) {
        const delivered = await sendTelegram(botToken, chatId, messagePayload);
        if (!delivered) { sent = false; break; }
      }
    } else {
      const telegramPayload = typeof reply === "string" ? reply : {
        text: reply.text,
        ...(reply.reply_markup ? { reply_markup: reply.reply_markup } : {})
      };
      sent = await sendTelegram(botToken, chatId, telegramPayload);
    }
    if (sent && typeof reply?.afterSend === "function") {
      try {
        await reply.afterSend();
      } catch (error) {
        console.error("Recommendation history save failed after delivery:", error?.name || "Error");
      }
    }
    return res.status(200).json({ ok: sent });
  } catch (error) {
    console.error("Telegram digest failed:", command, error?.name || "unknown");
    await sendTelegram(botToken, chatId, "Не удалось собрать этот раздел прямо сейчас. Попробуй повторить запрос немного позже.");
    return res.status(200).json({ ok: true });
  }
}


function createResponseAdapter() {
  let statusCode = 200;
  let body = "";
  const headers = new Headers();
  return {
    status(code) { statusCode = Number(code) || 200; return this; },
    setHeader(name, value) { headers.set(name, String(value)); return this; },
    json(value) {
      headers.set("Content-Type", "application/json; charset=utf-8");
      body = JSON.stringify(value);
      return this;
    },
    send(value) { body = String(value ?? ""); return this; },
    end(value = "") { body = String(value ?? ""); return this; },
    toResponse() { return new Response(body, { status: statusCode, headers }); }
  };
}

/** Adapt the original webhook logic to the Fetch API used by Cloudflare Workers. */
export async function handleTelegramWebhook(request, env, executionContext = null) {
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
  const runtimeEnv = { ...env, PUBLIC_BASE_URL: new URL(request.url).origin };
  try {
    await handler(req, res, runtimeEnv, executionContext);
  } catch (error) {
    // Never let an unexpected handler exception turn a Telegram update into
    // a webhook 500. Telegram retries 5xx responses and can build an update backlog.
    console.error("Telegram webhook unhandled failure:", error?.name || "Error",
      String(error?.message || "").slice(0, 160));
    const chatId = body?.message?.chat?.id;
    if (runtimeEnv.TELEGRAM_BOT_TOKEN && chatId) {
      try {
        await sendTelegram(runtimeEnv.TELEGRAM_BOT_TOKEN, chatId,
          "Временно не удалось обработать запрос. Попробуй ещё раз.");
      } catch (sendError) {
        console.error("Telegram fallback reply failed:", sendError?.name || "Error");
      }
    }
    return Response.json({ ok: true, handled: false });
  }
  return res.toResponse();
}
