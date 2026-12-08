import { getJson, putJson } from "./d1-store.js";

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const TMDB_BASE = "https://api.themoviedb.org/3";
const GENRES = {
  movie: "53|80|9648|27",
  tv: "80|9648|53|27"
};
const EXCLUDED_GENRES = "14,16,10751,10749";

export function normalizeCinemaTitle(value) {
  return String(value || "").toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function itemTitle(item) {
  return item.title || item.name || "";
}

function itemOriginalTitle(item) {
  return item.original_title || item.original_name || "";
}

function itemYear(item) {
  const date = item.release_date || item.first_air_date || "";
  const year = Number(String(date).slice(0, 4));
  return Number.isFinite(year) && year > 1800 ? year : null;
}

export function mapTmdbResult(item, type) {
  const title = itemTitle(item).trim();
  if (!title || !item.id) return null;
  const year = itemYear(item);
  return {
    source: "tmdb",
    tmdbId: Number(item.id),
    recommendationId: "tmdb:" + type + ":" + String(item.id),
    type: type === "movie" ? "film" : "series",
    title,
    originalTitle: itemOriginalTitle(item),
    year,
    tmdbRating: Number.isFinite(Number(item.vote_average)) ? Number(item.vote_average.toFixed(1)) : null,
    voteCount: Number(item.vote_count || 0),
    description: String(item.overview || "").trim(),
    why: "Подобрано по жанрам триллера, детектива, криминала и ужасов; фэнтези исключено.",
  };
}

export function filterUnseenTmdb(items, history = [], recentIds = []) {
  const watchedImdb = new Set(history.map(item => String(item.imdbId || "")).filter(Boolean));
  const watchedTitles = new Set();
  for (const item of history) {
    const year = Number(item.year || 0);
    for (const title of [item.title, item.originalTitle]) {
      const normalized = normalizeCinemaTitle(title);
      if (normalized) watchedTitles.add(normalized + "|" + year);
    }
  }
  const recent = new Set(recentIds.map(String));
  return items.filter(item => {
    const id = String(item.recommendationId || "");
    if (!id || recent.has(id)) return false;
    if (item.imdbId && watchedImdb.has(String(item.imdbId))) return false;
    const year = Number(item.year || 0);
    const titles = [item.title, item.originalTitle].map(normalizeCinemaTitle).filter(Boolean);
    return !titles.some(title => watchedTitles.has(title + "|" + year));
  });
}

async function fetchPage(type, page, apiKey) {
  const params = new URLSearchParams({
    api_key: apiKey,
    language: "ru-RU",
    include_adult: "false",
    sort_by: "vote_average.desc",
    "vote_average.gte": "6.4",
    "vote_average.lte": "7.9",
    "vote_count.gte": "70",
    with_genres: GENRES[type],
    without_genres: EXCLUDED_GENRES,
    page: String(page)
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch(TMDB_BASE + "/discover/" + type + "?" + params, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error("TMDB HTTP " + response.status);
    const data = await response.json();
    return Array.isArray(data.results) ? data.results : [];
  } finally {
    clearTimeout(timer);
  }
}

async function loadType(type, env, db) {
  const apiKey = env?.TMDB_API_KEY;
  if (!apiKey) return [];
  const cacheKey = "cinema/tmdb-catalogue/" + type + ".json";
  try {
    const cached = await getJson(db, cacheKey, null);
    if (cached?.expiresAt > Date.now() && Array.isArray(cached.items)) return cached.items;
  } catch (error) {
    console.warn("TMDB cache read failed", error?.name || "Error");
  }

  try {
    const pages = await Promise.all([1, 2, 3].map(page => fetchPage(type, page, apiKey).catch(error => {
      console.warn("TMDB page unavailable", type, page, error?.name || "Error");
      return [];
    })));
    const items = pages.flat().map(item => mapTmdbResult(item, type)).filter(Boolean);
    const unique = [...new Map(items.map(item => [item.recommendationId, item])).values()];
    await putJson(db, cacheKey, {
      fetchedAt: Date.now(),
      expiresAt: Date.now() + CACHE_TTL_MS,
      items: unique
    });
    return unique;
  } catch (error) {
    console.warn("TMDB catalogue unavailable", type, error?.name || "Error");
    return [];
  }
}

export async function getDynamicCinemaRecommendations(kind, env, db, history, recentIds = []) {
  if (!env?.TMDB_API_KEY || !db) return [];
  const types = kind === "film" ? ["movie"] : kind === "series" ? ["tv"] : ["movie", "tv"];
  const groups = await Promise.all(types.map(type => loadType(type, env, db)));
  return filterUnseenTmdb(groups.flat(), history, recentIds);
}
