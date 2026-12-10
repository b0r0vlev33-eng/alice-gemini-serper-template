import { getJson, putJson } from "./d1-store.js";

const CATALOG_KEY = "music-catalog/snapshot.json";
const ALT_WALL_GENRES = [
  "Alternative Metal", "Nu Metal", "Melodic Metalcore", "Metalcore",
  "Deathcore", "Melodic Death Metal", "Progressive Metalcore",
  "Post-Hardcore", "Mainstream Post-Hardcore", "Melodic Black Metal",
  "Black Metal", "Death Metal", "Progressive Metal", "Groove Metal",
  "Industrial Metal", "Folk Metal", "Hardcore", "Alternative Rock"
];
const SEED_ARTISTS = [
  ["Stigmata", ["Melodic Metalcore"]],
  ["Rashamba", ["Melodic Metalcore"]],
  ["NeoNate", ["Melodic Metalcore"]],
  ["My Autumn", ["Melodic Metalcore", "Deathcore"]],
  ["Scotch", ["Melodic Metalcore", "Mainstream Post-Hardcore"]],
  ["Kambodge", ["Melodic Metalcore", "Melodic Hardcore"]],
  ["Sumatra", ["Melodic Death Metal", "Progressive Deathcore"]],
  ["Inexist", ["Melodic Death Metal", "Modern Metal"]],
  ["Illidiance", ["Melodic Black Metal", "Electronic", "Industrial Metal"]],
  ["Second To Sun", ["Melodic Black Metal", "Black Metal"]],
  ["Eutonazia Kordax", ["Melodic Black Metal", "Symphonic Black Metal"]],
  ["Tvangeste", ["Melodic Black Metal", "Symphonic Black Metal"]],
  ["Absenth", ["Melodic Death Metal"]],
  ["Arcanum Sanctum", ["Melodic Death Metal"]],
  ["Sunless Rise", ["Melodic Death Metal"]],
  ["Skyglow", ["Progressive Death Metal"]],
  ["God Syndrome", ["Melodic Death Metal"]],
  ["Disdained Grace", ["Melodic Death Metal"]],
  ["Stielas Storhett", ["Black Metal"]],
  ["Alkonost", ["Folk Metal"]],
  ["Akado", ["Nu Metal", "Visual Kei"]],
  ["Tracktor Bowling", ["Alternative Rock", "Nu Metal"]],
  ["Evil Not Alone", ["Alternative Metal", "Nu Metal", "Rapcore"]],
  ["Психея", ["Alternative Metal", "Experimental"]],
  ["Таймсквер", ["Alternative Metal"]],
  ["Ауткаст", ["Alternative Metal"]],
  ["Ease of Disgust", ["Deathcore"]],
  ["Vector of Underground", ["Death Metal", "Experimental"]],
  ["Totem", ["Melodic Metalcore"]],
  ["Molecul", ["Nu Metal", "Electronic"]],
  ["AMATORY", ["Alternative Metal", "Modern Metal"]]
];

const normalize = value => String(value || "").replace(/&amp;/g, "&")
  .replace(/&#0*39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
  .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

function fetchWithTimeout(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, {
    headers: { "user-agent": "PersonalAssistantMusicCatalog/1.0 (+catalog refresh)" },
    signal: controller.signal
  }).finally(() => clearTimeout(timer));
}

export function parseAltwallGenreIndex(html) {
  const genres = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*genres\.php\?show=(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    const id = String(match[1]);
    if (name && name.length < 80 && !genres.has(id)) genres.set(id, { id, name });
  }
  return [...genres.values()];
}

export function parseAltwallGenreArtists(html, genreName) {
  const artists = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*(?:groups|group)\.php\?show=([^"'&]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    if (!name || name.length > 100 || /^(?:читать|далее|поиск|группы)$/i.test(name)) continue;
    const key = name.toLocaleLowerCase("ru");
    const current = artists.get(key) || { name, genres: [], sources: [] };
    if (!current.genres.includes(genreName)) current.genres.push(genreName);
    if (!current.sources.includes("Altwall")) current.sources.push("Altwall");
    artists.set(key, current);
  }
  return [...artists.values()];
}

export function parseDarksideBandNames(html) {
  const names = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*(?:\/bands\/|band\.php|bands\.php)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[1]);
    if (!name || name.length > 100 || name.length < 2) continue;
    if (/^(?:следующая|предыдущая|поиск|все группы|группы)$/i.test(name)) continue;
    names.set(name.toLocaleLowerCase("ru"), name);
  }
  return [...names.values()];
}

function mergeArtists(...collections) {
  const map = new Map();
  for (const artist of collections.flat()) {
    const name = normalize(artist?.name);
    if (!name) continue;
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const current = map.get(key) || { name, genres: [], sources: [], urls: [] };
    for (const genre of artist.genres || []) if (genre && !current.genres.includes(genre)) current.genres.push(genre);
    for (const source of artist.sources || []) if (source && !current.sources.includes(source)) current.sources.push(source);
    for (const url of artist.urls || []) if (url && !current.urls.includes(url)) current.urls.push(url);
    map.set(key, current);
  }
  return [...map.values()];
}

