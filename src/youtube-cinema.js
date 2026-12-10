import { getJson, putJson } from "./d1-store.js";

const SERPER_ENDPOINT = "https://google.serper.dev/search";
const REVIEW_CACHE_MS = 14 * 24 * 60 * 60 * 1000;
const LIST_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const CURATED_FALLBACK_FILM = [{
  title: "Скандинавский нуар: самые захватывающие детективы последних лет — MATERIA X (2025)",
  snippet: "Русскоязычная подборка скандинавских детективов и нуарных историй; в видео есть и фильмы, и сериалы.",
  url: "https://www.youtube.com/watch?v=YszSA07HS3c"
}];

function clean(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ").trim();
}
function normalize(value) {
  return clean(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function titleSimilarity(expected, actual) {
  const wanted = [...new Set(normalize(expected).split(" ").filter(token => token.length > 1))];
  const found = new Set(normalize(actual).split(" ").filter(token => token.length > 1));
  if (!wanted.length) return 0;
  return wanted.filter(token => found.has(token)).length / wanted.length;
}
function safeYoutubeLink(value) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)youtube\.com$/i.test(url.hostname) && !/(^|\.)youtu\.be$/i.test(url.hostname)) return "";
    if (url.hostname.endsWith("youtu.be")) {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? "https://www.youtube.com/watch?v=" + id : "";
    }
    if (url.pathname === "/watch" && /^[A-Za-z0-9_-]{11}$/.test(url.searchParams.get("v") || "")) {
      return "https://www.youtube.com/watch?v=" + url.searchParams.get("v");
    }
    if (url.pathname === "/playlist" && url.searchParams.get("list")) {
      return "https://www.youtube.com/playlist?list=" + encodeURIComponent(url.searchParams.get("list"));
    }
    return "";
  } catch { return ""; }
}

export function parseYoutubeReviewResults(item, organic = []) {
  const titles = [item?.title, item?.originalTitle].map(clean).filter(Boolean);
  return (Array.isArray(organic) ? organic : []).map(result => {
    const url = safeYoutubeLink(result?.link);
    if (!url || url.includes("/playlist?")) return null;
    const title = clean(result?.title);
    const snippet = clean(result?.snippet);
    const similarity = Math.max(...titles.map(expected => titleSimilarity(expected, title + " " + snippet)));
    const hasReviewSignal = /обзор|реценз|разбор|review|explained|analysis|впечатлен|мнение/i.test(title + " " + snippet);
    if (!title || similarity < 0.45 || !hasReviewSignal) return null;
    const combined = title + " " + snippet;
    const positive = /шедевр|отличн|сильн(?:ый|ая|ое)|рекоменд|понравил|masterpiece|excellent|great film|must watch|highly recommend/i.test(combined);
    const negative = /разочар|слаб(?:ый|ая|ое)|провал|переоцен|не понрав|скучн|disappoint|boring|overrated|poor film/i.test(combined);
    return {
      title, snippet: snippet.slice(0, 360), url, similarity,
      tone: positive && negative ? "mixed" : positive ? "positive" : negative ? "negative" : "neutral"
    };
  }).filter(Boolean)
    .sort((a, b) => b.similarity - a.similarity)
    .filter((item, index, all) => all.findIndex(other => other.url === item.url) === index)
    .slice(0, 2);
}

export function parseYoutubeCuratedResults(organic = []) {
  return (Array.isArray(organic) ? organic : []).map(result => {
    const url = safeYoutubeLink(result?.link);
    if (!url) return null;
    const title = clean(result?.title);
    const snippet = clean(result?.snippet);
    const isCuratedTitle = /подборк|топ\s*\d|лучши.{0,45}(?:фильмы|фильмов|триллеры|триллеров|детективы|детективов|сериалы|сериалов)|(?:best|top)\s*\d?.{0,55}(?:movies|films|thrillers|detectives|series)|(?:movies|films|thrillers|series).{0,30}(?:list|ranking)/i.test(title);
    if (!isCuratedTitle || /full movie|полный фильм|hd 20\d{2}|лучший.{0,40}(?:фильм|триллер|детектив|сериал)\s*20\d{2}/i.test(title)) return null;
    return { title, snippet: snippet.slice(0, 260), url };
  }).filter(Boolean)
    .filter((item, index, all) => all.findIndex(other => other.url === item.url) === index)
    .slice(0, 3);
}

