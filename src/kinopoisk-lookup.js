import { getJson, putJson } from "./d1-store.js";

const SERPER_ENDPOINT = "https://google.serper.dev/search";
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function normalizeTitle(value) {
  return String(value || "")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function titleMatchScore(expected, candidate) {
  const wanted = normalizeTitle(expected).split(" ").filter(token => token.length > 1);
  const found = new Set(normalizeTitle(candidate).split(" ").filter(token => token.length > 1));
  if (!wanted.length || !found.size) return 0;
  const matches = wanted.filter(token => found.has(token)).length;
  return matches / new Set(wanted).size;
}

function safeKinopoiskLink(value, expectedType) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)kinopoisk\.ru$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/(film|series)\/(\d+)\/?$/i);
    if (!match) return null;
    const type = match[1].toLowerCase();
    if (expectedType === "film" && type !== "film") return null;
    if (expectedType === "series" && type !== "series") return null;
    return {
      id: match[2],
      type,
      url: "https://www.kinopoisk.ru/" + type + "/" + match[2] + "/"
    };
  } catch {
    return null;
  }
}

function extractKinopoiskRating(value) {
  const text = String(value || "");
  const patterns = [
    /рейтинг\s+(?:на\s+)?кинопоиск[еа]?\s*[:—-]?\s*([0-9][,.][0-9])/iu,
    /кинопоиск\s*[:—-]\s*([0-9][,.][0-9])/iu,
    /kp\s*[:—-]\s*([0-9][,.][0-9])/iu
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const rating = Number(match[1].replace(",", "."));
      if (rating >= 1 && rating <= 10) return rating;
    }
  }
  return null;
}

export function parseKinopoiskResult(item, results = []) {
  const expectedType = item?.type === "series" ? "series" : "film";
  const expectedYear = String(item?.year || "").slice(0, 4);
  const expectedTitles = [item?.title, item?.originalTitle].filter(Boolean);
  const candidates = (Array.isArray(results) ? results : []).map(result => {
    const link = safeKinopoiskLink(result?.link, expectedType);
    if (!link) return null;
    const title = String(result?.title || "");
    const snippet = String(result?.snippet || "");
    const score = Math.max(...expectedTitles.map(value => titleMatchScore(value, title)));
    if (score < 0.7) return null;
    const titleYears = [...title.matchAll(/\b(?:19|20)\d{2}\b/g)].map(match => match[0]);
    if (expectedYear && titleYears.length && !titleYears.includes(expectedYear)) return null;
    return {
      kinopoiskId: link.id,
      kinopoiskUrl: link.url,
      kpRating: extractKinopoiskRating(title + " " + snippet),
      matchScore: score
    };
  }).filter(Boolean);
  candidates.sort((a, b) => b.matchScore - a.matchScore || Number(Boolean(b.kpRating)) - Number(Boolean(a.kpRating)));
  if (!candidates.length) return null;
  const { matchScore, ...metadata } = candidates[0];
  return metadata;
}

async function searchKinopoisk(item, apiKey) {
  const section = item?.type === "series" ? "series" : "film";
  const titles = [...new Set([item?.title, item?.originalTitle].map(value => String(value || "").trim()).filter(Boolean))];
  if (!titles.length) return null;
  let best = null;
  for (const title of titles) {
    const query = 'site:kinopoisk.ru/' + section + '/ "' + title + '" ' + String(item?.year || "") + " рейтинг";
    const response = await fetch(SERPER_ENDPOINT, {
      method: "POST",
      headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ q: query, gl: "ru", hl: "ru", num: 5 }),
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new Error("Kinopoisk lookup HTTP " + response.status);
    const data = await response.json();
    const match = parseKinopoiskResult(item, data?.organic);
    if (match?.kpRating) return match;
    if (match && !best) best = match;
  }
  return best;
}

export async function attachKinopoiskMetadata(items, env = {}, db) {
  if (!env.SERPER_API_KEY || !Array.isArray(items) || !items.length) return items || [];
  return Promise.all(items.map(async item => {
    const key = "cinema/kinopoisk-cache/" + (item.type === "series" ? "series" : "film") + "/" +
      String(item.tmdbId || item.id || "").replace(/[^a-zA-Z0-9_-]/g, "") + ".json";
    if (!item.tmdbId && !item.id) return item;
    try {
      const cached = await getJson(db, key, null).catch(() => null);
      let metadata = cached?.expiresAt > Date.now() ? cached.metadata : undefined;
      if (metadata === undefined) {
        metadata = await searchKinopoisk(item, env.SERPER_API_KEY).catch(error => {
          console.warn("Kinopoisk lookup unavailable:", error?.name || "Error");
          return null;
        });
        const ttl = metadata ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
        await putJson(db, key, { expiresAt: Date.now() + ttl, metadata }).catch(() => {});
      }
      return metadata ? { ...item, ...metadata } : item;
    } catch (error) {
      console.warn("Kinopoisk metadata cache unavailable:", error?.name || "Error");
      return item;
    }
  }));
}