export function getSeedMusicCatalog() {
  return mergeArtists(SEED_ARTISTS.map(([name, genres]) => ({
    name, genres, sources: ["Altwall"], urls: ["https://altwall.net/genres.php"]
  })));
}

export async function refreshMusicCatalog(db, options = {}) {
  const timeoutMs = Math.max(1500, Math.min(10000, Number(options.timeoutMs) || 7000));
  const previous = await getJson(db, CATALOG_KEY, { artists: [], genres: [] }).catch(() => ({ artists: [], genres: [] }));
  const diagnostics = { attempted: [], succeeded: [], failed: [] };
  let artists = getSeedMusicCatalog();
  let genres = [];

  try {
    diagnostics.attempted.push("Altwall");
    const response = await fetchWithTimeout("https://altwall.net/genres.php", timeoutMs);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const html = await response.text();
    const discoveredGenres = parseAltwallGenreIndex(html);
    genres = discoveredGenres;
    diagnostics.succeeded.push("Altwall:genres");
    const selected = discoveredGenres.filter(item => ALT_WALL_GENRES.some(name =>
      name.toLocaleLowerCase("en") === item.name.toLocaleLowerCase("en")
    )).slice(0, 10);
    const pages = await Promise.all(selected.map(async genre => {
      try {
        const page = await fetchWithTimeout("https://altwall.net/genres.php?show=" + encodeURIComponent(genre.id), timeoutMs);
        if (!page.ok) throw new Error("HTTP " + page.status);
        return parseAltwallGenreArtists(await page.text(), genre.name);
      } catch (error) {
        diagnostics.failed.push("Altwall:" + genre.name + ":" + (error?.name || "Error"));
        return [];
      }
    }));
    artists = mergeArtists(artists, ...pages);
    if (pages.some(page => page.length)) diagnostics.succeeded.push("Altwall:artists");
  } catch (error) {
    diagnostics.failed.push("Altwall:" + (error?.name || "Error"));
  }

  try {
    diagnostics.attempted.push("DARKSIDE");
    const response = await fetchWithTimeout("https://www.darkside.ru/bands/", timeoutMs);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const names = parseDarksideBandNames(await response.text());
    artists = mergeArtists(artists, names.map(name => ({
      name, genres: [], sources: ["DARKSIDE"], urls: ["https://www.darkside.ru/bands/"]
    })));
    diagnostics.succeeded.push("DARKSIDE:" + names.length);
  } catch (error) {
    diagnostics.failed.push("DARKSIDE:" + (error?.name || "Error"));
  }

  const mergedArtists = mergeArtists(previous.artists || [], artists);
  const mergedGenres = [...new Map([...(previous.genres || []), ...genres]
    .map(item => [String(item.id || item.name), item])).values()];
  const snapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    artists: mergedArtists.slice(0, 6000),
    genres: mergedGenres.slice(0, 500),
    diagnostics
  };
  if (db) await putJson(db, CATALOG_KEY, snapshot);
  return {
    updatedAt: snapshot.updatedAt,
    artistCount: snapshot.artists.length,
    genreCount: snapshot.genres.length,
    newlyFoundArtists: Math.max(0, snapshot.artists.length - (previous.artists || []).length),
    diagnostics
  };
}

export async function getMusicCatalogArtists(db, options = {}) {
  const snapshot = await getJson(db, CATALOG_KEY, null).catch(() => null);
  const all = mergeArtists(getSeedMusicCatalog(), snapshot?.artists || []);
  const wanted = new Set((options.genres || []).map(value => String(value).toLocaleLowerCase("ru")));
  const filtered = wanted.size
    ? all.filter(artist => artist.genres.some(genre => {
        const candidate = genre.toLocaleLowerCase("ru").replace(/ё/g, "е");
        return [...wanted].some(term => {
          const wantedTerm = term.replace(/ё/g, "е");
          return candidate === wantedTerm ||
            (wantedTerm.length >= 5 && candidate.includes(wantedTerm)) ||
            (candidate.length >= 5 && wantedTerm.includes(candidate));
        });
      }))
    : all;
  return filtered.slice(0, Math.max(1, Math.min(6000, Number(options.limit) || 120)));
}

export async function getMusicCatalogArtist(db, artistName) {
  const wanted = normalize(artistName).toLocaleLowerCase("ru").replace(/ё/g, "е");
  if (!wanted) return null;
  const artists = await getMusicCatalogArtists(db, { limit: 6000 });
  return artists.find(item => item.name.toLocaleLowerCase("ru").replace(/ё/g, "е") === wanted) || null;
}