async function serperSearch(query, apiKey) {
  const response = await fetch(SERPER_ENDPOINT, {
    method: "POST",
    headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, gl: "ru", hl: "ru", num: 8 }),
    signal: AbortSignal.timeout(6500)
  });
  if (!response.ok) throw new Error("YouTube discovery search HTTP " + response.status);
  return response.json();
}

function itemCacheId(item) {
  return String(item?.tmdbId || item?.kinopoiskId || item?.id || item?.title || "unknown")
    .replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
}

export async function attachYoutubeCinemaContext(items, kind, env = {}, db) {
  if (!Array.isArray(items) || !items.length || !env.SERPER_API_KEY) {
    return { items: items || [], curated: [], enabled: false };
  }
  const selected = items.slice(0, 3);
  const enriched = await Promise.all(selected.map(async item => {
    const cacheKey = "cinema/youtube-reviews/" + (item.type === "series" ? "series/" : "film/") + itemCacheId(item) + ".json";
    try {
      const cached = await getJson(db, cacheKey, null).catch(() => null);
      if (cached?.expiresAt > Date.now()) return { ...item, youtubeReviews: cached.reviews || [] };
      const title = clean(item.title);
      const originalTitle = clean(item.originalTitle);
      const query = 'site:youtube.com/watch "' + title + '" "' + String(item.year || "") +
        '" (обзор OR рецензия OR разбор OR review)';
      const data = await serperSearch(query, env.SERPER_API_KEY);
      const reviews = parseYoutubeReviewResults(item, data?.organic);
      await putJson(db, cacheKey, { expiresAt: Date.now() + REVIEW_CACHE_MS, reviews }).catch(() => {});
      return { ...item, youtubeReviews: reviews };
    } catch (error) {
      console.warn("YouTube film review search unavailable:", error?.name || "Error");
      return { ...item, youtubeReviews: [] };
    }
  }));
  let curated = [];
  const curatedKey = "cinema/youtube-curated/" + (kind === "series" ? "series" : "film") + ".json";
  try {
    const cached = await getJson(db, curatedKey, null).catch(() => null);
    if (cached?.expiresAt > Date.now() && Array.isArray(cached.items) && cached.items.length) curated = parseYoutubeCuratedResults(cached.items);
    if (!curated.length) {
      const query = kind === "series"
        ? 'site:youtube.com/watch ("лучшие детективные сериалы" OR "best crime series") подборка'
        : 'site:youtube.com/watch ("лучшие криминальные триллеры" OR "лучшие детективные фильмы" OR "best crime thriller movies") подборка';
      const data = await serperSearch(query, env.SERPER_API_KEY);
      curated = parseYoutubeCuratedResults(data?.organic);
      if (!curated.length) {
        const fallbackQueries = kind === "series"
          ? [
              'site:youtube.com/watch "top 10 crime series" OR "10 лучших детективных сериалов"',
              'site:youtube.com/watch "лучшие детективные сериалы" подборка список'
            ]
          : [
              'site:youtube.com/watch "лучшие психологические триллеры" OR "скандинавские детективы" лучшие фильмы',
              'site:youtube.com/watch "криминальные боевики" "21 фильм" OR "лучшие криминальные фильмы"'
            ];
        for (const fallbackQuery of fallbackQueries) {
          const fallback = await serperSearch(fallbackQuery, env.SERPER_API_KEY);
          curated = parseYoutubeCuratedResults(fallback?.organic);
          if (curated.length) break;
        }
      }
      if (!curated.length && kind !== "series") curated = CURATED_FALLBACK_FILM;
      const cacheTtl = curated.length ? LIST_CACHE_MS : 12 * 60 * 60 * 1000;
      await putJson(db, curatedKey, { expiresAt: Date.now() + cacheTtl, items: curated }).catch(() => {});
    }
  } catch (error) {
    console.warn("YouTube curated list search unavailable:", error?.name || "Error");
  }
  const byKey = new Map(enriched.map(item => [itemCacheId(item), item]));
  return {
    items: items.map(item => byKey.get(itemCacheId(item)) || item),
    curated,
    enabled: true
  };
}
