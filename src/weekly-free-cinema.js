import { getJson, putJson } from "./d1-store.js";
import { resolveTelegramChatId } from "./telegram-destination.js";
import { VIEWING_HISTORY } from "../api/_viewing-data.js";
const TMDB_API = "https://api.themoviedb.org/3";
const TELEGRAM_TIMEOUT_MS = 8000;
const MAX_CANDIDATES = 14;
const MAX_RESULTS = 7;

function normalizeTitle(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^a-z0-9а-я]+/gi, " ").trim().replace(/\s+/g, " ");
}

export function isInViewingHistory(item, history = VIEWING_HISTORY) {
  const kind = item?.kind === "tv" || item?.kind === "series" ? "series" : "film";
  const year = String(item?.year || "").slice(0, 4);
  const wanted = new Set([item?.title, item?.originalTitle].map(normalizeTitle).filter(Boolean));
  if (!year || !wanted.size) return false;
  return history.some(entry => {
    const entryKind = entry?.type === "series" ? "series" : "film";
    if (entryKind !== kind || String(entry?.year || "").slice(0, 4) !== year) return false;
    return [entry?.title, entry?.originalTitle].map(normalizeTitle).some(title => title && wanted.has(title));
  });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

async function fetchJson(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function providerList(region) {
  if (!region || typeof region !== "object") return [];
  const free = Array.isArray(region.free) ? region.free.map(item => ({ ...item, access: "Бесплатно" })) : [];
  const ads = Array.isArray(region.ads) ? region.ads.map(item => ({ ...item, access: "Бесплатно с рекламой" })) : [];
  const seen = new Set();
  return [...free, ...ads].filter(item => {
    const key = String(item.provider_id || item.provider_name || "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function extractFreeProviders(payload) {
  const regions = payload?.results || {};
  const output = [];
  for (const [code, label] of [["DE", "Германия"], ["RU", "Россия"]]) {
    const region = regions[code];
    const providers = providerList(region);
    if (!providers.length) continue;
    output.push({
      code,
      label,
      providers: providers.map(item => ({ name: String(item.provider_name || "Платформа"), access: item.access })),
      url: /^https:\/\//i.test(String(region?.link || "")) ? region.link : ""
    });
  }
  return output;
}

function candidateScore(item, kind) {
  const genres = new Set((item.genre_ids || []).map(Number));
  const fit = (genres.has(53) ? 5 : 0) + (genres.has(80) ? 4 : 0) +
    (genres.has(9648) ? 3 : 0) + (genres.has(18) ? 1 : 0) + (genres.has(27) ? 1.25 : 0);
  const text = String(item.title || "") + " " + String(item.originalTitle || "") + " " + String(item.overview || "");
  const investigationFit = [
    /\b(serial killer|serial murderer|manhunt|cold case|crime scene|murder investigation|true crime)\b|серийн(?:ый|ого)\s+убийц|маньяк|охот[аы]\s+на\s+преступник/iu,
    /\b(missing person|missing girl|missing child|disappearance|kidnapp?ing|abduction)\b|пропавш(?:ий|ая|его|ей)|исчезновени|похищени/iu,
    /\b(investigation|detective|detectives|investigator|unsolved|forensic)\b|расследован|детектив|следств|нераскрыт/iu,
    /\b(murder|homicide|serial)\b|убийств|убийц|расправ/iu
  ].filter(pattern => pattern.test(text)).length * 1.1;
  const rating = Number(item.vote_average || 0);
  const votes = Number(item.vote_count || 0);
  const confidence = votes / (votes + 250);
  const supernatural = genres.has(14) || genres.has(878) || genres.has(10765);
  return rating * (0.65 + confidence * 0.35) + fit + Math.min(4, investigationFit) - (supernatural ? 8 : 0) + (kind === "movie" ? 0.2 : 0);
}

export function buildWeeklyCinemaDiscoverParams(kind, apiKey) {
  return new URLSearchParams({
    api_key: apiKey,
    language: "ru-RU",
    sort_by: "popularity.desc",
    "vote_average.gte": "5.0",
    "vote_count.gte": "150",
    include_adult: "false",
    with_genres: kind === "movie" ? "80|53|9648|27" : "80|9648|18|27",
    without_genres: kind === "movie" ? "14,878" : "10765",
    page: "1"
  });
}

async function discover(kind, apiKey) {
  const params = buildWeeklyCinemaDiscoverParams(kind, apiKey);
  const data = await fetchJson(TMDB_API + "/discover/" + kind + "?" + params);
  return (Array.isArray(data.results) ? data.results : []).map(item => ({
    ...item,
    kind,
    title: String(kind === "movie" ? item.title || "" : item.name || ""),
    originalTitle: String(kind === "movie" ? item.original_title || "" : item.original_name || ""),
    year: String(kind === "movie" ? item.release_date || "" : item.first_air_date || "").slice(0, 4)
  })).filter(item => item.title && item.id);
}

async function getWatchProviders(item, apiKey) {
  const payload = await fetchJson(TMDB_API + "/" + item.kind + "/" + encodeURIComponent(item.id) +
    "/watch/providers?" + new URLSearchParams({ api_key: apiKey }), 4000);
  return extractFreeProviders(payload);
}

function renderItem(item, index) {
  const regions = item.availability.map(region => {
    const names = region.providers.map(provider => provider.name + (provider.access === "Бесплатно с рекламой" ? " (с рекламой)" : "")).join(", ");
    const link = region.url ? ' · <a href="' + escapeHtml(region.url) + '">открыть варианты</a>' : "";
    return region.label + (region.isNew ? " · 🆕 новое" : "") + ": " + escapeHtml(names) + link;
  }).join("\n");
  const title = escapeHtml(item.title);
  const original = item.originalTitle && item.originalTitle !== item.title ? "\n<i>" + escapeHtml(item.originalTitle) + "</i>" : "";
  const type = item.kind === "movie" ? "Фильм" : "Сериал";
  const year = item.year ? " (" + escapeHtml(item.year) + ")" : "";
  const rating = Number(item.vote_average || 0).toFixed(1);
  const overview = escapeHtml(String(item.overview || "Краткое описание пока недоступно.").slice(0, 240));
  const tmdbUrl = "https://www.themoviedb.org/" + (item.kind === "movie" ? "movie/" : "tv/") + encodeURIComponent(item.id);
  return index + ". <b>" + title + "</b>" + year + " · " + type + "\n⭐ TMDB: " + rating + "/10" + original +
    "\n" + overview + "\n<b>Бесплатно доступен:</b> " + regions +
    '\n<a href="' + tmdbUrl + '">Карточка и описание</a>';
}

export function identifyNewFreeAvailability(items, previousKeys = [], initialized = false) {
  const previous = new Set(Array.isArray(previousKeys) ? previousKeys : []);
  const currentKeys = [];
  const annotated = items.map(item => {
    let isNewFree = false;
    const availability = item.availability.map(region => {
      const key = String(item.kind) + ":" + String(item.id) + ":" + String(region.code);
      currentKeys.push(key);
      const isNew = initialized && !previous.has(key);
      if (isNew) isNewFree = true;
      return { ...region, isNew };
    });
    return { ...item, availability, isNewFree };
  });
  return { items: annotated, currentKeys: [...new Set(currentKeys)] };
}

export function buildWeeklyFreeCinemaMessage(items, now = new Date()) {
  const date = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long", year: "numeric" }).format(now);
  const hasNew = items.some(item => item.isNewFree);
  const heading = "<b>🎬 " + (hasNew ? "Новые бесплатные поступления" : "Кино на выходные · бесплатно") + " · " + escapeHtml(date) + "</b>\nПодборка криминальных триллеров, детективов и расследований. Новые появления в бесплатных каталогах отмечены 🆕. Проверка: Германия и Россия. Платная подписка и аренда не считаются бесплатным доступом.\n";
  if (!items.length) return heading + "\nНа этой неделе TMDB не подтвердил подходящие бесплатные варианты в проверенных регионах. Не подменяю их платными фильмами.";
  const disclaimer = "\n\nДоступность меняется по лицензиям — перед просмотром открой страницу платформы. Рейтинг указан по TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.";
  let message = heading;
  for (const block of items.slice(0, MAX_RESULTS).map(renderItem)) {
    const next = message + "\n\n" + block;
    if ((next + disclaimer).length > 3900) break;
    message = next;
  }
  return message + disclaimer;
}

async function sendTelegram(botToken, chatId, text) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    return response.ok && data?.ok === true;
  } finally {
    clearTimeout(timer);
  }
}

export async function getWeeklyFreeCinemaSnapshot(apiKey, previousKeys = [], initialized = false, options = {}) {
  const maxCandidates = Math.max(1, Math.min(MAX_CANDIDATES, Number(options.maxCandidates) || MAX_CANDIDATES));
  const maxResults = Math.max(1, Math.min(MAX_RESULTS, Number(options.maxResults) || MAX_RESULTS));
  const [movies, series] = await Promise.all([discover("movie", apiKey), discover("tv", apiKey)]);
  const discovered = [...movies, ...series];
  const unseen = discovered.filter(item => !isInViewingHistory(item));
  const watchedExcludedCount = discovered.length - unseen.length;
  const candidates = unseen
    .sort((a, b) => candidateScore(b, b.kind) - candidateScore(a, a.kind))
    .slice(0, maxCandidates);
  const checked = await Promise.all(candidates.map(async item => {
    try {
      const availability = await getWatchProviders(item, apiKey);
      return availability.length ? { ...item, availability } : null;
    } catch (error) {
      console.warn("Free streaming availability lookup failed:", item.kind, item.id, error?.name || "Error");
      return null;
    }
  }));
  const available = checked.filter(Boolean).sort((a, b) => candidateScore(b, b.kind) - candidateScore(a, a.kind));
  const comparison = identifyNewFreeAvailability(available, previousKeys, initialized);
  const selected = comparison.items
    .sort((a, b) =>
      Number(b.kind === "movie") - Number(a.kind === "movie") ||
      Number(b.isNewFree) - Number(a.isNewFree) ||
      candidateScore(b, b.kind) - candidateScore(a, a.kind)
    )
    .slice(0, maxResults);
  const newTitles = selected.filter(item => item.isNewFree);
  return {
    candidatesDiscovered: discovered.length,
    watchedExcludedCount,
    candidatesChecked: candidates.length,
    availableCount: available.length,
    freeTitles: selected.length,
    newFreeTitles: newTitles.length,
    currentKeys: comparison.currentKeys,
    items: selected,
    message: buildWeeklyFreeCinemaMessage(selected)
  };
}

export async function handleWeeklyFreeCinema(request, env = {}) {
  if (request.method !== "GET" && request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }
  if (!env.CRON_SECRET) return Response.json({ ok: false, error: "CRON_SECRET is not configured" }, { status: 503 });
  if (request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!env.TMDB_API_KEY) return Response.json({ ok: false, error: "TMDB_API_KEY is not configured" }, { status: 503 });
  const chatId = await resolveTelegramChatId(env);
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) {
    return Response.json({ ok: false, error: "Telegram credentials are not configured" }, { status: 503 });
  }

  try {
    let previous = { knownKeys: [], initializedAt: "" };
    if (env.DB) {
      previous = await getJson(env.DB, "cinema/free-provider-state.json", previous).catch(() => previous);
    }
    const snapshot = await getWeeklyFreeCinemaSnapshot(
      env.TMDB_API_KEY,
      previous.knownKeys,
      Boolean(previous.initializedAt)
    );
    const sent = await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, snapshot.message);
    if (!sent) return Response.json({ ok: false, error: "Telegram delivery failed" }, { status: 502 });
    if (env.DB && snapshot.currentKeys.length) {
      await putJson(env.DB, "cinema/free-provider-state.json", {
        knownKeys: snapshot.currentKeys,
        initializedAt: previous.initializedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }).catch(error => console.warn("Free cinema history could not be saved:", error?.name || "Error"));
    }
    return Response.json({
      ok: true, sent: true,
      candidatesChecked: snapshot.candidatesChecked,
      freeTitles: snapshot.freeTitles,
      newFreeTitles: snapshot.newFreeTitles
    });
  } catch (error) {
    console.error("Weekly free cinema digest failed:", error?.name || "Error");
    return Response.json({ ok: false, error: "Cinema digest generation failed" }, { status: 500 });
  }
}
