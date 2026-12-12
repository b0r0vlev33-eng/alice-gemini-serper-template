import { getJson, putJson } from "./d1-store.js";
import { searchWebResults } from "./search-provider.js";
import { scoreMusicDiscoveryTrack } from "./recommendation-scoring.js";
import { maybeSyncYandexMusicProfile, searchYandexMusicTracks, syncYandexMusicProfile } from "./yandex-music.js";
import { findUserProfile, syncMusicLibraryPreferences } from "./user-profile.js";
import { getMusicCatalogArtist, getMusicCatalogArtists, getMusicCatalogStats } from "./music-catalog.js";

const SPOTIFY = "https://api.spotify.com/v1";
const AUTH = "https://accounts.spotify.com";
const SPOTIFY_RATE_LIMIT_KEY = "spotify-api/rate-limit.json";
let spotifyRateLimitedUntil = 0;
// Cache the short-lived access token per D1 binding and coalesce concurrent
// refreshes. This avoids an OAuth round-trip on every Alice/Telegram command.
const spotifyTokenCache = new WeakMap();
const spotifyTokenRefreshes = new WeakMap();
const SCOPES = [
  "user-read-playback-state", "user-modify-playback-state",
  "user-read-currently-playing", "playlist-read-private",
  "playlist-read-collaborative", "user-library-read",
  "user-read-private", "user-top-read", "user-read-recently-played"
].join(" ");

function requiredEnv(name, env = {}) {
  const value = env[name];
  if (!value) throw new Error(`Не настроена переменная ${name} в Cloudflare Worker.`);
  return value;
}

function base64Encode(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function spotifyFetch(url, options = {}) {
  const timeoutMs = Math.max(500, Number(options.timeoutMs) || 15000);
  const fetchOptions = { ...options };
  delete fetchOptions.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...fetchOptions, signal: options.signal || controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function spotifyRequest(path, accessToken, options = {}) {
  const fast = options.fast === true;
  const requestOptions = { ...options, timeoutMs: Number(options.timeoutMs) || (fast ? 2200 : 15000) };
  delete requestOptions.fast;
  if (Date.now() < spotifyRateLimitedUntil) {
    const blocked = new Error("Spotify временно ограничил запросы. Использую резервный каталог Яндекс Музыки.");
    blocked.status = 429;
    blocked.retryAfter = Math.ceil((spotifyRateLimitedUntil - Date.now()) / 1000);
    throw blocked;
  }
  let response;
  const maxAttempts = fast ? 1 : 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    response = await spotifyFetch(`${SPOTIFY}${path}`, {
      ...requestOptions,
      headers: { Authorization: `Bearer ${accessToken}`, ...(requestOptions.headers || {}) }
    });
    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get("Retry-After"));
      if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
        spotifyRateLimitedUntil = Math.max(spotifyRateLimitedUntil, Date.now() + retryAfterSeconds * 1000);
      }
    } else if (response.status >= 500) {
      // Spotify catalog outages are not user errors. Open a short circuit so
      // the same recommendation request can use Deezer/Yandex immediately.
      spotifyRateLimitedUntil = Math.max(spotifyRateLimitedUntil, Date.now() + 120000);
    }
    if (response.status !== 429 || attempt === maxAttempts - 1) break;

    // Respect Spotify's Retry-After header. Never retry earlier than requested;
    // if the wait is too long for a user-facing Worker request, return the 429.
    const retryAfterSeconds = Number(response.headers.get("Retry-After"));
    const waitMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : 5000 * (attempt + 1);
    if (waitMs > 60000) break;
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  if (response.status === 204) return { response, data: null };
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function searchInWaves(items, worker, batchSize = 3) {
  const results = [];
  for (let offset = 0; offset < items.length; offset += batchSize) {
    const batch = items.slice(offset, offset + batchSize);
    const settled = await Promise.all(batch.map(item => worker(item)));
    results.push(...settled);
    // Keep requests bounded to avoid Spotify's app-wide rate limit, but do not
    // add a long artificial pause between small batches in a voice interaction.
    if (offset + batchSize < items.length) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  return results;
}

async function getAccessToken(env) {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID", env);
  const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET", env);
  const refreshToken = requiredEnv("SPOTIFY_REFRESH_TOKEN", env);
  const db = env?.DB;
  const cacheable = Boolean(db && (typeof db === "object" || typeof db === "function"));
  const cached = cacheable ? spotifyTokenCache.get(db) : null;
  if (cached?.accessToken && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
  if (cacheable) {
    const pending = spotifyTokenRefreshes.get(db);
    if (pending) return pending;
  }
  const refresh = async () => {
    const basic = base64Encode(`${clientId}:${clientSecret}`);
    const response = await spotifyFetch(`${AUTH}/api/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      console.error("Spotify refresh failed", response.status, data.error || "unknown");
      throw new Error("Не получилось обновить доступ Spotify. Проверь SPOTIFY_REFRESH_TOKEN в Cloudflare Worker и переподключи аккаунт.");
    }
    const expiresAt = Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000;
    if (cacheable) spotifyTokenCache.set(db, { accessToken: data.access_token, expiresAt });
    return data.access_token;
  };
  if (!cacheable) return refresh();
  const pending = refresh();
  spotifyTokenRefreshes.set(db, pending);
  try {
    return await pending;
  } finally {
    if (spotifyTokenRefreshes.get(db) === pending) spotifyTokenRefreshes.delete(db);
  }
}

function cleanQuery(value) {
  return value.replace(/^(?:мне\s+)?(?:что-нибудь\s+)?(?:похожее\s+на|в\s+стиле|музыку|плейлист|группу|группу|исполнителя|альбом|песню|трек)\s+/i, "")
    .replace(/[,.!?]+$/g, "").trim();
}

function parseVolume(text) {
  const match = text.match(/(?:громкость|звук)\s*(?:на\s*)?(\d{1,3})\s*%?/i);
  if (match) return { kind: "absolute", value: Math.max(0, Math.min(100, Number(match[1]))) };
  if (/тише/i.test(text)) return { kind: "relative", delta: -5 };
  if (/громче/i.test(text)) return { kind: "relative", delta: 5 };
  return null;
}

async function getSpotifyDevices(accessToken) {
  const { response, data } = await spotifyRequest("/me/player/devices", accessToken);
  if (!response.ok) {
    if (response.status === 403) throw new Error("Spotify запретил доступ к устройствам. Проверь Premium и разрешения приложения Spotify.");
    throw new Error("Не удалось получить список устройств Spotify.");
  }
  return Array.isArray(data?.devices) ? data.devices : [];
}

async function chooseSpotifyDevice(accessToken, requireActive = false) {
  const devices = await getSpotifyDevices(accessToken);
  const usable = devices.filter(device => device?.id && !device.is_restricted);
  const active = usable.find(device => device.is_active);
  if (active) return active;
  if (requireActive) return null;
  return usable[0] || null;
}

function deviceQuery(device) {
  return device?.id ? `?device_id=${encodeURIComponent(device.id)}` : "";
}

async function findMyPlaylist(accessToken, phrase) {
  let url = "/me/playlists?limit=50";
  for (let page = 0; page < 3 && url; page++) {
    const { response, data } = await spotifyRequest(url, accessToken);
    if (!response.ok) break;
    const items = data.items || [];
    const wanted = phrase.toLocaleLowerCase("ru");
    const found = items.find(p => p?.name?.toLocaleLowerCase("ru") === wanted)
      || items.find(p => p?.name?.toLocaleLowerCase("ru").includes(wanted));
    if (found) return found;
    url = data.next ? new URL(data.next).pathname + new URL(data.next).search : "";
  }
  return null;
}

async function playLikedSongs(accessToken, device) {
  const { response, data } = await spotifyRequest("/me/tracks?limit=50", accessToken);
  if (!response.ok) {
    if (response.status === 403) throw new Error("Spotify не дал доступ к любимым трекам. Нужно заново подключить Spotify с разрешением на библиотеку.");
    throw new Error("Не удалось получить любимые треки Spotify.");
  }
  const uris = (Array.isArray(data?.items) ? data.items : []).map(entry => entry?.track?.uri).filter(Boolean);
  if (!uris.length) return "В разделе «Любимые треки» пока ничего нет.";
  const { response: playResponse } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uris: uris.slice(0, 50) })
  });
  if (!playResponse.ok) {
    if (playResponse.status === 404) throw new Error("Spotify не смог запустить любимые треки. Открой Spotify на телефоне или компьютере и повтори команду.");
    if (playResponse.status === 403) throw new Error("Spotify отклонил запуск. Проверь Premium и доступность устройства.");
    throw new Error("Не удалось запустить любимые треки Spotify.");
  }
  return `Включаю твои любимые треки. В очереди ${Math.min(uris.length, 50)} песен.`;
}

async function playSearch(accessToken, query, type, device) {
  const params = new URLSearchParams({ q: query, type, limit: "5" });
  const { response, data } = await spotifyRequest(`/search?${params}`, accessToken);
  if (!response.ok) throw new Error("Не удалось найти музыку в Spotify.");
  const key = type === "artist" ? "artists" : type === "playlist" ? "playlists" : "tracks";
  const item = data[key]?.items?.find(x => x?.uri);
  if (!item) throw new Error(`В Spotify не нашёл: ${query}.`);
  const body = type === "track" ? { uris: [item.uri] } : { context_uri: item.uri };
  const { response: playResponse, data: playData } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  if (!playResponse.ok) {
    const apiMessage = String(playData?.error?.message || playData?.error || "unknown").slice(0, 120);
    console.warn("Spotify playback request rejected:", playResponse.status, apiMessage);
    if (playResponse.status === 401) throw new Error("Spotify потерял авторизацию. Переподключи аккаунт Spotify.");
    if (playResponse.status === 404) throw new Error("Spotify не смог запустить воспроизведение на выбранном устройстве. Открой Spotify на телефоне или компьютере и повтори команду.");
    if (playResponse.status === 403) throw new Error("Spotify отклонил запуск. Проверь Premium, активное устройство и разрешения приложения.");
    if (playResponse.status === 429) throw new Error("Spotify временно ограничил запросы. Подожди немного и повтори команду.");
    throw new Error(`Spotify нашёл музыку, но не смог начать воспроизведение (ошибка ${playResponse.status}).`);
  }
  return type === "artist" ? `Включаю ${item.name}.` : type === "playlist" ? `Включаю плейлист «${item.name}».` : `Включаю ${item.name}.`;
}


async function getPagedLibrary(accessToken, path, maxPages = 3, options = {}) {
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const { response, data } = await spotifyRequest(path + separator + "limit=50&offset=" + (page * 50), accessToken, options);
    if (!response.ok) break;
    const items = Array.isArray(data?.items) ? data.items : [];
    all.push(...items);
    if (!data?.next || items.length < 50) break;
  }
  return all;
}
async function getMusicProfile(accessToken, env = {}, options = {}) {
  const paths = [
    "/me/top/artists?time_range=medium_term&limit=20",
    "/me/player/recently-played?limit=20"
  ];
  const results = await Promise.all(paths.map(async path => {
    const { response, data } = await spotifyRequest(path, accessToken, { fast: options.fast });
    if (!response.ok) return [];
    return Array.isArray(data?.items) ? data.items : [];
  }));
  const [artists, recentRaw] = results;
  // Top tracks and library pages are independent Spotify endpoints. Fetch them
  // concurrently while preserving the same range fallback and library depth.
  const [tracksRaw, savedTrackItems, savedAlbumItems] = await Promise.all([
    (async () => {
      const topTrackRanges = options.lightweight ? ["medium_term"] : ["medium_term", "long_term", "short_term"];
      for (const range of topTrackRanges) {
        const { response, data } = await spotifyRequest(
          "/me/top/tracks?time_range=" + range + "&limit=20",
          accessToken,
          { fast: options.fast }
        );
        if (response.ok && Array.isArray(data?.items) && data.items.length) return data.items;
      }
      return [];
    })(),
    getPagedLibrary(accessToken, "/me/tracks", options.lightweight ? 1 : 3, { fast: options.fast }),
    options.lightweight ? Promise.resolve([]) : getPagedLibrary(accessToken, "/me/albums", 3, { fast: options.fast })
  ]);
  const recent = recentRaw.map(x => x.track).filter(Boolean);
  const saved = savedTrackItems.map(x => x.track).filter(Boolean);
  const topTracksAvailable = tracksRaw.length > 0;
  const fallbackTracks = [...recent, ...saved].filter((track, index, all) =>
    track?.id && all.findIndex(item => item?.id === track.id) === index
  );
  const tracks = topTracksAvailable ? tracksRaw : fallbackTracks;
  const libraryArtistCounts = new Map();
  const addLibraryArtist = artist => {
    if (!artist?.id || !artist?.name) return;
    const current = libraryArtistCounts.get(artist.id) || { ...artist, count: 0 };
    current.count++;
    libraryArtistCounts.set(artist.id, current);
  };
  for (const track of saved) for (const artist of track.artists || []) addLibraryArtist(artist);
  for (const entry of savedAlbumItems) for (const artist of entry.album?.artists || []) addLibraryArtist(artist);
  const libraryArtists = [...libraryArtistCounts.values()].sort((a,b)=>b.count-a.count);
  // Spotify has recently returned empty genre arrays for some accounts.
  // Enrich the profile with exact-name matches from independent music catalogs.
  // Reserve slots for both six-month top artists and the saved library.
  // Previously the first eight top artists could crowd out every library artist.
  const genreArtists = [...artists.slice(0, 4), ...libraryArtists.slice(0, 8), ...artists.slice(4, 8)]
    .filter((artist, index, all) => artist?.name &&
      all.findIndex(item => (item?.id && artist.id && item.id === artist.id) ||
        String(item?.name || "").toLocaleLowerCase("ru") === String(artist.name).toLocaleLowerCase("ru")) === index)
    .slice(0, 8);
  const genreResults = options.lightweight
    ? genreArtists.map(artist => ({ artist: artist.name, spotify: Array.isArray(artist.genres) ? artist.genres : [], musicbrainz: [], deezer: [], lastfm: [] }))
    : await Promise.all(genreArtists.map(async artist => {
      const [musicbrainz, deezer, lastfm] = await Promise.all([
        getMusicBrainzGenres(artist.name),
        getDeezerGenres(artist.name),
        getLastFmGenres(artist.name, env)
      ]);
      return { artist: artist.name, spotify: Array.isArray(artist.genres) ? artist.genres : [], musicbrainz, deezer, lastfm };
    }));
  const genreCounts = new Map();
  for (const result of genreResults) {
    for (const [source, values] of [["Spotify", result.spotify], ["MusicBrainz", result.musicbrainz], ["Deezer", result.deezer], ["Last.fm", result.lastfm]]) {
      for (const raw of values || []) {
        const name = String(raw || "").trim();
        const key = normalizeGenre(name);
        if (!key || key.length < 3) continue;
        const item = genreCounts.get(key) || { name, artists: new Set(), sources: new Set() };
        item.artists.add(result.artist);
        item.sources.add(source);
        genreCounts.set(key, item);
      }
    }
  }
  const genres = [...genreCounts.values()]
    .sort((a, b) => b.artists.size - a.artists.size || b.sources.size - a.sources.size || a.name.localeCompare(b.name))
    .slice(0, 12).map(item => item.name);
  // Keep broad umbrella labels visible, but do not let "rock" or "metal"
  // dominate the genre signals used to find genuinely new music.
  const broadGenrePattern = /^(?:rock|metal|alternative rock|hard rock)$/i;
  const primaryGenres = genres.filter(name => !broadGenrePattern.test(name)).slice(0, 8);
  const broadGenres = genres.filter(name => broadGenrePattern.test(name)).slice(0, 4);
  return { artists, tracks, recent, saved, genres, primaryGenres, broadGenres, libraryArtists, savedAlbumCount: savedAlbumItems.length, topTracksAvailable };
}


function escapeTelegram(value) {
  return String(value || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
export function renderMusicProfile(profile = {}) {
  const yandex = profile.yandexMusic || {};
  const spotifyArtists = Array.isArray(profile.artists) ? profile.artists : [];
  const yandexArtists = Array.isArray(yandex.artists) ? yandex.artists : [];
  const allArtists = [...new Map([...spotifyArtists, ...yandexArtists].map(artist => [
    normalizeMusicArtistKey(artist?.name), artist
  ]).filter(([key]) => key)).values()];
  const yandexTracks = [...(yandex.recent || []), ...(yandex.saved || [])];
  const allTracks = [...new Map([...(profile.tracks || []), ...yandexTracks].map(track => [
    recommendationTrackKey(track), track
  ]).filter(([key]) => key)).values()];
  const artists = allArtists.slice(0, 10).map((artist, index) =>
    (index + 1) + ". " + escapeTelegram(artist.name)
  ).join("\n") || "Пока нет списка исполнителей.";
  const tracks = allTracks.slice(0, 10).map((track, index) =>
    (index + 1) + ". " + escapeTelegram(track.name) + " — " +
    escapeTelegram((track.artists || []).map(artist => artist.name).join(", "))
  ).join("\n") || "Пока нет списка треков.";
  const primaryGenres = Array.isArray(profile.primaryGenres) && profile.primaryGenres.length
    ? profile.primaryGenres
    : (profile.genres || []);
  const broadGenres = profile.broadGenres || [];
  const genres = primaryGenres.length
    ? primaryGenres.map(escapeTelegram).join(", ") +
      (broadGenres.length ? "\nБазовые стили: " + broadGenres.map(escapeTelegram).join(", ") : "")
    : "Пока не удалось получить подтверждённые жанры из музыкальных каталогов.";
  const spotifyStatus = profile.spotifyConnected
    ? (profile.spotifyLiveAvailable ? "подключён" : profile.spotifyDataAvailable
      ? "подключён; показан сохранённый профиль"
      : "подключён, но каталог временно не отдал свежие данные")
    : "не подключён";
  const yandexStatus = yandex.connected ? "подключена" : "не подключена";
  const spotifyCounts = "Spotify — история: " + (profile.recent || []).length +
    "; любимые треки: " + (profile.saved || []).length + ".";
  const yandexCounts = "Яндекс Музыка — история: " + (yandex.recent || []).length +
    "; лайки: " + (yandex.saved || []).length + ".";
  return "<b>Общий музыкальный профиль Spotify + Яндекс Музыка</b>\n\n" +
    "Spotify: " + spotifyStatus + ".\nЯндекс Музыка: " + yandexStatus + ".\n\n" +
    "<b>Ведущие жанры</b>\n" + genres + "\n\n" +
    "<b>Исполнители из подключённых источников</b>\n" + artists + "\n\n" +
    "<b>Треки профиля</b>\n" + tracks + "\n\n" +
    spotifyCounts + "\n" + yandexCounts;
}
async function getListenedTrackIds(accessToken) {
  const paths = [
    "/me/top/tracks?time_range=medium_term&limit=50",
    "/me/player/recently-played?limit=50"
  ];
  const batches = await Promise.all(paths.map(async path => {
    const { response, data } = await spotifyRequest(path, accessToken);
    return response.ok && Array.isArray(data?.items) ? data.items : [];
  }));
  // Read several pages of the saved library instead of only its first 50 tracks.
  // This materially reduces repeats while keeping the request budget bounded.
  const saved = await getPagedLibrary(accessToken, "/me/tracks", 3);
  const tracks = [
    ...batches[0],
    ...batches[1].map(item => item?.track).filter(Boolean),
    ...saved.map(item => item?.track).filter(Boolean)
  ];
  return new Set(tracks.map(track => String(track?.id || "")).filter(Boolean));
}

async function searchSpotifyTracks(accessToken, query, limit=20, options = {}) {
  const params = new URLSearchParams({q:query,type:"track",limit:String(limit)});
  const {response,data}=await spotifyRequest("/search?"+params,accessToken,options);
  if(!response.ok) {
    const message = String(data?.error?.message || data?.error || "unknown").slice(0,120);
    console.warn("Spotify catalog search failed:", response.status, message);
    const retryAfter = response.headers.get("Retry-After");
    const error = new Error(response.status === 429
      ? "Spotify временно ограничил частоту поиска (HTTP 429)." +
        (retryAfter ? " Retry-After: " + retryAfter + " сек." : " Заголовок Retry-After не передан.")
      : "Не удалось выполнить поиск в каталоге Spotify.");
    error.status = response.status;
    error.retryAfter = retryAfter;
    throw error;
  }
  return (data.tracks?.items||[]).filter(x=>x?.id);
}
function uniqueTracks(items) {
  const ids=new Set();
  return items.filter(x=>{if(!x?.id||ids.has(x.id))return false;ids.add(x.id);return true;});
}
function normalizeMusicArtistKey(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
export function filterMusicTracksToCandidateArtists(tracks, candidateArtists = []) {
  const allowed = new Set((candidateArtists || []).map(normalizeMusicArtistKey).filter(Boolean));
  if (!allowed.size) return [];
  return (Array.isArray(tracks) ? tracks : []).filter(track =>
    (track?.artists || []).some(artist => allowed.has(normalizeMusicArtistKey(artist?.name)))
  );
}
export function isHeavyMusicCatalogArtist(artist) {
  const genres = (artist?.genres || []).join(" ").toLocaleLowerCase("ru");
  const sources = (artist?.sources || []).join(" ").toLocaleLowerCase("ru");
  return /metal|hardcore|punk|djent|deathcore|black metal|doom|thrash|groove metal|metalcore/.test(genres) ||
    /darkside|more hate|metal underground/.test(sources);
}
export function shouldAllowSyntheticMusicFixtures(env = {}, options = {}) {
  // Synthetic candidates are useful for deterministic unit tests only. Even
  // the isolated live-provider smoke route must exercise real catalog IDs.
  return env.MIGRATION_TEST_MODE === "true" && options.allowSyntheticFixtures === true &&
    options.live !== true && options.telegram !== true;
}

export function isSyntheticMusicTrack(track = {}) {
  const id = String(track?.id || "");
  const artistIds = (track?.artists || []).map(artist => String(artist?.id || ""));
  const albumId = String(track?.album?.id || "");
  const albumName = String(track?.album?.name || "").trim().toLocaleLowerCase("en");
  return id.startsWith("deezer-test-") ||
    id.startsWith("test-") ||
    albumId.startsWith("test-") ||
    artistIds.some(value => value.startsWith("test-")) ||
    albumName === "isolated test catalogue";
}

export function recommendationTrackKey(track) {
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = normalize(track?.name);
  const artist = normalize(track?.artists?.[0]?.name);
  return title && artist ? title + "|" + artist : "";
}

export function createMusicExclusionIndex({
  spotifyProfile = {},
  yandexProfile = {},
  listenedTrackIds = [],
  recommendationState = {}
} = {}) {
  spotifyProfile = spotifyProfile || {};
  yandexProfile = yandexProfile || {};
  recommendationState = recommendationState || {};
  const libraryTracks = [
    ...(spotifyProfile.tracks || []),
    ...(spotifyProfile.recent || []),
    ...(spotifyProfile.saved || []),
    ...(yandexProfile.recent || []),
    ...(yandexProfile.saved || [])
  ];
  const listenedIds = new Set([
    ...libraryTracks.map(track => String(track?.id || "")),
    ...Array.from(listenedTrackIds || [], value => String(value))
  ].filter(Boolean));
  const listenedKeys = new Set(libraryTracks.map(recommendationTrackKey).filter(Boolean));
  const excludedIds = new Set((recommendationState.recentTrackIds || []).map(String).filter(Boolean));
  const excludedKeys = new Set((recommendationState.recentTrackKeys || []).filter(Boolean));
  const feedback = recommendationState.feedback || {};
  const dislikedIds = new Set(Object.entries(feedback)
    .filter(([, vote]) => vote?.vote === "dislike").map(([id]) => String(id)));
  const dislikedArtistTracks = new Map();
  for (const [id, vote] of Object.entries(feedback)) {
    if (vote?.vote !== "dislike") continue;
    const artist = String(vote.primaryArtist || "").toLocaleLowerCase("ru").trim();
    if (!artist) continue;
    const trackKey = recommendationTrackKey({
      name: vote.name || vote.trackName,
      artists: [{ name: vote.primaryArtist }]
    }) || String(id);
    const tracks = dislikedArtistTracks.get(artist) || new Set();
    tracks.add(trackKey);
    dislikedArtistTracks.set(artist, tracks);
  }
  // One disliked song excludes that song only. Avoid an entire artist only
  // after the user has rejected at least two distinct tracks by that artist.
  const dislikedArtists = new Set([...dislikedArtistTracks.entries()]
    .filter(([, tracks]) => tracks.size >= 2)
    .map(([artist]) => artist));
  const trackMeta = recommendationState.trackMeta || {};
  const dislikedKeys = new Set(Object.entries(feedback)
    .filter(([, vote]) => vote?.vote === "dislike")
    .map(([id, vote]) => {
      const meta = trackMeta[id] || vote || {};
      return recommendationTrackKey({
        name: meta.name || meta.trackName,
        artists: [{ name: meta.primaryArtist || meta.artist }]
      });
    }).filter(Boolean));

  return {
    hasListened(track) {
      const id = String(track?.id || "");
      const key = recommendationTrackKey(track);
      return Boolean((id && listenedIds.has(id)) || (key && listenedKeys.has(key)));
    },
    has(track) {
      const id = String(track?.id || "");
      const key = recommendationTrackKey(track);
      const artists = (track?.artists || []).map(artist => String(artist?.name || "").toLocaleLowerCase("ru").trim()).filter(Boolean);
      return Boolean(
        (id && (excludedIds.has(id) || dislikedIds.has(id))) ||
        (key && (excludedKeys.has(key) || dislikedKeys.has(key))) ||
        artists.some(name => dislikedArtists.has(name))
      );
    }
  };
}

export function addEligibleRecommendationTracks({
  candidates = [],
  picks = [],
  artistCounts = new Map(),
  exclusionIndex = { has: () => false },
  mode = "new",
  familiarArtists = new Set(),
  likedArtists = new Set(),
  sharedAvoidArtists = new Set(),
  sharedAvoidGenres = [],
  russianArtistNames = new Set(),
  maxTracksPerArtist = 2,
  limit = 10,
  allowSyntheticFixtures = false
} = {}) {
  const pickedIds = new Set(picks.map(track => String(track?.id || "")).filter(Boolean));
  const pickedKeys = new Set(picks.map(recommendationTrackKey).filter(Boolean));
  let listenedPicks = picks.filter(track => exclusionIndex.hasListened?.(track)).length;
  const maxListenedPicks = Math.floor(limit * 0.5);
  // Fill the list with fresh discoveries first, then use heard tracks as a
  // reserve. This guarantees the 50% ceiling against the actual result size.
  for (const listenedPass of [false, true]) {
    for (const track of candidates) {
      if (picks.length >= limit) break;
      // Test fixtures are permitted only when the isolated test route opts in.
      // Centralize this guard so reserve/secondary passes cannot reintroduce them.
      if (!allowSyntheticFixtures && isSyntheticMusicTrack(track)) continue;
      const trackId = String(track?.id || "");
      const trackKey = recommendationTrackKey(track);
      if ((trackId && pickedIds.has(trackId)) || (trackKey && pickedKeys.has(trackKey))) continue;
      if (mode === "russian" && !isRussianLanguageTrack(track, russianArtistNames)) continue;
      if (mode === "foreign" && isRussianLanguageTrack(track, russianArtistNames)) continue;
      if (exclusionIndex.has(track)) continue;
      const wasListened = Boolean(exclusionIndex.hasListened?.(track));
      if (wasListened !== listenedPass) continue;
      // The cap applies to the actual returned list, not merely the requested limit.
      if (wasListened && (listenedPicks >= maxListenedPicks ||
        listenedPicks + 1 > Math.floor((picks.length + 1) * 0.5))) continue;
      const discoveredGenre = String(track?._discoveryGenre || "").toLocaleLowerCase("ru");
      if (sharedAvoidGenres.some(genre => discoveredGenre.includes(String(genre).toLocaleLowerCase("ru")))) continue;
      const artistKeys = [...new Set((track?.artists || []).map(artist => String(artist?.name || "").trim().toLocaleLowerCase("ru")).filter(Boolean))];
      if (!artistKeys.length || artistKeys.some(name => sharedAvoidArtists.has(name))) continue;
      if (mode === "familiar") {
        if (!artistKeys.some(name => familiarArtists.has(name))) continue;
      } else if (mode !== "russian" && mode !== "personal" && mode !== "foreign" &&
        artistKeys.some(name => familiarArtists.has(name) && !likedArtists.has(name))) continue;
      if (artistKeys.some(name => (artistCounts.get(name) || 0) >= maxTracksPerArtist)) continue;
      for (const name of artistKeys) artistCounts.set(name, (artistCounts.get(name) || 0) + 1);
      picks.push(track);
      if (wasListened) listenedPicks++;
      if (trackId) pickedIds.add(trackId);
      if (trackKey) pickedKeys.add(trackKey);
    }
  }
  return picks;
}

async function loadMusicRecommendationState(chatId, db) {
  const initialTrackKeys = [
    "крылья|stigmata",
    "смерти нет|tracktor bowling",
    "батискаф|нуки",
    "god is a weapon|falling in reverse",
    "left for good|bad omens",
    "paradise|i prevail",
    "sleeptalk|dayseeker",
    "take me back to eden|sleep token"
  ];
  if (!chatId) return { recentTrackIds: [], recentTrackKeys: initialTrackKeys };
  const pathname = "music-recommendations/chat-" + String(chatId) + ".json";
  try {
    const parsed = await getJson(db, pathname, null);
    if (!parsed) return { recentTrackIds: [], recentTrackKeys: initialTrackKeys, feedback: {}, trackMeta: {} };
    return {
      recentTrackIds: Array.isArray(parsed.recentTrackIds) ? parsed.recentTrackIds.map(String) : [],
      recentTrackKeys: Array.isArray(parsed.recentTrackKeys) ? parsed.recentTrackKeys.map(String) : initialTrackKeys,
      feedback: parsed.feedback && typeof parsed.feedback === "object" ? parsed.feedback : {},
      trackMeta: parsed.trackMeta && typeof parsed.trackMeta === "object" ? parsed.trackMeta : {}
    };
  } catch (error) {
    console.warn("Music recommendation history unavailable:", error?.name || "Error");
    return { recentTrackIds: [], recentTrackKeys: initialTrackKeys, feedback: {}, trackMeta: {} };
  }
}
async function saveMusicRecommendationState(chatId, state, db) {
  if (!chatId) return;
  const pathname = "music-recommendations/chat-" + String(chatId) + ".json";
  try {
    await putJson(db, pathname, state);
  } catch (error) {
    console.warn("Music recommendation history could not be saved:", error?.name || "Error");
  }
}
function normalizeGenre(value) {
  return String(value || "").toLocaleLowerCase("en").replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9а-яё ]/gi, " ").replace(/\s+/g, " ").trim();
}
function musicGenrePriority(value) {
  const genre = normalizeGenre(value);
  if (/metalcore|post hardcore|progressive metal|djent/.test(genre)) return 3;
  if (/metal|death|black|doom|groove|hardcore/.test(genre)) return 2;
  if (/punk/.test(genre)) return 1;
  return 0;
}
function compareMusicGenres(a, b) {
  return (b.count || 0) - (a.count || 0) ||
    musicGenrePriority(b.name) - musicGenrePriority(a.name) ||
    String(a.name || "").localeCompare(String(b.name || ""));
}
function addGenreVotes(target, values, source) {
  const seen = new Set();
  for (const raw of values || []) {
    const name = String(typeof raw === "string" ? raw : raw?.name || "").trim();
    const key = normalizeGenre(name);
    if (!key || key.length < 3 || /^(seen live|favorites?|favourites?|female vocalists|male vocalists|beautiful|awesome|spotify|my favorite|all time)$/.test(key) || seen.has(key)) continue;
    seen.add(key);
    const item = target.get(key) || { name, sources: new Set() };
    item.sources.add(source);
    target.set(key, item);
  }
}
let musicBrainzRequestQueue = Promise.resolve();
let musicBrainzLastRequestAt = 0;
async function fetchGenreJson(url, timeoutMs = 4500) {
  const isMusicBrainz = String(url).startsWith("https://musicbrainz.org/ws/2/");
  const isDeezer = String(url).startsWith("https://api.deezer.com/");
  const maxAttempts = isMusicBrainz ? 2 : isDeezer ? (timeoutMs <= 4500 ? 1 : 3) : 1;
  const perform = async () => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "PersonalMusicBot/1.0 (https://github.com/b0r0vlev33-eng/alice-gemini-serper-template)",
            "Accept": "application/json"
          },
          signal: controller.signal
        });
        if (response.ok) return await response.json().catch(() => null);
        const transientFailure = response.status === 429 || response.status === 503 || response.status >= 500;
        if ((isMusicBrainz || isDeezer) && attempt < maxAttempts - 1 && transientFailure) {
          const retryAfter = Number(response.headers.get("Retry-After") || 0);
          const defaultWait = isDeezer ? 350 * (attempt + 1) : 1500;
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(isDeezer ? 2000 : 5000, retryAfter * 1000)
            : defaultWait;
          await new Promise(resolve => setTimeout(resolve, waitMs));
          continue;
        }
        return null;
      } catch {
        if ((isMusicBrainz || isDeezer) && attempt < maxAttempts - 1) {
          await new Promise(resolve => setTimeout(resolve, isDeezer ? 350 * (attempt + 1) : 1200));
          continue;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  };
  if (!isMusicBrainz) return perform();
  const previous = musicBrainzRequestQueue;
  let release;
  musicBrainzRequestQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    const waitMs = Math.max(0, musicBrainzLastRequestAt + 1100 - Date.now());
    if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
    musicBrainzLastRequestAt = Date.now();
    return await perform();
  } finally {
    release();
  }
}
async function getMusicBrainzGenres(artistName) {
  if (!artistName) return [];
  try {
    const q = new URLSearchParams({ query: 'artist:"' + artistName + '"', limit: "5", fmt: "json" });
    const search = await fetchGenreJson("https://musicbrainz.org/ws/2/artist/?" + q);
    const exact = (search?.artists || []).find(item => String(item.name || "").toLocaleLowerCase("ru") === artistName.toLocaleLowerCase("ru"));
    if (!exact?.id) return [];
    const detail = await fetchGenreJson("https://musicbrainz.org/ws/2/artist/" + encodeURIComponent(exact.id) + "?inc=genres+tags&fmt=json");
    return [
      ...(detail?.genres || []).map(item => item.name),
      ...(detail?.tags || []).filter(item => Number(item.count || 0) >= 2).map(item => item.name)
    ];
  } catch { return []; }
}
async function getDeezerGenres(artistName) {
  if (!artistName) return [];
  try {
    const q = new URLSearchParams({ q: artistName });
    const search = await fetchGenreJson("https://api.deezer.com/search/artist?" + q);
    const exact = (search?.data || []).find(item => String(item.name || "").toLocaleLowerCase("ru") === artistName.toLocaleLowerCase("ru"));
    if (!exact?.id) return [];
    const detail = await fetchGenreJson("https://api.deezer.com/artist/" + encodeURIComponent(exact.id));
    return detail?.genre?.name ? [detail.genre.name] : [];
  } catch { return []; }
}
async function getDeezerGenresById(artistId, timeoutMs = 7000) {
  const id = String(artistId || "").replace(/^deezer-artist-/, "");
  if (!/^\d+$/.test(id)) return [];
  const detail = await fetchGenreJson("https://api.deezer.com/artist/" + encodeURIComponent(id), timeoutMs);
  const values = [
    detail?.genre?.name,
    ...(Array.isArray(detail?.genres?.data) ? detail.genres.data.map(item => item?.name) : [])
  ].map(value => String(value || "").trim()).filter(Boolean);
  if (!values.length && Number(detail?.genre_id) > 0) {
    const genre = await fetchGenreJson("https://api.deezer.com/genre/" + encodeURIComponent(detail.genre_id), timeoutMs);
    if (genre?.name) values.push(String(genre.name));
  }
  return [...new Map(values.map(value => [normalizeGenre(value), value])).values()];
}
async function getDeezerAlbumReleaseDate(albumId, artistName = "", albumName = "", timeoutMs = 7000, directOnly = false) {
  const id = String(albumId || "").replace(/^deezer-album-/, "");
  if (!/^\d+$/.test(id)) return "";
  const detail = await fetchGenreJson("https://api.deezer.com/album/" + encodeURIComponent(id), timeoutMs);
  const directDate = validMusicReleaseDate(detail?.release_date);
  if (directDate) return directDate;
  if (directOnly) return "";

  // Deezer's album-detail endpoint can omit release_date while its album
  // search index has it. Accept only an exact normalized album + artist match.
  const artist = String(artistName || "").trim();
  const album = String(albumName || "").trim();
  if (artist && album) {
    const params = new URLSearchParams({ q: 'artist:"' + artist + '" album:"' + album + '"', limit: "25" });
    const search = await fetchGenreJson("https://api.deezer.com/search/album?" + params, timeoutMs);
    const normalize = value => String(value || "").normalize("NFKC")
      .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const targetArtist = normalize(artist);
    const targetAlbum = normalize(album);
    const exact = (search?.data || []).find(item => {
      const itemAlbum = normalize(item?.title);
      const itemArtists = [item?.artist?.name, ...(item?.contributors || []).map(x => x?.name)]
        .map(normalize).filter(Boolean);
      return itemAlbum === targetAlbum && itemArtists.some(name => name === targetArtist);
    });
    const searchDate = validMusicReleaseDate(exact?.release_date);
    if (searchDate) return searchDate;
  }
  console.warn("Deezer album release date unavailable", {
    albumId: id,
    responseReceived: Boolean(detail),
    apiError: String(detail?.error?.message || "").slice(0, 120)
  });
  return "";
}
async function getWebAlbumReleaseYear(artistName, albumName, env = {}, trackName = "") {
  const artist = String(artistName || "").trim();
  const album = String(albumName || "").trim();
  const track = String(trackName || "").trim();
  if (!artist || (!album || album === "Альбом не указан") && !track) return "";
  const trustedDomains = [
    "music.apple.com", "musicbrainz.org", "deezer.com", "spotify.com",
    "music.yandex.ru", "sber-zvuk.com", "altwall.net", "bandcamp.com",
    "discogs.com", "last.fm", "4words.ru", "nashe.ru", "ru.wikipedia.org",
    "slot.ru", "louna.ru", "metal-archives.com", "mastersland.org",
    "play.coreradio.ru", "sub-cult.ru", "rockcult.ru", "disco.market",
    "spirit-of-metal.com", "prostars.org", "1tv.ru"
  ];
  const normalize = value => String(value || "").normalize("NFKC")
    .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const transliteration = {
    а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"yo", ж:"zh", з:"z", и:"i", й:"y",
    к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t", у:"u", ф:"f",
    х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y", ь:"", э:"e", ю:"yu", я:"ya"
  };
  const latinize = value => normalize(value).replace(/[а-яё]/g, letter => transliteration[letter] ?? letter);
  const artistAliases = normalize(artist) === "слот" ? ["слот", "slot"] : [normalize(artist)];
  const searchFor = async (target, kind) => {
    const targetAliases = kind === "track" && normalize(target) === "сентябрь"
      ? ["сентябрь", "september"]
      : [normalize(target)];
    const targetTerms = targetAliases.flatMap(alias => {
      const normalized = normalize(alias);
      const latin = latinize(alias);
      return [normalized, latin].map(value => value.split(" ").filter(term => term.length > 1));
    });
    const query = kind === "track"
      ? '"' + artist + '" "' + target + '" song release date year'
      : '"' + artist + '" "' + target + '" album release date year';
    const extractYear = response => {
      const candidates = (response?.organic || []).map(item => {
        let host = "";
        try { host = new URL(item.link || "").hostname.toLowerCase(); } catch {}
        const rawText = String(item.title || "") + " " + String(item.snippet || "");
        const text = normalize(rawText);
        const latinText = latinize(rawText);
        const trusted = trustedDomains.some(domain => host === domain || host.endsWith("." + domain));
        const artistMatch = artistAliases.some(alias => alias &&
          (text.includes(alias) || latinText.includes(latinize(alias))));
        const targetMatch = targetTerms.some(terms => terms.length > 0 &&
          terms.every(term => text.includes(term) || latinText.includes(latinize(term))));
        const allYears = [...new Set(rawText.match(/\b(?:19|20)\d{2}\b/g) || [])];
        const contextual = [...rawText.matchAll(/(?:album|single|release(?:d| date)?|released on|вышел|вышла|вышедший|релиз|альбом|сингл|дата выпуска|дата релиза)[^0-9]{0,60}((?:19|20)\d{2})/gi)]
          .map(match => match[1]);
        const years = contextual.length ? contextual : allYears.length ? [allYears.sort((a, b) => Number(a) - Number(b))[0]] : [];
        return { trusted, artistMatch, targetMatch, years };
      }).filter(item => item.trusted && item.artistMatch && item.targetMatch && item.years.length);
      if (!candidates.length) return "";
      const votes = new Map();
      for (const candidate of candidates) {
        const year = candidate.years[0];
        votes.set(year, (votes.get(year) || 0) + 1);
      }
      const ranked = [...votes].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]));
      return ranked[0]?.[0] || "";
    };
    let bing = null;
    try {
      bing = await searchWebResults(query, "", { num: 6, gl: "ru", hl: "ru", timeoutMs: 5500 });
    } catch {}
    const bingYear = extractYear(bing);
    if (bingYear) return bingYear;
    if (env.SERPER_API_KEY) {
      try {
        const serper = await searchWebResults(query, env.SERPER_API_KEY, { num: 6, gl: "ru", hl: "ru", timeoutMs: 5500 });
        const serperYear = extractYear(serper);
        if (serperYear) return serperYear;
      } catch {}
    }
    return "";
  };

  if (track) {
    const trackYear = await searchFor(track, "track");
    if (trackYear) return trackYear;
  }
  if (album && album !== "Альбом не указан") return searchFor(album, "album");
  return "";
}
async function getITunesTrackReleaseYear(artistName, trackName, timeoutMs = 4500) {
  const artist = String(artistName || "").trim();
  const track = String(trackName || "").trim();
  if (!artist || !track) return "";
  const params = new URLSearchParams({
    term: artist + " " + track,
    entity: "song",
    limit: "15",
    country: "US"
  });
  const data = await fetchGenreJson("https://itunes.apple.com/search?" + params, timeoutMs);
  const normalize = value => String(value || "").normalize("NFKC")
    .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const transliteration = {
    а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"yo", ж:"zh", з:"z", и:"i", й:"y",
    к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t", у:"u", ф:"f",
    х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y", ь:"", э:"e", ю:"yu", я:"ya"
  };
  const latinize = value => normalize(value).replace(/[а-яё]/g, letter => transliteration[letter] ?? letter);
  const equivalent = (left, right) => normalize(left) === normalize(right) || latinize(left) === latinize(right);
  const targetArtist = normalize(artist);
  const targetTrack = normalize(track);
  const artistAliases = targetArtist === "слот" ? ["слот", "slot"] : [targetArtist];
  const matches = (data?.results || []).filter(item => {
    const itemArtist = normalize(item?.artistName);
    const itemTrack = normalize(item?.trackName);
    const artistMatch = artistAliases.some(alias => equivalent(itemArtist, alias) ||
      latinize(itemArtist).startsWith(latinize(alias) + " ") || latinize(alias).startsWith(latinize(itemArtist) + " "));
    const trackMatch = equivalent(itemTrack, targetTrack) || latinize(itemTrack).startsWith(latinize(targetTrack) + " ") ||
      latinize(targetTrack).startsWith(latinize(itemTrack) + " ");
    return artistMatch && trackMatch && /^(?:19|20)\d{2}-\d{2}-\d{2}/.test(String(item?.releaseDate || ""));
  });
  if (!matches.length) return "";
  // For a song appearing on compilations and reissues, prefer the earliest
  // exact artist/title release date rather than the compilation's later year.
  matches.sort((a, b) => String(a.releaseDate).localeCompare(String(b.releaseDate)));
  return String(matches[0]?.releaseDate || "");
}
async function getITunesAlbumReleaseYear(artistName, albumName, timeoutMs = 4500) {
  const artist = String(artistName || "").trim();
  const album = String(albumName || "").trim();
  if (!artist || !album || album === "Альбом не указан") return "";
  const params = new URLSearchParams({
    term: artist + " " + album,
    entity: "album",
    limit: "15",
    country: "US"
  });
  const data = await fetchGenreJson("https://itunes.apple.com/search?" + params, timeoutMs);
  const normalize = value => String(value || "").normalize("NFKC")
    .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const transliteration = {
    а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"yo", ж:"zh", з:"z", и:"i", й:"y",
    к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t", у:"u", ф:"f",
    х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y", ь:"", э:"e", ю:"yu", я:"ya"
  };
  const latinize = value => normalize(value).replace(/[а-яё]/g, letter => transliteration[letter] ?? letter);
  const equivalent = (left, right) => normalize(left) === normalize(right) || latinize(left) === latinize(right);
  const targetArtist = normalize(artist);
  const targetAlbum = normalize(album);
  const artistAliases = targetArtist === "слот" ? ["слот", "slot"] : [targetArtist];
  const matches = (data?.results || []).filter(item => {
    const itemArtist = normalize(item?.artistName);
    const itemAlbum = normalize(item?.collectionName);
    const artistMatch = artistAliases.some(alias => equivalent(itemArtist, alias) ||
      latinize(itemArtist).startsWith(latinize(alias) + " ") || latinize(alias).startsWith(latinize(itemArtist) + " "));
    return artistMatch && equivalent(itemAlbum, targetAlbum) &&
      /^(?:19|20)\d{2}-\d{2}-\d{2}/.test(String(item?.releaseDate || ""));
  });
  if (!matches.length) return "";
  matches.sort((a, b) => String(a.releaseDate).localeCompare(String(b.releaseDate)));
  return String(matches[0]?.releaseDate || "");
}
async function getMusicBrainzAlbumReleaseDate(artistName, albumName, trackName = "", env = {}, isrc = "", timeoutMs = 7000) {
  const artist = String(artistName || "").trim();
  const album = String(albumName || "").trim();
  const track = String(trackName || "").trim();
  const recordingIsrc = String(isrc || "").trim().toUpperCase();
  if (!artist) return "";
  const escapeLucene = value => String(value || "").replace(/["\\]/g, " ");
  const normalizeTitle = value => String(value || "").normalize("NFKC")
    .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const targetTrack = normalizeTitle(track);
  const targetArtist = normalizeTitle(artist);
  const findRecordingDate = recordings => {
    const match = (recordings || []).find(item => {
      if (targetTrack && normalizeTitle(item?.title) !== targetTrack) return false;
      const credits = (item?.["artist-credit"] || []).map(credit =>
        normalizeTitle(credit?.artist?.name || credit?.name || "")
      ).filter(Boolean);
      return !credits.length || credits.some(name => name === targetArtist);
    });
    return String(match?.["first-release-date"] || "");
  };

  // ISRC is the strongest identifier: it avoids ambiguous title matches and
  // compilation dates being mistaken for the original recording year.
  if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(recordingIsrc)) {
    const isrcParams = new URLSearchParams({ query: "isrc:" + recordingIsrc, limit: "5", fmt: "json" });
    const isrcResults = await fetchGenreJson("https://musicbrainz.org/ws/2/recording/?" + isrcParams, timeoutMs);
    const isrcDate = findRecordingDate(isrcResults?.recordings);
    if (isrcDate) return isrcDate;
  }

  // Apple/iTunes has a public no-key search endpoint with exact track/artist
  // metadata and release dates; use it before the slower title/album queries.
  if (track) {
    const appleDate = await getITunesTrackReleaseYear(artist, track);
    if (appleDate) return appleDate;
  }

  // Recording first-release dates are often indexed even when Deezer has no
  // album date and the album title is a single/compilation.
  if (track) {
    const recordingQuery = 'recording:"' + escapeLucene(track) + '" AND artist:"' + escapeLucene(artist) + '"';
    const recordingParams = new URLSearchParams({ query: recordingQuery, limit: "5", fmt: "json" });
    const recordings = await fetchGenreJson("https://musicbrainz.org/ws/2/recording/?" + recordingParams, timeoutMs);
    const recordingDate = findRecordingDate(recordings?.recordings);
    if (recordingDate) return recordingDate;
  }

  if (!album || album === "Альбом не указан") {
    // Even when a provider omits the album title, a track/artist pair can
    // still be resolved against trusted label/catalog pages and Apple search.
    const appleTrackDate = track ? await getITunesTrackReleaseYear(artist, track) : "";
    if (appleTrackDate) return appleTrackDate;
    return track ? getWebAlbumReleaseYear(artist, "", env, track) : "";
  }
  const releaseQuery = 'releasegroup:"' + escapeLucene(album) + '" AND artist:"' + escapeLucene(artist) + '"';
  const releaseParams = new URLSearchParams({ query: releaseQuery, limit: "5", fmt: "json" });
  const releases = await fetchGenreJson("https://musicbrainz.org/ws/2/release-group/?" + releaseParams, timeoutMs);
  const targetAlbum = normalizeTitle(album);
  const releaseMatch = (releases?.["release-groups"] || []).find(item => normalizeTitle(item?.title) === targetAlbum);
  const albumDate = String(releaseMatch?.["first-release-date"] || "");
  if (albumDate) return albumDate;

  // Search for the exact recording before accepting a compilation/reissue
  // album date. This is important when Deezer returns "Best Of" collections.
  const trackWebDate = track ? await getWebAlbumReleaseYear(artist, "", env, track) : "";
  if (trackWebDate) return trackWebDate;

  // Album-level Apple metadata is a separate fallback when no exact track
  // release year can be verified.
  const appleAlbumDate = await getITunesAlbumReleaseYear(artist, album);
  if (appleAlbumDate) return appleAlbumDate;
  const appleTrackDate = track ? await getITunesTrackReleaseYear(artist, track) : "";
  if (appleTrackDate) return appleTrackDate;
  const webTrackDate = track ? await getWebAlbumReleaseYear(artist, "", env, track) : "";
  if (webTrackDate) return webTrackDate;
  return await getWebAlbumReleaseYear(artist, album, env);
}
async function getDeezerTrackMetadata(trackId, timeoutMs = 7000) {
  const id = String(trackId || "").replace(/^deezer-/, "");
  if (!/^\d+$/.test(id)) return null;
  const detail = await fetchGenreJson("https://api.deezer.com/track/" + encodeURIComponent(id), timeoutMs);
  const metadata = {
    releaseDate: String(detail?.release_date || detail?.album?.release_date || ""),
    isrc: String(detail?.isrc || "").trim().toUpperCase()
  };
  return metadata.releaseDate || metadata.isrc ? metadata : null;
}
async function getCachedMusicMetadata(db, key, loader, positiveTtlMs = 30 * 86400000, negativeTtlMs = 6 * 3600000) {
  const now = Date.now();
  if (db) {
    try {
      const cached = await getJson(db, key, null);
      if (cached && Number(cached.expiresAt || 0) > now && cached.value !== undefined) return cached.value;
    } catch { /* a cache failure must not block live enrichment */ }
  }
  const value = await loader();
  if (db) {
    const hasValue = Array.isArray(value) ? value.length > 0 : Boolean(value);
    const ttlMs = hasValue ? positiveTtlMs : negativeTtlMs;
    try {
      await putJson(db, key, { value, expiresAt: now + ttlMs });
    } catch { /* metadata remains usable even if D1 cache writes fail */ }
  }
  return value;
}
async function runMetadataJobs(jobs, concurrency = 2, delayBetweenJobsMs = 0) {
  let cursor = 0;
  let lastStartedAt = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      if (delayBetweenJobsMs > 0) {
        const waitMs = Math.max(0, lastStartedAt + delayBetweenJobsMs - Date.now());
        if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
        lastStartedAt = Date.now();
      }
      try { job.value = await job.load(); }
      catch { job.value = job.fallback; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
  return jobs;
}
export function normalizeDeezerTrack(item) {
  if (!item?.id || !item?.title || !item?.artist?.name) return null;
  const artist = String(item.artist.name);
  const title = String(item.title);
  const albumTitle = String(item.album?.title || "Альбом не указан");
  const spotifySearch = "https://open.spotify.com/search/" + encodeURIComponent(title + " " + artist);
  const spotifyAlbumSearch = "https://open.spotify.com/search/" + encodeURIComponent(albumTitle + " " + artist);
  const artistId = String(item.artist.id || "");
  const albumId = String(item.album?.id || "");
  const rank = Number(item.rank || 0);
  const isrc = String(item.isrc || "").trim().toUpperCase();
  return {
    id: "deezer-" + String(item.id),
    name: title,
    artists: [{ id: artistId ? "deezer-artist-" + artistId : "deezer-artist-" + artist, name: artist }],
    album: {
      id: albumId ? "deezer-album-" + albumId : "",
      name: albumTitle,
      release_date: String(item.album?.release_date || item.release_date || ""),
      external_urls: {
        spotify: spotifyAlbumSearch,
        deezer: String(item.album?.link || (albumId ? "https://www.deezer.com/album/" + albumId : ""))
      }
    },
    external_urls: {
      spotify: spotifySearch,
      deezer: String(item.link || "https://www.deezer.com/track/" + String(item.id))
    },
    uri: String(item.link || "https://www.deezer.com/track/" + String(item.id)),
    popularity: Math.max(0, Math.min(100, Math.round(rank / 10000))),
    _catalogSource: "deezer",
    _deezerArtistId: artistId,
    _deezerAlbumId: albumId,
    _deezerTrackId: String(item.id),
    _deezerIsrc: isrc
  };
}
export async function searchDeezerTracks(query, limit = 50, timeoutMs = 7000) {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  const data = await fetchGenreJson("https://api.deezer.com/search/track?" + params, timeoutMs);
  return (data?.data || []).map(normalizeDeezerTrack).filter(Boolean);
}

async function searchDeezerArtistTracks(artistName, limit = 20, timeoutMs = 7000) {
  const artistKey = normalizeMusicArtistKey(artistName);
  if (!artistKey) return [];
  const matchesArtist = tracks => (tracks || []).filter(track =>
    (track.artists || []).some(artist => normalizeMusicArtistKey(artist?.name) === artistKey)
  );
  // Plain-name search is more reliable for Deezer than its optional artist:
  // field syntax, which returns empty results for some real artists.
  const plain = matchesArtist(await searchDeezerTracks(artistName, limit, timeoutMs).catch(() => []));
  if (plain.length) return plain;
  const quoted = await searchDeezerTracks('artist:"' + String(artistName).replace(/["\\]/g, " ") + '"', limit, timeoutMs).catch(() => []);
  return matchesArtist(quoted);
}
async function getLastFmGenres(artistName, env) {
  const apiKey = env.LASTFM_API_KEY;
  if (!apiKey || !artistName) return [];
  try {
    const q = new URLSearchParams({ method: "artist.getTopTags", artist: artistName, api_key: apiKey, format: "json", autocorrect: "1" });
    const data = await fetchGenreJson("https://ws.audioscrobbler.com/2.0/?" + q);
    return (data?.toptags?.tag || []).filter(item => Number(item.count || 0) >= 10).slice(0, 10).map(item => item.name);
  } catch { return []; }
}
const CURATED_ARTIST_GENRES = new Map([
  ["the ghost inside", [
    { source: "Apple Music", genres: ["metalcore"] },
    { source: "Epitaph Records", genres: ["melodic hardcore"] }
  ]],
  ["falling in reverse", [{
    source: "MusicBrainz",
    genres: ["Post-Hardcore", "Pop Punk", "Melodic Metalcore", "Metalcore", "Emo"],
    url: "https://musicbrainz.org/artist/e56ab1ae-1cfa-4d0e-b33b-af31bff677c7"
  }]],
  // Altwall is a Russian-language band/genre catalog. Keep these entries
  // explicit and attributable; do not infer genres from artist names.
  ["amatory", [{ source: "Altwall", genres: ["Alternative Metal", "Modern Metal"], url: "https://altwall.net/groups.php?show=AMATORY" }]],
  ["evil not alone", [{ source: "Altwall", genres: ["Alternative Metal", "Nu Metal", "Rapcore"], url: "https://altwall.net/groups.php?show=evilnotalone" }]],
  ["психея", [{ source: "Altwall", genres: ["Alternative Metal", "Experimental"], url: "https://altwall.net/genres.php?show=13" }]],
  ["таймсквер", [{ source: "Altwall", genres: ["Alternative Metal"], url: "https://altwall.net/groups.php?show=taymskver" }]],
  ["ауткаст", [{ source: "Altwall", genres: ["Alternative Metal"], url: "https://altwall.net/genres.php?show=13" }]],
  ["ease of disgust", [{ source: "Altwall", genres: ["Deathcore"], url: "https://altwall.net/groups.php?show=easeofdisgust" }]],
  ["vector of underground", [{ source: "Altwall", genres: ["Death Metal", "Experimental"], url: "https://altwall.net/groups.php?show=vector" }]],
  ["totem", [{ source: "Altwall", genres: ["Melodic Metalcore"] }]],
  ["akado", [{ source: "Altwall", genres: ["Nu Metal", "Visual Kei"], url: "https://altwall.net/genres.php?show=21" }]],
  ["tracktor bowling", [{ source: "Altwall", genres: ["Alternative Rock", "Nu Metal"], url: "https://altwall.net/genres.php?show=21" }]],
  ["jane air", [{ source: "Altwall", genres: ["Alternative Rock"], url: "https://altwall.net/groups.php?show=janeair" }]],
  ["слот", [{ source: "Altwall", genres: ["Alternative Rock"], url: "https://altwall.net/groups.php?show=slot" }]],
  ["louna", [{ source: "Altwall", genres: ["Alternative Rock", "Nu Metal", "Post-Grunge"], url: "https://altwall.net/groups.php?show=louna" }]],
  ["wildways", [{ source: "Altwall", genres: ["Mainstream Post-Hardcore", "Melodic Metalcore"], url: "https://altwall.net/groups.php?show=wildways" }]],
  ["сруб", [{ source: "Altwall", genres: ["Coldwave", "Folk", "Post-Black Metal", "Post-Punk"], url: "https://altwall.net/groups.php?show=srub" }]],
  ["molecul", [{ source: "Altwall", genres: ["Electronic", "Nu Metal"], url: "https://altwall.net/genres.php?show=21" }]]
]);
export function getCuratedArtistGenreSources(artistName) {
  const key = String(artistName || "").trim().toLocaleLowerCase("ru").replace(/ё/g, "е");
  return CURATED_ARTIST_GENRES.get(key) || [];
}
async function getVerifiedArtistGenres(accessToken, artist, env = {}) {
  const artistName = String(artist?.name || "").trim();
  const [spotify, musicbrainz, deezer, lastfm, catalogEntry] = await Promise.all([
    artist?.id ? spotifyRequest("/artists/" + encodeURIComponent(artist.id), accessToken)
      .then(({ response, data }) => response.ok && Array.isArray(data?.genres) ? data.genres : []).catch(() => []) : [],
    getMusicBrainzGenres(artistName),
    getDeezerGenres(artistName),
    getLastFmGenres(artistName, env),
    getMusicCatalogArtist(env.DB, artistName).catch(() => null)
  ]);
  const votes = new Map();
  const sources = [];
  for (const [source, values] of [["Spotify", spotify], ["MusicBrainz", musicbrainz], ["Deezer", deezer], ["Last.fm", lastfm]]) {
    if (values.length) {
      sources.push(source);
      addGenreVotes(votes, values, source);
    }
  }
  for (const curated of getCuratedArtistGenreSources(artistName)) {
    if (!sources.includes(curated.source)) sources.push(curated.source);
    addGenreVotes(votes, curated.genres, curated.source);
  }
  if (catalogEntry?.genres?.length) {
    for (const source of catalogEntry.sources || ["Altwall"]) {
      if (!sources.includes(source)) sources.push(source);
      addGenreVotes(votes, catalogEntry.genres, source);
    }
  }
  const sourceLinks = [...new Set([...(catalogEntry?.urls || []), ...getCuratedArtistGenreSources(artistName).map(item => item.url).filter(Boolean)])];
  const genres = [...votes.values()]
    .map(item => ({ name: item.name, count: item.sources.size, sources: [...item.sources] }))
    .sort(compareMusicGenres)
    .slice(0, 4);
  return { genres, sources, sourceCount: sources.length, sourceLinks };
}
async function getSupplementalDeezerArtistInfo(artistName, env = {}) {
  const cacheKey = "music-metadata/artist-name/v3/" + encodeURIComponent(String(artistName || "").toLocaleLowerCase("ru"));
  return getCachedMusicMetadata(env.DB, cacheKey, async () => {
    const catalogEntry = await getMusicCatalogArtist(env.DB, artistName).catch(() => null);
    const curated = getCuratedArtistGenreSources(artistName);
    // Do not call slow external genre APIs when an attributed catalog or
    // curated Altwall entry already provides a usable answer.
    const needsExternalLookup = !catalogEntry?.genres?.length && !curated.some(item => item.genres?.length);
    const [musicbrainz, deezer, lastfm] = needsExternalLookup
      ? await Promise.all([getMusicBrainzGenres(artistName), getDeezerGenres(artistName), getLastFmGenres(artistName, env)])
      : [[], [], []];
    const votes = new Map();
    const sources = [];
    for (const [source, values] of [["MusicBrainz", musicbrainz], ["Deezer", deezer], ["Last.fm", lastfm]]) {
      if (values.length) { sources.push(source); addGenreVotes(votes, values, source); }
    }
    for (const item of curated) {
      if (!sources.includes(item.source)) sources.push(item.source);
      addGenreVotes(votes, item.genres, item.source);
    }
    if (catalogEntry?.genres?.length) {
      for (const source of catalogEntry.sources || ["Altwall"]) {
        if (!sources.includes(source)) sources.push(source);
        addGenreVotes(votes, catalogEntry.genres, source);
      }
    }
    const genres = [...votes.values()].map(item => ({
      name: item.name, count: item.sources.size, sources: [...item.sources]
    })).sort(compareMusicGenres).slice(0, 4);
    return {
      genres, sources, sourceCount: sources.length,
      sourceLinks: [...new Set([...(catalogEntry?.urls || []), ...curated.map(item => item.url).filter(Boolean)])]
    };
  });
}
function validMusicReleaseDate(value) {
  const date = String(value || "").trim();
  return /^(?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?(?:T.*)?)?$/.test(date) ? date : "";
}

const CURATED_ALBUM_RELEASE_DATES = new Map([
  ["second to sun|leviathan", {
    date: "2020-09-27",
    source: "Bandcamp",
    url: "https://secondtosun.bandcamp.com/album/leviathan"
  }],
  ["arcanum sanctum|pax instrumental version", {
    date: "2026-11-06",
    source: "Bandcamp",
    url: "https://arcanumsanctum.bandcamp.com/album/pax-instrumental-version"
  }],
  ["сруб|ележивика", {
    date: "2025-08-29",
    source: "MusicBrainz",
    url: "https://musicbrainz.org/release/d216a298-efc0-4098-bb0e-69c0fc4d5ecb"
  }]
]);
function getCuratedAlbumReleaseDate(artistName, albumName) {
  const normalize = value => String(value || "").normalize("NFKC")
    .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const key = normalize(artistName) + "|" + normalize(albumName);
  return CURATED_ALBUM_RELEASE_DATES.get(key) || null;
}

export async function enrichTrackMetadata(accessToken, tracks, env = {}) {
  const normalizedTracks = Array.isArray(tracks) ? tracks : [];
  const empty = { genres: [], sources: [], sourceCount: 0 };
  const isDeezerTrack = track => track?._catalogSource === "deezer" || /^deezer-\d+$/.test(String(track?.id || "")) || /deezer\.com\/track\/\d+/.test(String(track?.external_urls?.deezer || ""));
  const deezerTracks = normalizedTracks.filter(isDeezerTrack);
  const artistJobs = new Map();
  const albumJobs = new Map();
  const trackJobs = new Map();
  let artistIdJobCount = 0;
  let artistNameJobCount = 0;

  for (const track of deezerTracks) {
    const artistId = String(track._deezerArtistId || track.artists?.[0]?.id || "").replace(/^deezer-artist-/, "");
    const albumId = String(track._deezerAlbumId || track.album?.id || "").replace(/^deezer-album-/, "");
    const trackId = String(track._deezerTrackId || track.id || "").replace(/^deezer-/, "");
    const artistName = String(track.artists?.[0]?.name || "").trim();
    if (artistId && artistIdJobCount < 80 && !artistJobs.has(artistId)) {
      artistIdJobCount++;
      artistJobs.set(artistId, {
        fallback: [],
        load: async () => getCachedMusicMetadata(env.DB, "music-metadata/deezer-artist/" + artistId, async () => {
          const values = await getDeezerGenresById(artistId);
          return values;
        })
      });
    }
    // Avoid hammering Deezer with hundreds of album-detail requests before
    // ranking. Forty distinct albums are enough for the first candidate wave;
    // later selection refills missing dates from a separate short-lived cache.
    if (albumId && albumJobs.size < 40 && !validMusicReleaseDate(track.album?.release_date) && !albumJobs.has(albumId)) {
      albumJobs.set(albumId, {
        fallback: "",
        load: async () => getCachedMusicMetadata(
          env.DB, "music-metadata/deezer-album/v15/" + albumId,
          async () => getDeezerAlbumReleaseDate(albumId, track.artists?.[0]?.name, track.album?.name, 5000),
          30 * 86400000, 60000
        )
      });
    }
    if (artistName && artistNameJobCount < 80 && !artistJobs.has("name:" + artistName.toLocaleLowerCase("ru"))) {
      artistNameJobCount++;
      artistJobs.set("name:" + artistName.toLocaleLowerCase("ru"), {
        fallback: { genres: [], sources: [], sourceCount: 0, sourceLinks: [] },
        load: () => getSupplementalDeezerArtistInfo(artistName, env)
      });
    }
  }

  // Album release dates are required for every recommendation card. Run them
  // before slower artist-genre enrichment so genre lookups cannot starve years.
  await Promise.all([
    runMetadataJobs([...albumJobs.values()], 3),
    runMetadataJobs([...artistJobs.values()], 2)
  ]);

  // The track endpoint is a fallback only: do not spend a second request when
  // the album endpoint already supplied a valid release date.
  for (const track of deezerTracks) {
    const albumId = String(track._deezerAlbumId || track.album?.id || "").replace(/^deezer-album-/, "");
    const trackId = String(track._deezerTrackId || track.id || "").replace(/^deezer-/, "");
    const albumDate = validMusicReleaseDate(track.album?.release_date) || validMusicReleaseDate(albumJobs.get(albumId)?.value);
    if ((!albumId || albumJobs.has(albumId)) && !albumDate && trackId && trackJobs.size < 40 && !trackJobs.has(trackId)) {
      trackJobs.set(trackId, {
        fallback: "",
        load: async () => getCachedMusicMetadata(
          env.DB, "music-metadata/deezer-track/v15/" + trackId,
          async () => getDeezerTrackMetadata(trackId, 4500), 14 * 86400000, 60000
        )
      });
    }
  }
  await runMetadataJobs([...trackJobs.values()], 2);

  // Any catalog can omit release dates (not only Deezer). Resolve remaining
  // gaps for Spotify, Yandex and Deezer tracks through independent metadata
  // sources; cache both positive and short-lived negative lookups in D1.
  const releaseJobs = new Map();
  for (const track of normalizedTracks) {
    const albumId = String(track._deezerAlbumId || track.album?.id || "").replace(/^deezer-album-/, "");
    const trackId = String(track._deezerTrackId || track.id || "").replace(/^deezer-/, "");
    const albumDate = validMusicReleaseDate(track.album?.release_date) || validMusicReleaseDate(albumJobs.get(albumId)?.value);
    const trackMetadata = trackJobs.get(trackId)?.value || null;
    const trackDate = validMusicReleaseDate(trackMetadata?.releaseDate || (typeof trackMetadata === "string" ? trackMetadata : ""));
    const artistName = String(track.artists?.[0]?.name || "").trim();
    const albumName = String(track.album?.name || "").trim();
    const trackName = String(track.name || "").trim();
    const isrc = String(track._deezerIsrc || track.external_ids?.isrc || trackMetadata?.isrc || "").trim().toUpperCase();
    const curatedRelease = getCuratedAlbumReleaseDate(artistName, albumName);
    if (releaseJobs.size < 80 && !albumDate && !trackDate && !curatedRelease && artistName && trackName) {
      // A recording's first-release year can differ across tracks on compilations.
      const key = artistName.toLocaleLowerCase("ru") + "|" + trackName.toLocaleLowerCase("ru") + "|" + albumName.toLocaleLowerCase("ru");
      if (!releaseJobs.has(key)) {
        const cacheKey = "music-metadata/release-year-v21/" + encodeURIComponent(key);
        releaseJobs.set(key, {
          fallback: "",
          load: () => getCachedMusicMetadata(env.DB, cacheKey, async () =>
            getMusicBrainzAlbumReleaseDate(artistName, albumName, trackName, env, isrc), 30 * 86400000)
        });
      }
    }
  }
  await runMetadataJobs([...releaseJobs.values()], 2);

  const artistValues = new Map();
  for (const [id, job] of artistJobs) {
    if (id.startsWith("name:")) continue;
    artistValues.set(id, job.value || []);
  }
  const artistNames = new Map([...artistJobs].filter(([id]) => id.startsWith("name:"))
    .map(([id, job]) => [id.slice(5), job.value || empty]));
  const albumValues = new Map([...albumJobs].map(([id, job]) => [id, job.value || ""]));
  const trackValues = new Map([...trackJobs].map(([id, job]) => {
    const value = job.value || null;
    return [id, String(value?.releaseDate || (typeof value === "string" ? value : ""))];
  }));
  const releaseValues = new Map([...releaseJobs].map(([id, job]) => [id, job.value || ""]));
  for (const track of normalizedTracks) {
    const artistName = String(track?.artists?.[0]?.name || "").trim();
    const albumName = String(track?.album?.name || "").trim();
    const curated = getCuratedAlbumReleaseDate(artistName, albumName);
    if (!curated) continue;
    const trackName = String(track?.name || "").trim();
    const key = artistName.toLocaleLowerCase("ru") + "|" + trackName.toLocaleLowerCase("ru") + "|" + albumName.toLocaleLowerCase("ru");
    if (!releaseValues.get(key)) releaseValues.set(key, curated.date);
  }

  const nonDeezerTracks = normalizedTracks.filter(track => track?._catalogSource !== "deezer");
  const nonDeezerArtists = new Map();
  for (const track of nonDeezerTracks) {
    const artist = track?.artists?.[0];
    if (!artist?.name) continue;
    const key = String(artist.id || artist.name.toLocaleLowerCase("ru"));
    if (!nonDeezerArtists.has(key)) nonDeezerArtists.set(key, { artist, value: empty });
  }
  const jobs = [...nonDeezerArtists.entries()];
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const [key, job] = jobs[cursor++];
      try {
        const artistCacheKey = "music-metadata/verified-artist/v1/" +
          encodeURIComponent(String(job.artist?.name || key).toLocaleLowerCase("ru"));
        job.value = await getCachedMusicMetadata(env.DB, artistCacheKey,
          () => getVerifiedArtistGenres(accessToken, job.artist, env));
      } catch { job.value = empty; }
      nonDeezerArtists.set(key, job);
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, jobs.length) }, () => worker()));

  return normalizedTracks.map(track => {
    if (!isDeezerTrack(track)) {
      const artist = track?.artists?.[0];
      const artistName = String(artist?.name || "").trim();
      const albumName = String(track.album?.name || "").trim();
      const trackName = String(track.name || "").trim();
      const releaseKey = artistName.toLocaleLowerCase("ru") + "|" + trackName.toLocaleLowerCase("ru") + "|" + albumName.toLocaleLowerCase("ru");
      const releaseDate = validMusicReleaseDate(track.album?.release_date) || validMusicReleaseDate(releaseValues.get(releaseKey));
      const key = String(artist?.id || artistName.toLocaleLowerCase("ru"));
      const curatedRelease = getCuratedAlbumReleaseDate(artistName, albumName);
      return {
        ...track,
        album: {
          ...track.album,
          release_date: releaseDate,
          ...(curatedRelease ? { release_source: curatedRelease.source, release_source_url: curatedRelease.url } : {})
        },
        genreInfo: nonDeezerArtists.get(key)?.value || empty
      };
    }
    const artistId = String(track._deezerArtistId || track.artists?.[0]?.id || "").replace(/^deezer-artist-/, "");
    const artistName = String(track.artists?.[0]?.name || "").toLocaleLowerCase("ru");
    const deezerGenres = artistValues.get(artistId) || [];
    const secondary = artistNames.get(artistName) || empty;
    const genres = new Map();
    const sources = new Set();
    for (const genre of deezerGenres) {
      const key = normalizeGenre(genre);
      genres.set(key, { name: genre, count: 1, sources: ["Deezer"] });
      sources.add("Deezer");
    }
    for (const genre of secondary.genres || []) {
      const key = normalizeGenre(genre.name);
      const existing = genres.get(key);
      const genreSources = [...new Set([...(existing?.sources || []), ...(genre.sources || [])])];
      genres.set(key, { name: existing?.name || genre.name, count: genreSources.length, sources: genreSources });
    }
    const albumId = String(track._deezerAlbumId || track.album?.id || "").replace(/^deezer-album-/, "");
    const trackId = String(track._deezerTrackId || track.id || "").replace(/^deezer-/, "");
    const artistNameKey = String(track.artists?.[0]?.name || "").trim().toLocaleLowerCase("ru");
    const albumNameKey = String(track.album?.name || "").trim().toLocaleLowerCase("ru");
    const trackNameKey = String(track.name || "").trim().toLocaleLowerCase("ru");
    const releaseKey = artistNameKey + "|" + trackNameKey + "|" + albumNameKey;
    const curatedRelease = getCuratedAlbumReleaseDate(track.artists?.[0]?.name, track.album?.name);
    const releaseDate = validMusicReleaseDate(track.album?.release_date) || validMusicReleaseDate(albumValues.get(albumId)) ||
      validMusicReleaseDate(trackValues.get(trackId)) || validMusicReleaseDate(releaseValues.get(releaseKey)) ||
      validMusicReleaseDate(curatedRelease?.date);
    return {
      ...track,
      album: {
        ...track.album,
        release_date: releaseDate,
        ...(curatedRelease ? { release_source: curatedRelease.source, release_source_url: curatedRelease.url } : {})
      },
      genreInfo: {
        genres: [...genres.values()].sort(compareMusicGenres).slice(0, 4),
        sources: [...new Set([...sources, ...(secondary.sources || [])])],
        sourceCount: new Set([...sources, ...(secondary.sources || [])]).size,
        sourceLinks: secondary.sourceLinks || []
      }
    };
  });
}
export function buildVoiceTrackSummary(title, tracks, note = "", limit = 4) {
  const selected = (Array.isArray(tracks) ? tracks : []).slice(0, Math.max(1, Math.min(4, Number(limit) || 4)));
  const lines = selected.map((track, index) => {
    const artist = (track?.artists || []).map(item => String(item?.name || "").trim()).filter(Boolean).join(", ");
    const year = String(track?.album?.release_date || "").slice(0, 4);
    const genres = (track?.genreInfo?.genres || []).map(item => String(item?.name || "").trim()).filter(Boolean).slice(0, 2);
    return (index + 1) + ". " + (artist ? artist + " — " : "") + String(track?.name || "Без названия") +
      (genres.length ? ", жанр: " + genres.join(", ") : "") + (year ? ", " + year : "");
  });
  const parts = [title, note, ...lines].map(value => String(value || "").trim().replace(/[.!?]+$/g, "")).filter(Boolean);
  return parts.length ? parts.join(". ") + "." : "Не удалось подготовить музыкальную подборку.";
}

export function buildTrackRecommendationMessages(title, tracks, note = "") {
  return tracks.map((track, index) => {
    const artists = (track.artists || []).map(artist => artist.name).join(", ");
    const primaryArtist = (track.artists || [])[0]?.name || "Исполнитель не указан";
    const source = track._catalogSource || (String(track.id || "").startsWith("yandex-") ? "yandex" : "spotify");
    const trackUrl = source === "deezer"
      ? track.external_urls?.deezer || track.external_urls?.spotify
      : source === "yandex"
        ? track.external_urls?.yandex || track.external_urls?.spotify
        : track.external_urls?.spotify || track.external_urls?.deezer || track.external_urls?.yandex ||
          "https://open.spotify.com/track/" + track.id;
    const trackLinkLabel = source === "deezer" ? "Открыть в Deezer"
      : source === "yandex" ? "Открыть в Яндекс Музыке" : "Открыть в Spotify";
    const youtubeSearchUrl = "https://www.youtube.com/results?search_query=" + encodeURIComponent(primaryArtist + " " + track.name + " official audio");
    const album = track.album?.name || "Альбом не указан";
    const albumUrl = source === "deezer"
      ? track.album?.external_urls?.deezer || track.album?.external_urls?.spotify
      : source === "yandex"
        ? track.album?.external_urls?.yandex || track.album?.external_urls?.spotify
        : track.album?.external_urls?.spotify || track.album?.external_urls?.deezer || track.album?.external_urls?.yandex;
    const year = String(track.album?.release_date || "").slice(0, 4) || "год не указан";
    const genreInfo = track.genreInfo || { genres: [], sources: [], sourceCount: 0 };
    const genres = genreInfo.genres?.length
      ? genreInfo.genres.map(genre => genre.name).join(", ")
      : "не подтверждены";
    const sourceLine = genreInfo.sources?.length ? genreInfo.sources.join(", ") : "нет данных";
    const sourceLinks = (genreInfo.sourceLinks || []).filter(url => /^https:\/\//i.test(String(url))).slice(0, 2);
    const sourceLinksLine = sourceLinks.length
      ? "\nКаталог: " + sourceLinks.map(url => '<a href="' + escapeTelegram(url) + '">Открыть источник</a>').join(" · ")
      : "";
    const releaseSourceLine = track.album?.release_source && /^https:\/\//i.test(String(track.album?.release_source_url || ""))
      ? '\nИсточник года: <a href="' + escapeTelegram(track.album.release_source_url) + '">' + escapeTelegram(track.album.release_source) + '</a>'
      : "";
    const details = "<tg-spoiler>" + "Альбом: " + escapeTelegram(album) +
      "\nЖанры: " + escapeTelegram(genres) +
      "\nИсточники жанров: " + escapeTelegram(sourceLine) + sourceLinksLine +
      "\nГод: " + escapeTelegram(year) + releaseSourceLine +
      '\n<a href="' + escapeTelegram(trackUrl) + '">' + trackLinkLabel + '</a>' +
      (albumUrl ? '\n<a href="' + escapeTelegram(albumUrl) + '">Альбом</a>' : "") +
      ' · <a href="' + escapeTelegram(youtubeSearchUrl) + '">Поиск на YouTube</a>' + "</tg-spoiler>";
    const heading = index === 0
      ? "<b>" + escapeTelegram(title) + "</b>" + (note ? "\n" + escapeTelegram(note) : "") + "\n\n"
      : "";
    return {
      text: heading + (index + 1) + ". <b>" + escapeTelegram(primaryArtist) + " — " +
        escapeTelegram(track.name) + "</b>\n" + details,
      reply_markup: {
        inline_keyboard: [[
          { text: "👍 Нравится", callback_data: "mf:l:" + String(track.id) },
          { text: "👎 Не нравится", callback_data: "mf:d:" + String(track.id) }
        ]]
      }
    };
  });
}

async function renderTrackList(accessToken, title, tracks, note = "", chatId, db, env, stateOverride = null, options = {}) {
  if (!tracks.length) return "Не удалось найти подходящие треки в доступных музыкальных каталогах.";
  const enriched = !options.skipMetadataEnrichment
    ? (await enrichTrackMetadata(accessToken || "", tracks, env)).map(track =>
        track.genreInfo?.genres?.length || !track._catalogGenreInfo?.genres?.length
          ? track
          : { ...track, genreInfo: track._catalogGenreInfo })
    : tracks.map(track => {
        const artistName = String((track.artists || [])[0]?.name || "");
        const curated = getCuratedArtistGenreSources(artistName);
        const genres = [...new Map(curated.flatMap(item => item.genres || [])
          .map(name => [normalizeGenre(name), { name, count: 1, sources: ["Altwall"] }])).values()];
        return {
          ...track,
          genreInfo: track.genreInfo || track._catalogGenreInfo || {
            genres,
            sources: curated.length ? [...new Set(curated.map(item => item.source))] : [],
            sourceCount: curated.length
          }
        };
      });
  let state = null;
  if (chatId) {
    const loaded = stateOverride || await loadMusicRecommendationState(chatId, db);
    state = { ...loaded, trackMeta: { ...(loaded.trackMeta || {}) } };
  }
  const messages = buildTrackRecommendationMessages(title, enriched, note);
  if (!chatId) return messages.map(message => message.text).join("\n\n");
  const voiceText = buildVoiceTrackSummary(title, enriched, note, 4);
  const currentIds = new Set(enriched.map(track => String(track.id)).filter(Boolean));
  const currentKeys = new Set(enriched.map(recommendationTrackKey).filter(Boolean));
  // personalizedMusic prepares a provisional state before delivery; remove this
  // batch from the base so Alice can commit only the tracks she actually speaks.
  const baseTrackIds = (state.recentTrackIds || []).filter(id => !currentIds.has(String(id)));
  const baseTrackKeys = (state.recentTrackKeys || []).filter(key => !currentKeys.has(key));
  return {
    messages,
    voiceText,
    voiceRecommendations: enriched.slice(0, 4).map(track => ({
      id: String(track.id || ""),
      title: String(track.name || ""),
      primaryArtist: String((track.artists || [])[0]?.name || ""),
      artists: (track.artists || []).map(artist => String(artist?.name || "")).filter(Boolean).join(", ")
    })).filter(track => track.id && track.title),
    afterSend: async (count = enriched.length) => {
      const safeCount = Math.max(1, Math.min(enriched.length, Math.trunc(Number(count) || enriched.length)));
      const delivered = enriched.slice(0, safeCount);
      const trackMeta = { ...(state.trackMeta || {}) };
      for (const track of delivered) {
        if (!track.id) continue;
        const artists = (track.artists || []).map(artist => artist.name).join(", ");
        const primaryArtist = (track.artists || [])[0]?.name || "Исполнитель не указан";
        trackMeta[String(track.id)] = {
          name: track.name,
          artists,
          primaryArtist,
          genres: (track.genreInfo?.genres || []).map(item => String(item?.name || "").trim()).filter(Boolean),
          genreSources: track.genreInfo?.sources || [],
          genreSourceLinks: track.genreInfo?.sourceLinks || []
        };
      }
      return saveMusicRecommendationState(chatId, {
        ...state,
        recentTrackIds: [...new Set([...baseTrackIds, ...delivered.map(track => String(track.id)).filter(Boolean)])],
        recentTrackKeys: [...new Set([...baseTrackKeys, ...delivered.map(recommendationTrackKey).filter(Boolean)])],
        trackMeta,
        updatedAt: new Date().toISOString()
      }, db);
    }
  };
}
const RUSSIAN_ARTIST_NAMES = new Set([
  "слот", "stigmata", "amatory", "louna", "tracktor bowling", "wildways",
  "the korea", "5diez", "7000$", "психея", "нуки", "сруб", "маврин", "ария",
  "catharsis", "оригами", "jane air", "animal джаз", "порнофильмы", "пилот",
  "эпидемия", "anacondaz", "король и шут", "княzz", "аркона",
  "slaughter to prevail", "lumen", "конец солнечных дней", "ддт", "ногу свело!",
  "evil not alone", "таймсквер", "ауткаст", "ease of disgust",
  "vector of underground", "totem", "akado", "molecul", "garotta",
  "decontrolled", "небослов", "почему коммутатор молчит", "висельник",
  "химера", "пионерлагерь пыльная радуга", "7раса", "otto dix",
  "sangvis", "the contradiction", "terror inside", "ulf dallir",
  "зелёный горошек", "ядрица", "поляриs", "йошкин котъ", "джон нэш",
  "нет неба", "ink.visitor", "8бит", "deviltears", "оранжевый свет",
  "морок", "альгиз", "чёрная жемчужина", "sacra", "electric chinas", "fire'n'roll"
]);
export function isRussianLanguageTrack(track, additionalRussianArtists = new Set()) {
  const title = String(track?.name || "");
  const album = String(track?.album?.name || "");
  const artists = (track?.artists || []).map(artist => String(artist?.name || ""));
  const hasCyrillic = /[А-Яа-яЁё]/u.test(title + " " + album + " " + artists.join(" "));
  const knownRussianAct = artists.some(name => {
    const normalized = name.toLocaleLowerCase("ru").trim();
    return RUSSIAN_ARTIST_NAMES.has(normalized) || additionalRussianArtists.has(normalized);
  });
  return hasCyrillic || knownRussianAct;
}

export function isMusicProfileFresh(profile, maxAgeMs = 6 * 60 * 60 * 1000, now = Date.now()) {
  const updatedAt = Date.parse(profile?.snapshotUpdatedAt || "");
  return Number.isFinite(updatedAt) && now >= updatedAt && now - updatedAt < maxAgeMs;
}

export function hasUsableMusicProfile(profile) {
  return Boolean(profile && (
    (profile.artists || []).length || (profile.tracks || []).length ||
    (profile.recent || []).length || (profile.saved || []).length ||
    (profile.libraryArtists || []).length
  ));
}

export function mergeMusicProfiles(live, cached) {
  if (!hasUsableMusicProfile(live)) return cached || live;
  const merge = (a, b, key) => {
    const seen = new Set();
    return [...(a || []), ...(b || [])].filter(item => {
      const id = String(item?.id || "");
      const name = String(typeof item === "string" ? item : item?.name || "").toLocaleLowerCase("ru");
      const identity = id || name;
      if (!identity || seen.has(identity)) return false;
      seen.add(identity);
      return true;
    }).slice(0, 500);
  };
  return {
    ...cached,
    ...live,
    artists: merge(live.artists, cached?.artists),
    tracks: merge(live.tracks, cached?.tracks),
    recent: merge(live.recent, cached?.recent),
    saved: merge(live.saved, cached?.saved),
    libraryArtists: merge(live.libraryArtists, cached?.libraryArtists),
    genres: merge(live.genres, cached?.genres, "name"),
    primaryGenres: merge(live.primaryGenres, cached?.primaryGenres, "name"),
    broadGenres: merge(live.broadGenres, cached?.broadGenres, "name"),
    topTracksAvailable: Boolean(live.topTracksAvailable || cached?.topTracksAvailable),
    snapshotUpdatedAt: new Date().toISOString(),
    snapshotSources: ["Spotify live", ...(cached?.snapshotSources || [])]
  };
}

const LEARNED_MUSIC_GENRES = [
  "progressive metal", "groove metal", "metalcore", "djent", "post-hardcore",
  "nu metal", "deathcore", "death metal", "black metal", "thrash metal",
  "doom metal", "technical death metal", "alternative metal", "industrial metal",
  "post-metal", "melodic death metal", "hardcore", "mathcore", "heavy metal",
  "folk rock", "russian rock", "alternative rock", "hard rock", "melodic metal",
  "dark folk rock", "folk metal", "symphonic metal", "progressive rock",
  "punk rock", "post-punk", "indie rock", "visual kei", "experimental", "rock"
];
export function prependLikedArtistCandidates(candidates = [], likedArtists = []) {
  const result = [...candidates];
  for (const name of likedArtists) {
    const artist = String(name || "").trim();
    if (artist && !result.includes(artist)) result.unshift(artist);
  }
  return result;
}

export function getMusicFeedbackSignals(feedback = {}) {
  const likedArtists = new Set();
  const dislikedArtistTracks = new Map();
  const likedGenres = new Set();
  const dislikedGenreTracks = new Map();
  for (const [id, item] of Object.entries(feedback || {})) {
    const artist = String(item?.primaryArtist || "").trim();
    const trackKey = String(item?.name || item?.trackName || id).toLocaleLowerCase("ru").trim();
    if (item?.vote === "like") {
      if (artist) likedArtists.add(artist);
      for (const genre of item.genres || []) if (genre) likedGenres.add(String(genre).trim());
    }
    if (item?.vote === "dislike") {
      if (artist) { const key = artist.toLocaleLowerCase("ru"); const set = dislikedArtistTracks.get(key) || new Set(); set.add(trackKey); dislikedArtistTracks.set(key, set); }
      for (const genre of item.genres || []) { const key = String(genre || "").trim().toLocaleLowerCase("ru"); if (key) { const set = dislikedGenreTracks.get(key) || new Set(); set.add(trackKey); dislikedGenreTracks.set(key, set); } }
    }
  }
  return {
    likedArtists: [...likedArtists],
    avoidedArtists: [...dislikedArtistTracks.entries()].filter(([, tracks]) => tracks.size >= 2).map(([name]) => name),
    likedGenres: [...likedGenres],
    avoidedGenres: [...dislikedGenreTracks.entries()].filter(([, tracks]) => tracks.size >= 2).map(([name]) => name)
  };
}

export function getMusicFeedbackScoreBonus(track, likedArtists = [], likedGenres = []) {
  const likedArtistKeys = new Set((likedArtists || []).map(normalizeMusicArtistKey).filter(Boolean));
  const artistMatch = (track?.artists || []).some(artist => likedArtistKeys.has(normalizeMusicArtistKey(artist?.name)));
  const genreKey = normalizeGenre(track?._discoveryGenre || "");
  const likedGenreMatch = Boolean(genreKey && (likedGenres || []).some(genre =>
    normalizeGenre(genre) === genreKey || genreKey.includes(normalizeGenre(genre))
  ));
  return (artistMatch ? 35 : 0) + (likedGenreMatch ? 15 : 0);
}

export function normalizeSharedMusicPreferences(preferences = []) {
  const result = { likedArtists: [], avoidedArtists: [], likedGenres: [], avoidedGenres: [] };
  for (const item of Array.isArray(preferences) ? preferences : []) {
    if (item?.category !== "music" || typeof item.text !== "string") continue;
    const sourceText = item.text.trim();
    const isArtist = /^(?:исполнитель|artist):\s*/iu.test(sourceText);
    const term = sourceText.replace(/^(?:исполнитель|artist):\s*/iu, "").trim();
    if (!term) continue;
    const isAvoid = item.sentiment === "avoid" || item.sentiment === "dislike";
    const genres = LEARNED_MUSIC_GENRES.filter(genre => term.toLocaleLowerCase("ru").includes(genre));
    if (genres.length) {
      (isAvoid ? result.avoidedGenres : result.likedGenres).push(...genres);
    } else if (isArtist || !/музык|жанр|подборк|тяж[её]лая\s+музык/iu.test(term)) {
      (isAvoid ? result.avoidedArtists : result.likedArtists).push(term);
    }
  }
  for (const key of Object.keys(result)) result[key] = [...new Set(result[key].map(value => value.trim()).filter(Boolean))];
  return result;
}

async function personalizedMusic(accessToken, chatId, db, env, mode = "new", options = {}) {
  // Alice voice keeps the same profile signals and discovery breadth; only independent I/O is overlapped.
  const profileKey = "music-profile/chat-" + String(chatId || "default") + ".json";
  const [cachedProfile, storedLimit] = await Promise.all([
    getJson(db, profileKey, null).catch(() => null),
    getJson(db, SPOTIFY_RATE_LIMIT_KEY, null).catch(() => null)
  ]);
  const storedUntil = Number(storedLimit?.until || 0);
  spotifyRateLimitedUntil = Math.max(spotifyRateLimitedUntil, storedUntil);
  const cachedProfileFresh = isMusicProfileFresh(cachedProfile);
  // Refresh both listening sources concurrently. The Spotify snapshot is not
  // replaced by a reduced profile: the same artists, history and library data
  // are merged with the cached snapshot after both refreshes settle.
  const liveProfilePromise = accessToken && !cachedProfileFresh && Date.now() >= spotifyRateLimitedUntil
    ? getMusicProfile(accessToken, env, { lightweight: true, fast: options.fast }).catch(error => {
        if (error?.status !== 429) console.warn("Spotify profile refresh failed:", error?.name || "Error");
        return null;
      })
    : Promise.resolve(null);
  const yandexProfilePromise = maybeSyncYandexMusicProfile(env, undefined, options.executionCtx);
  const [liveProfile, yandexProfile] = await Promise.all([liveProfilePromise, yandexProfilePromise]);
  if (spotifyRateLimitedUntil > Date.now()) {
    await putJson(db, SPOTIFY_RATE_LIMIT_KEY, { until: spotifyRateLimitedUntil, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  const p = mergeMusicProfiles(liveProfile || {}, cachedProfile) || {};
  p.artists = Array.isArray(p.artists) ? p.artists : [];
  p.tracks = Array.isArray(p.tracks) ? p.tracks : [];
  p.recent = Array.isArray(p.recent) ? p.recent : [];
  p.saved = Array.isArray(p.saved) ? p.saved : [];
  p.libraryArtists = Array.isArray(p.libraryArtists) ? p.libraryArtists : [];
  p.genres = Array.isArray(p.genres) ? p.genres : [];
  p.primaryGenres = Array.isArray(p.primaryGenres) ? p.primaryGenres : [];
  p.yandexMusic = yandexProfile;
  const linkedProfile = env.USER_PROFILE_ID
    ? null
    : await findUserProfile(db, "telegram", chatId).catch(() => null);
  const activeProfileId = env.USER_PROFILE_ID || linkedProfile?.id || "";
  const libraryLearning = activeProfileId
    ? await syncMusicLibraryPreferences(db, activeProfileId, {
        spotify: p.saved || [],
        yandex: p.yandexMusic?.saved || []
      }).catch(error => {
        console.warn("Music library preference sync failed:", error?.name || "Error");
        return null;
      })
    : null;
  if (hasUsableMusicProfile(liveProfile || {})) {
    await putJson(db, profileKey, {
      ...p,
      snapshotUpdatedAt: new Date().toISOString(),
      snapshotSources: ["Spotify"]
    }).catch(error => console.warn("Spotify profile snapshot could not be saved:", error?.name || "Error"));
  }
  const yandexArtists = p.yandexMusic?.artists || [];
  const yandexTracks = [...(p.yandexMusic?.recent || []), ...(p.yandexMusic?.saved || [])];
  const learned = normalizeSharedMusicPreferences(env.USER_PROFILE_PREFERENCES || libraryLearning?.preferences || linkedProfile?.preferences || []);
  const sharedLikedArtists = learned.likedArtists;
  const state = await loadMusicRecommendationState(chatId, db);
  const feedbackSignals = getMusicFeedbackSignals(state.feedback || {});
  const sharedAvoidArtists = new Set([...learned.avoidedArtists, ...feedbackSignals.avoidedArtists].map(term => term.toLocaleLowerCase("ru")));
  const sharedLikedGenres = [...new Set([...learned.likedGenres, ...feedbackSignals.likedGenres])];
  const sharedAvoidGenres = [...new Set([...learned.avoidedGenres, ...feedbackSignals.avoidedGenres])];
  // The cached profile already includes top tracks, recent plays, and saved tracks.
  // Avoid a second round of overlapping /me endpoints on every recommendation request.
  const listenedTrackIds = new Set();
  const sharedAvoidFeedback = Object.fromEntries([...sharedAvoidArtists].map((name, index) => [
    "shared-profile-" + index, { vote: "dislike", primaryArtist: name }
  ]));
  const recommendationState = {
    ...state,
    feedback: { ...(state.feedback || {}), ...sharedAvoidFeedback }
  };
  const exclusionIndex = createMusicExclusionIndex({
    spotifyProfile: p,
    yandexProfile: p.yandexMusic,
    listenedTrackIds,
    recommendationState
  });
  const likedArtistNames = [...new Set([
    ...feedbackSignals.likedArtists,
    ...sharedLikedArtists
  ])];
  const libraryGenres = [...new Set([
    ...(p.primaryGenres || p.genres || []).filter(genre => /metal|core|death|groove|djent|post-hardcore|alternative metal|nu metal|industrial metal/i.test(genre)),
    ...sharedLikedGenres
  ])].filter(genre => !sharedAvoidGenres.some(avoid => avoid.toLocaleLowerCase("ru") === String(genre).toLocaleLowerCase("ru")));

  // Expand the user's actual top artists into adjacent scenes instead of searching
  // broad genre terms that tend to return the same popular local artist repeatedly.
  const neighbors = {
    "amatory": ["Stigmata", "Jane Air", "Слот", "Tracktor Bowling", "Нуки"],
    "black veil brides": ["Motionless In White", "Falling In Reverse", "Ice Nine Kills", "Asking Alexandria", "Bullet For My Valentine"],
    "parkway drive": ["August Burns Red", "As I Lay Dying", "While She Sleeps", "Miss May I", "The Ghost Inside"],
    "bullet for my valentine": ["Trivium", "Killswitch Engage", "As I Lay Dying", "All That Remains", "Miss May I", "Parkway Drive", "August Burns Red", "The Devil Wears Prada", "Unearth"],
    "as i lay dying": ["Killswitch Engage", "All That Remains", "Parkway Drive", "August Burns Red", "Miss May I", "The Ghost Inside", "Unearth"],
    "asking alexandria": ["The Word Alive", "Memphis May Fire", "Blessthefall", "From First To Last", "We Came As Romans"],
    "deadlands": ["If Not For Me", "VCTMS", "The Gloom In The Corner", "Dying Wish", "Darkmatter"],
    "jane air": ["Louna", "Tracktor Bowling", "Слот", "Психея", "Wildways"],
    "bring me the horizon": ["Bad Omens", "I Prevail", "Dayseeker", "Sleep Token", "Bullet For My Valentine"],
    "the plot in you": ["Thousand Below", "Caskets", "Holding Absence", "Dayseeker"],
    "gradience": ["Currents", "Polaris", "ERRA", "Invent Animate"],
    "trivium": ["Killswitch Engage", "Lamb of God", "Sylosis", "Machine Head"],
    "carnifex": ["Shadow of Intent", "Whitechapel", "Fit For An Autopsy", "Lorna Shore"],
    "architects": ["While She Sleeps", "Northlane", "Silent Planet", "Spiritbox"],
    "gojira": ["Orbit Culture", "Fit For An Autopsy", "Mastodon", "Rivers of Nihil", "The Ocean", "Decapitated", "Car Bomb"],
    "meshuggah": ["Vildhjarta", "Humanity's Last Breath", "Car Bomb", "Frontierer", "Tesseract", "Animals as Leaders"],
    "lamb of god": ["Machine Head", "Sylosis", "DevilDriver", "Chimaira", "Trivium", "Sepultura"],
    "jinjer": ["Spiritbox", "Unprocessed", "Twelve Foot Ninja", "VOLA", "Sicksense", "Tesseract"]
  };
  const candidates = [];
  const candidateProfileArtists = [...p.artists, ...(p.libraryArtists || []).slice(0, 40), ...yandexArtists.slice(0, 40), ...sharedLikedArtists.map(name => ({ name }))];
  const familiarArtists = new Set(candidateProfileArtists.map(a => String(a.name || "").toLocaleLowerCase("ru")));
  const russianArtists = [
    "Слот", "Stigmata", "Amatory", "Louna", "Tracktor Bowling", "Wildways",
    "The Korea", "5diez", "7000$", "Психея", "Нуки", "Сруб", "Маврин", "Ария",
    "Catharsis", "Оригами", "Jane Air", "Animal ДжаZ", "Порнофильмы",
    "Пилот", "Эпидемия", "Анакондаз", "Аркона", "Lumen", "Evil Not Alone",
    "ТАйМСКВЕР", "Ауткаст", "Ease of Disgust", "Vector of Underground",
    "Totem", "Akado", "Molecul", "Garotta", "Decontrolled", "7000$",
    "Небослов", "Почему Коммутатор Молчит", "Висельник", "Химера",
    "Пионерлагерь Пыльная Радуга", "7раса", "Otto Dix", "Sangvis",
    "The Contradiction", "Shokran", "Terror Inside", "Ulfdallir",
    "Зелёный Горошек", "Ядрица", "Поляриs", "Йошкин КотЪ", "Джон Нэш",
    "Нет Неба", "Ink.Visitor", "8БИТ", "Deviltears", "Оранжевый Свет",
    "Морок", "Альгиз", "Чёрная Жемчужина", "Sacra", "Electric Chinas", "Fire'n'Roll"
  ];
  let russianCatalogNames = [];
  let russianCatalogItems = [];
  if (mode === "russian" || mode === "foreign") {
    const russianCatalog = await getMusicCatalogArtists(db, { country: "Россия", limit: 600 }).catch(() => []);
    russianCatalogItems = russianCatalog.filter(isHeavyMusicCatalogArtist);
    russianCatalogNames = [...new Set(russianCatalogItems.map(item => item.name))];
  }
  const russianArtistKeys = new Set([...russianArtists, ...russianCatalogNames]
    .map(normalizeMusicArtistKey).filter(Boolean));
  if (mode === "russian") {
    // Interleave curated Russian acts with freshly catalogued Russian bands,
    // so bounded search waves cover both familiar favourites and new names.
    for (let index = 0; index < Math.max(russianArtists.length, russianCatalogNames.length); index++) {
      if (russianArtists[index]) candidates.push(russianArtists[index]);
      if (russianCatalogNames[index]) candidates.push(russianCatalogNames[index]);
    }
  } else if (mode === "familiar" || mode === "personal") {
    // Personal recommendations start from the user's actual listening profile;
    // familiar mode applies the stricter "known artist only" selector.
    for (const artist of candidateProfileArtists) {
      const name = String(artist.name || "").trim();
      if (name && !candidates.includes(name)) candidates.push(name);
    }
  } else if (mode === "foreign") {
    // Put verified non-Russian favourites first, then broaden to neighbouring
    // international acts. This keeps the foreign mode productive during Spotify 429s.
    for (const artist of candidateProfileArtists) {
      const name = String(artist.name || "").trim();
      if (name && !russianArtistKeys.has(normalizeMusicArtistKey(name)) && !candidates.includes(name)) candidates.push(name);
    }
    for (const artist of candidateProfileArtists) {
      const key = String(artist.name || "").toLocaleLowerCase("ru");
      for (const name of neighbors[key] || []) {
        if (!russianArtistKeys.has(normalizeMusicArtistKey(name)) && !candidates.includes(name)) candidates.push(name);
      }
    }
  } else {
    for (const artist of candidateProfileArtists) {
      const key = String(artist.name || "").toLocaleLowerCase("ru");
      for (const name of neighbors[key] || []) {
        if (!familiarArtists.has(name.toLocaleLowerCase("ru")) && !candidates.includes(name)) candidates.push(name);
      }
    }
    // Keep profile artists as the final reserve, never ahead of adjacent acts.
    for (const artist of candidateProfileArtists) {
      const name = String(artist.name || "").trim();
      if (name && !candidates.includes(name)) candidates.push(name);
    }
  }
  // Explicit likes are a discovery signal, not merely a familiar-artist flag.
  const eligibleLikedArtists = mode === "foreign"
    ? likedArtistNames.filter(name => !russianArtistKeys.has(normalizeMusicArtistKey(name)))
    : likedArtistNames;
  candidates.splice(0, candidates.length, ...prependLikedArtistCandidates(candidates, eligibleLikedArtists));
  const defaults = mode === "russian" ? [] : ["Gojira", "Meshuggah", "Jinjer", "Spiritbox", "Currents", "Polaris", "While She Sleeps", "Bad Omens", "Killswitch Engage", "Lamb of God"];
  for (const name of defaults) {
    if (mode === "foreign" && russianArtistKeys.has(normalizeMusicArtistKey(name))) continue;
    if (!familiarArtists.has(name.toLocaleLowerCase("ru")) && !candidates.includes(name)) candidates.push(name);
  }

  const adjacentGenres = ["progressive metal", "groove metal", "metalcore", "djent", "post-hardcore", "nu metal", "deathcore", "industrial metal"];
  const fallbackMetalGenres = ["metalcore", "progressive metal", "death metal", "black metal", "doom metal"];
  const baseGenres = libraryGenres.length ? libraryGenres : fallbackMetalGenres;
  const searchGenres = (mode === "adjacent"
    ? [...new Set([...baseGenres, ...adjacentGenres])]
    : baseGenres).filter(genre =>
      !sharedAvoidGenres.some(avoid => avoid.toLocaleLowerCase("ru") === genre.toLocaleLowerCase("ru"))
    ).slice(0, mode === "adjacent" ? 10 : 5);
  const recommendationTarget = options.telegram ? 10 : (options.fast ? 4 : 10);
  const candidateCacheKey = "music-candidates/chat-" + String(chatId || "default") + ".json";
  const candidateCache = await getJson(db, candidateCacheKey, null).catch(() => null);
  const candidateCacheUpdatedAt = Date.parse(candidateCache?.updatedAt || "");
  const cachedCandidateTracks = !options.forceLiveCatalog && candidateCache?.mode === mode &&
    JSON.stringify(candidateCache?.searchGenres || []) === JSON.stringify(searchGenres) &&
    Number.isFinite(candidateCacheUpdatedAt) &&
    Date.now() >= candidateCacheUpdatedAt && Date.now() - candidateCacheUpdatedAt < 30 * 60 * 1000
      ? (Array.isArray(candidateCache.tracks) ? candidateCache.tracks : [])
      : [];
  const injectedTestCandidateTracks = env.MIGRATION_TEST_MODE === "true" &&
    Array.isArray(options.testCandidateTracks) ? options.testCandidateTracks : [];
  const reusableCandidateTracks = injectedTestCandidateTracks.length
    ? injectedTestCandidateTracks
    : cachedCandidateTracks;
  // A fresh cache with several alternatives already satisfies the request;
  // rerank it against current likes/dislikes without waiting on external APIs.
  const hasReusableCandidateCache = reusableCandidateTracks.length >= recommendationTarget * 3;
  // Keep the first pass compact to stay below Spotify's app-wide rate limit.
  // If the account exposes no genre metadata, use a small set of broad terms.
  const catalogCandidateItems = mode === "russian" || mode === "familiar" ? [] :
    (await getMusicCatalogArtists(db, { genres: searchGenres, limit: 240 }).catch(() => []))
      .filter(item => item.genres?.length)
      .filter(item => mode !== "foreign" || (
        String(item.country || "").toLocaleLowerCase("ru") !== "россия" &&
        !russianArtistKeys.has(normalizeMusicArtistKey(item.name))
      ))
      .filter(item => !familiarArtists.has(item.name.toLocaleLowerCase("ru")) && !candidates.includes(item.name));
  const catalogCandidates = catalogCandidateItems.map(item => item.name);
  if (catalogCandidates.length) candidates.splice(Math.min(6, candidates.length), 0, ...catalogCandidates);
  const musicDiagnostics = env.MIGRATION_TEST_MODE === "true" ? {
    mode,
    profileArtistNames: candidateProfileArtists.map(item => String(item?.name || "")).filter(Boolean).slice(0, 24),
    candidateNames: candidates.slice(0, 80),
    catalogCandidateCount: catalogCandidateItems.length
  } : null;
  const primarySearchTerms = mode === "familiar"
    ? []
    : mode === "russian"
      ? ["русский металл", "русский металкор", "русский дэткор", "русский хардкор"]
        .map(genre => ({ genre, query: genre }))
      : (searchGenres.length ? searchGenres.slice(0, 2) : ["metalcore", "progressive metal"])
        .map(genre => ({ genre, query: genre }));
  let spotifyRateLimited = !accessToken || Date.now() < spotifyRateLimitedUntil;
  let genreBatches = [];
  let batches = [];
  if (accessToken && Date.now() >= spotifyRateLimitedUntil && !hasReusableCandidateCache) {
    try {
      // Genre and artist searches are independent. Run their small, bounded
      // batches concurrently so voice requests do not pay both network latencies.
      const artistSearchLimit = mode === "russian" ? 16 : 8;
      const [genreResults, artistResults] = await Promise.all([
        searchInWaves(primarySearchTerms, async item => {
          if (spotifyRateLimited || Date.now() < spotifyRateLimitedUntil) return [];
          try {
            return (await searchSpotifyTracks(accessToken, item.query, 50, { fast: options.fast }))
              .map(track => ({ ...track, _discoveryGenre: item.genre }));
          } catch (error) {
            if (error?.status === 429 || error?.status >= 500) spotifyRateLimited = true;
            return [];
          }
        }, 2),
        searchInWaves(candidates.slice(0, artistSearchLimit), async name => {
          if (spotifyRateLimited || Date.now() < spotifyRateLimitedUntil) return [];
          try {
            const found = await searchSpotifyTracks(accessToken, 'artist:"' + name + '"', 20, { fast: options.fast });
            return found.filter(track => (track.artists || []).some(a =>
              String(a.name || "").toLocaleLowerCase("ru") === name.toLocaleLowerCase("ru")));
          } catch (error) {
            if (error?.status === 429 || error?.status >= 500) spotifyRateLimited = true;
            return [];
          }
        }, 3)
      ]);
      genreBatches = genreResults;
      batches = artistResults;
    } catch (error) {
      if (error?.status !== 429) throw error;
      spotifyRateLimited = true;
    }
  }
  // A Spotify 429 must not short-circuit the independent Yandex/Deezer catalogs.
  // Even with an empty provider profile, use the curated heavy-music seed/catalog
  // candidates; return an honest empty-state only after those sources are tried.
  const yandexQueries = [...new Set([
    ...primarySearchTerms.map(item => item.query),
    ...candidates.slice(0, options.telegram ? 24 : (mode === "russian" ? 24 : 8))
  ].map(value => String(value || "").trim()).filter(Boolean))].slice(0, options.telegram ? (mode === "russian" ? 20 : 18) : options.fast ? (mode === "russian" ? 10 : 6) : (mode === "russian" ? 16 : 9));
  // Start the full Yandex catalog pass before waiting for Spotify's searches.
  // Both catalogs use the same profile-derived terms and are ranked together.
  const yandexCatalogPromise = hasReusableCandidateCache ? Promise.resolve([]) : (async () => {
    try {
      const yandexBatches = await searchInWaves(yandexQueries, async query => {
        try { return await searchYandexMusicTracks(query, env, 20, options.telegram ? 3500 : options.fast ? 1000 : 4500); }
        catch (error) {
          console.warn("Yandex Music catalog search failed:", error?.name || "Error");
          return [];
        }
      }, 6);
      return uniqueTracks(yandexBatches.flat());
    } catch (error) {
      console.warn("Yandex Music catalog unavailable:", error?.name || "Error");
      return [];
    }
  })();
  // Run profile-derived Deezer fallback lookups alongside Yandex rather than
  // waiting for one catalog before starting the other. Alice voice keeps its
  // strict latency budget; Telegram can use a wider background search batch.
  const deezerFallbackPromise = !hasReusableCandidateCache && (spotifyRateLimited || mode === "russian" || mode === "foreign") ? (async () => {
    if (options.fast) {
      // Voice requests have a strict latency budget. Search a bounded set of
      // profile/catalog artists and broad genre terms concurrently, but never
      // let unrelated popular results from a broad query dilute the metal mix.
      const terms = mode === "russian"
        ? ["русский металл", "русский металкор", "русский дэткор", "русский хардкор", "Russian metalcore", "русский рок", "русская альтернатива", "Russian alternative metal", "Russian hardcore"]
        : ["metalcore", "progressive metal", "death metal", "black metal", "doom metal"];
      const artistNames = [...new Set(candidates.slice(0, options.telegram ? 48 : (mode === "russian" ? 16 : 4)).map(String).filter(Boolean))];
      const [artistBatches, broadBatches] = await Promise.all([
        searchInWaves(artistNames, name =>
          searchDeezerArtistTracks(name, 20, options.telegram ? 4500 : 850), 8),
        Promise.all(terms.slice(0, options.telegram ? (mode === "russian" ? 9 : 5) : 2).map(term =>
          searchDeezerTracks(term, 40, options.telegram ? 4500 : 850).catch(() => [])
        ))
      ]);
      const trustedBroad = filterMusicTracksToCandidateArtists(broadBatches.flat(), candidates);
      return uniqueTracks([...artistBatches.flat(), ...trustedBroad]);
    }
    const timeoutMs = 7000;
    // Explicit likes get a dedicated plain-name lookup as well as the
    // quoted Deezer artist syntax. Deezer's public search sometimes treats
    // the quoted form as a literal phrase and returns no exact artist match.
    const [likedArtistBatches, deezerArtistBatches] = await Promise.all([
      searchInWaves(likedArtistNames.slice(0, 8), name =>
        searchDeezerArtistTracks(name, 30, timeoutMs), 4),
      searchInWaves(candidates.slice(0, mode === "russian" ? 48 : 16), name =>
        searchDeezerArtistTracks(name, 20, timeoutMs), mode === "russian" ? 12 : 8)
    ]);
    const exactTracks = uniqueTracks([...likedArtistBatches.flat(), ...deezerArtistBatches.flat()]);
    let tracks = exactTracks;
    if (!exactTracks.length || mode === "russian") {
      const terms = mode === "russian"
        ? ["русский металл", "русский металкор", "русский дэткор", "русский хардкор", "Russian metalcore"]
        : ["metalcore", "progressive metal", "death metal", "black metal", "doom metal"];
      const broadTracks = (await Promise.all(terms.map(term =>
        searchDeezerTracks(term, 50, timeoutMs).catch(() => [])
      ))).flat();
      tracks = uniqueTracks([...exactTracks, ...filterMusicTracksToCandidateArtists(broadTracks, candidates)]);
    }
    return tracks;
  })() : Promise.resolve([]);
  // Keep the merged catalog mutable for the existing reserve-expansion path.
  let [yandexCatalog, deezerFallback] = await Promise.all([yandexCatalogPromise, deezerFallbackPromise]);
  // Genre-search results from public catalogs can drift into unrelated popular
  // acts. Keep only artists already supported by the profile or heavy-music catalog.
  yandexCatalog = filterMusicTracksToCandidateArtists(yandexCatalog, candidates);
  if (musicDiagnostics) {
    musicDiagnostics.yandexTrackCount = yandexCatalog.length;
    musicDiagnostics.deezerTrackCount = deezerFallback.length;
    musicDiagnostics.deezerArtistCount = new Set(deezerFallback.flatMap(track => (track.artists || []).map(artist => normalizeMusicArtistKey(artist.name)))).size;
  }
  if (spotifyRateLimitedUntil > Date.now()) {
    await putJson(db, SPOTIFY_RATE_LIMIT_KEY, { until: spotifyRateLimitedUntil, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  // Keep the list consistently useful: aim for ten distinct tracks, while
  // preserving listening history, feedback, language, and artist diversity.
  const artistCounts = new Map();
  const picks = [];
  const preferredDiscoveryArtists = candidates.slice(0, 160);
  const seenRecommendationKeys = new Set();
  const allowInjectedTestFixtures = shouldAllowSyntheticMusicFixtures(env, options);
  const rankedTracks = uniqueTracks([
    ...genreBatches.flat(), ...batches.flat(), ...yandexCatalog, ...deezerFallback,
    ...reusableCandidateTracks
  ])
    // Deterministic fixtures are allowed only in the explicit test harness.
    // They must never be reused from a cache or leak into a user-facing command.
    .filter(track => allowInjectedTestFixtures || !isSyntheticMusicTrack(track))
    .filter(track => {
      const key = recommendationTrackKey(track);
      if (!key || seenRecommendationKeys.has(key)) return false;
      seenRecommendationKeys.add(key);
      return true;
    })
    .sort((a, b) =>
      (scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, searchGenres) +
        getMusicFeedbackScoreBonus(b, likedArtistNames, sharedLikedGenres)) -
      (scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, searchGenres) +
        getMusicFeedbackScoreBonus(a, likedArtistNames, sharedLikedGenres))
    );
  if (musicDiagnostics) {
    musicDiagnostics.rankedTrackCount = rankedTracks.length;
    musicDiagnostics.rankedSample = rankedTracks.slice(0, 12).map(track => ({
      title: track.name, artist: track.artists?.[0]?.name || "", albumId: track._deezerAlbumId || track.album?.id || ""
    }));
  }
  // First pass prioritizes one track per artist. A second, softer pass below
  // may use a second track from an artist only if the catalog cannot fill the list.
  const diversityCandidates = [...rankedTracks];
  const selectionRules = {
    picks,
    artistCounts,
    maxTracksPerArtist: 1,
    exclusionIndex,
    mode,
    familiarArtists,
    likedArtists: new Set(likedArtistNames.map(name => String(name).toLocaleLowerCase("ru").trim()).filter(Boolean)),
    sharedAvoidArtists,
    sharedAvoidGenres,
    russianArtistNames: new Set([...russianArtists, ...russianCatalogNames].map(name => String(name).toLocaleLowerCase("ru").trim())),
    limit: recommendationTarget,
    allowSyntheticFixtures: shouldAllowSyntheticMusicFixtures(env, options)
  };
  addEligibleRecommendationTracks({ candidates: rankedTracks, ...selectionRules });

  // When Spotify is available, make one bounded broader pass through its catalog.
  if ((!options.fast || options.telegram) && picks.length < recommendationTarget && !spotifyRateLimited && (mode === "new" || mode === "adjacent" || mode === "foreign")) {
    const fallbackTerms = ["groove metal", "alternative metal"]
      .filter(genre => !sharedAvoidGenres.some(avoid => avoid.toLocaleLowerCase("ru") === genre.toLocaleLowerCase("ru")));
    const fallbackBatches = await searchInWaves(fallbackTerms, term =>
      searchSpotifyTracks(accessToken, term, 50, { fast: options.fast }).catch(error => { if (error?.status === 429) spotifyRateLimited = true; return []; })
    );
    const fallbackRanked = uniqueTracks(fallbackBatches.flat())
      .sort((a, b) => scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, fallbackTerms) -
        scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, fallbackTerms));
    diversityCandidates.push(...fallbackRanked);
    addEligibleRecommendationTracks({ candidates: fallbackRanked, ...selectionRules });
  }

  // If ten safe recommendations are still unavailable, expand the independent
  // catalogs. This path deliberately does not call Spotify while it is rate-limited.
  if ((!options.fast || options.telegram) && picks.length < recommendationTarget && (mode === "new" || mode === "adjacent" || mode === "foreign")) {
    const reserveTerms = [...new Set([
      ...searchGenres,
      "metalcore", "progressive metal", "deathcore", "groove metal", "djent", "alternative metal"
    ])].filter(term => !sharedAvoidGenres.some(avoid =>
      avoid.toLocaleLowerCase("ru") === String(term).toLocaleLowerCase("ru")
    )).slice(0, 6);
    const reserveArtistTerms = options.telegram ? candidates.slice(6, 24) : options.fast ? candidates.slice(16, 22) : candidates.slice(6, 18);
    const reserveYandexQueries = [...new Set([...reserveTerms, ...reserveArtistTerms])].slice(0, options.telegram ? 18 : options.fast ? 6 : 18);
    const reserveYandexBatches = await searchInWaves(reserveYandexQueries, async term => {
      try { return await searchYandexMusicTracks(term, env, 30, options.telegram ? 4500 : options.fast ? 2200 : 4500); }
      catch (error) {
        console.warn("Yandex Music reserve search failed:", error?.name || "Error");
        return [];
      }
    }, options.fast ? 6 : 2);
    const reserveYandex = uniqueTracks(reserveYandexBatches.flat());
    yandexCatalog = uniqueTracks([...yandexCatalog, ...reserveYandex]);
    const reserveRankedYandex = reserveYandex
      .sort((a, b) => scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, reserveTerms) -
        scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, reserveTerms));
    diversityCandidates.push(...reserveRankedYandex);
    addEligibleRecommendationTracks({ candidates: reserveRankedYandex, ...selectionRules });

    // If the first reserve wave nearly fills the list, search a second set of
    // adjacent artists instead of stopping one or two tracks short.
    if (picks.length < recommendationTarget) {
      const nextArtistTerms = candidates.slice(18, 30);
      const nextYandexBatches = await searchInWaves(nextArtistTerms, async term => {
        try { return await searchYandexMusicTracks(term, env, 30, options.fast ? 2200 : 4500); }
        catch (error) {
          console.warn("Yandex Music extended reserve search failed:", error?.name || "Error");
          return [];
        }
      }, options.fast ? 6 : 2);
      const nextYandex = uniqueTracks(nextYandexBatches.flat());
      yandexCatalog = uniqueTracks([...yandexCatalog, ...nextYandex]);
      const nextRankedYandex = nextYandex.sort((a, b) =>
        scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, reserveTerms) -
        scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, reserveTerms));
      diversityCandidates.push(...nextRankedYandex);
      addEligibleRecommendationTracks({ candidates: nextRankedYandex, ...selectionRules });
    }

    // Deezer is queried only if Yandex still cannot complete the list.
    if (picks.length < recommendationTarget) {
      const reserveDeezerArtistTerms = options.telegram ? candidates.slice(24, 48) : options.fast ? candidates.slice(16, 22) : candidates.slice(24, 40);
      const reserveDeezerArtistBatches = await searchInWaves(reserveDeezerArtistTerms, name =>
        searchDeezerArtistTracks(name, 20, options.telegram ? 5000 : options.fast ? 3200 : 7000),
      options.fast ? 12 : 4);
      const reserveDeezerBatches = await Promise.all(["metalcore", "progressive metal", "death metal", "black metal", "doom metal"].map(term =>
        searchDeezerTracks(term, 50, options.telegram ? 5000 : options.fast ? 3200 : 7000).catch(() => [])
      ));
      const reserveDeezer = uniqueTracks([
        ...reserveDeezerArtistBatches.flat(),
        ...filterMusicTracksToCandidateArtists(reserveDeezerBatches.flat(), candidates)
      ]);
      deezerFallback = uniqueTracks([...deezerFallback, ...reserveDeezer]);
      reserveDeezer.sort((a, b) => scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, reserveTerms) -
          scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, reserveTerms));
      diversityCandidates.push(...reserveDeezer);
      addEligibleRecommendationTracks({ candidates: reserveDeezer, ...selectionRules });
    }
  }

  // Russian discovery has a much larger curated/catalog roster than the
  // first bounded wave. Continue through later verified artists before
  // returning a short list; generic "Russian metal" searches are too noisy.
  if (mode === "russian" && picks.length < recommendationTarget) {
    const reserveRussianNames = candidates.slice(48, 180);
    const reserveRussianBatches = await searchInWaves(reserveRussianNames, name =>
      searchDeezerArtistTracks(name, 20, options.telegram ? 5000 : 7000),
    12);
    const reserveRussianTracks = uniqueTracks(reserveRussianBatches.flat());
    diversityCandidates.push(...reserveRussianTracks);
    addEligibleRecommendationTracks({ candidates: reserveRussianTracks, ...selectionRules });
  }

  // Keep a short-lived candidate pool so the next request can re-rank the
  // same discovered tracks with newly recorded likes/dislikes even if a public
  // provider returns an empty or rate-limited response on the following call.
  const refreshedCandidatePool = uniqueTracks([
    ...diversityCandidates, ...rankedTracks, ...yandexCatalog, ...deezerFallback
  ]).filter(track => selectionRules.allowSyntheticFixtures || !isSyntheticMusicTrack(track)).slice(0, 250);
  if (refreshedCandidatePool.length) {
    await putJson(db, candidateCacheKey, {
      updatedAt: new Date().toISOString(),
      mode,
      searchGenres,
      tracks: refreshedCandidatePool
    }).catch(error => console.warn("Music candidate pool cache could not be saved:", error?.name || "Error"));
  }

  // Only relax diversity after every available source/expansion pass has had
  // a chance to contribute distinct artists. Re-run safely: the selector skips
  // already picked IDs and normalized artist/title keys.
  if (picks.length < recommendationTarget) {
    const relaxedCandidates = uniqueTracks(diversityCandidates)
      .sort((a, b) => scoreMusicDiscoveryTrack(b, preferredDiscoveryArtists, searchGenres) -
        scoreMusicDiscoveryTrack(a, preferredDiscoveryArtists, searchGenres));
    addEligibleRecommendationTracks({
      candidates: relaxedCandidates,
      ...selectionRules,
      maxTracksPerArtist: 2
    });
  }

  // A recommendation is not eligible for delivery until its release year is
  // confirmed. Resolve only release dates here (not every genre source) to keep
  // the voice/Telegram path bounded; cards without a date are replaced.
  const dateResolutionDiagnostics = [];
  let reserveCheckedCount = 0;
  let reservePoolCount = 0;
  const confirmReleaseDate = async track => {
    const providedReleaseDate = validMusicReleaseDate(track?.album?.release_date);
    let releaseDate = providedReleaseDate;
    let albumDateResolved = false;
    let trackDateResolved = false;
    const deezerAlbumUrlId = String(track?.album?.external_urls?.deezer || "").match(/deezer\.com\/album\/(\d+)/)?.[1] || "";
    const deezerTrackUrlId = String(track?.external_urls?.deezer || "").match(/deezer\.com\/track\/(\d+)/)?.[1] || "";
    const albumId = String(track?._deezerAlbumId || deezerAlbumUrlId ||
      (/^deezer-album-/.test(String(track?.album?.id || "")) ? track.album.id : "")).replace(/^deezer-album-/, "");
    const trackId = String(track?._deezerTrackId || deezerTrackUrlId || track?.id || "").replace(/^deezer-/, "");
    const isDeezer = track?._catalogSource === "deezer" || Boolean(track?._deezerAlbumId || track?._deezerTrackId || deezerAlbumUrlId || deezerTrackUrlId) || /^deezer-/.test(String(track?.id || ""));
    if (!releaseDate && isDeezer && /^\d+$/.test(albumId)) {
      releaseDate = validMusicReleaseDate(await getCachedMusicMetadata(
        env.DB, "music-metadata/deezer-album/v16/" + albumId,
        () => getDeezerAlbumReleaseDate(
          albumId, track.artists?.[0]?.name, track.album?.name,
          options.telegram ? 4500 : options.fast ? 2500 : 7000, Boolean(options.fast && !options.telegram)
        ), 30 * 86400000, 30000
      ));
      albumDateResolved = Boolean(releaseDate);
    }
    if (!releaseDate && isDeezer && /^\d+$/.test(trackId)) {
      const metadata = await getCachedMusicMetadata(
        env.DB, "music-metadata/deezer-track/v15/" + trackId,
        () => getDeezerTrackMetadata(trackId, options.telegram ? 4500 : options.fast ? 2500 : 7000),
        14 * 86400000, 60000
      );
      releaseDate = validMusicReleaseDate(metadata?.releaseDate || "");
      trackDateResolved = Boolean(releaseDate);
    }
    const curated = getCuratedAlbumReleaseDate(track?.artists?.[0]?.name, track?.album?.name);
    releaseDate = releaseDate || validMusicReleaseDate(curated?.date);
    if (musicDiagnostics && dateResolutionDiagnostics.length < 180) dateResolutionDiagnostics.push({
      id: String(track?.id || ""), title: String(track?.name || ""), artist: String(track?.artists?.[0]?.name || ""),
      album: String(track?.album?.name || ""), albumId, trackId, isDeezer,
      providedReleaseDate, albumDateResolved, trackDateResolved,
      curatedDate: validMusicReleaseDate(curated?.date), resolvedReleaseDate: releaseDate
    });
    return {
      ...track,
      album: {
        ...track.album,
        release_date: releaseDate,
        ...(curated ? { release_source: curated.source, release_source_url: curated.url } : {})
      }
    };
  };
  const confirmReleaseDates = async tracks => {
    const results = new Array(tracks.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < tracks.length) {
        const index = cursor++;
        results[index] = await confirmReleaseDate(tracks[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, tracks.length) }, () => worker()));
    return results;
  };
  const selectedWithMetadata = await confirmReleaseDates(picks);
  const confirmedPicks = selectedWithMetadata.filter(track =>
    validMusicReleaseDate(track?.album?.release_date));
  if (musicDiagnostics) {
    musicDiagnostics.picksBeforeDateConfirmation = picks.length;
    musicDiagnostics.dateRejectedCount = selectedWithMetadata.length - confirmedPicks.length;
    musicDiagnostics.confirmedBeforeReserve = confirmedPicks.length;
  }
  picks.splice(0, picks.length, ...confirmedPicks);
  artistCounts.clear();
  for (const track of picks) {
    for (const artist of track.artists || []) {
      const key = String(artist?.name || "").trim().toLocaleLowerCase("ru");
      if (key) artistCounts.set(key, (artistCounts.get(key) || 0) + 1);
    }
  }
  if (picks.length < recommendationTarget) {
    const selectedKeys = new Set(picks.map(recommendationTrackKey).filter(Boolean));
    const reservePool = uniqueTracks([
      ...diversityCandidates, ...rankedTracks, ...yandexCatalog, ...deezerFallback
    ]).filter(track => !selectedKeys.has(recommendationTrackKey(track)));
    reservePoolCount = reservePool.length;
    // Date-less candidates are discarded, then replaced from a wider verified
    // provider pool rather than stopping after a tiny reserve sample.
    const reserveLimit = Math.min(reservePool.length, options.fast && !options.telegram ? 40 : 60);
    for (let offset = 0; offset < reserveLimit && picks.length < recommendationTarget; offset += 12) {
      const reserveBatch = reservePool.slice(offset, offset + 12);
      reserveCheckedCount += reserveBatch.length;
      const datedReserve = (await confirmReleaseDates(reserveBatch))
        .filter(track => validMusicReleaseDate(track?.album?.release_date));
      addEligibleRecommendationTracks({ candidates: datedReserve, ...selectionRules });
    }
  }

  if (env.MIGRATION_TEST_MODE === "true" && String(chatId || "").startsWith("migration-test-")) {
    await putJson(env.DB, "music-debug/chat-" + String(chatId) + ".json", {
      mode,
      candidateArtistCount: candidates.length,
      candidateArtists: candidates.slice(0, 60),
      yandexTrackCount: yandexCatalog.length,
      deezerTrackCount: deezerFallback.length,
      rankedTrackCount: rankedTracks.length,
      diversityTrackCount: diversityCandidates.length,
      confirmedTrackCount: picks.length,
      spotifyRateLimited,
      hasReusableCandidateCache,
      searchGenres
    }).catch(() => {});
  }

  let nextState = state;
  if (picks.length) {
    // Preserve the full history and commit it only after Telegram confirms delivery.
    const nextIds = [...new Set([...state.recentTrackIds, ...picks.map(track => String(track.id))])];
    const nextKeys = [...new Set([...(state.recentTrackKeys || []), ...picks.map(recommendationTrackKey)])];
    nextState = { ...state, recentTrackIds: nextIds, recentTrackKeys: nextKeys, updatedAt: new Date().toISOString() };
  }
  if (musicDiagnostics) {
    musicDiagnostics.reservePoolCount = reservePoolCount;
    musicDiagnostics.reserveCheckedCount = reserveCheckedCount;
    musicDiagnostics.dateResolutionChecks = dateResolutionDiagnostics;
    musicDiagnostics.finalTrackCount = picks.length;
    musicDiagnostics.finalTracks = picks.map(track => ({ title: track.name, artist: track.artists?.[0]?.name || "", year: track.album?.release_date || "" }));
    await putJson(db, "music-diagnostics/chat-" + String(chatId || "default") + ".json", musicDiagnostics).catch(() => {});
  }
  if (!picks.length) {
    const providerNotice = spotifyRateLimited
      ? "Spotify сейчас недоступен или ограничен; независимые каталоги Яндекс Музыки и Deezer не вернули подходящих новых треков. "
      : "Spotify и независимые музыкальные каталоги пока не вернули подходящих новых треков. ";
    if (mode === "familiar") return providerNotice + "Не нашёл новых треков знакомых исполнителей.";
    if (mode === "russian") return providerNotice + "Не нашёл подтверждённых российских и русскоязычных треков. Попробуй позже или расширь жанры.";
    if (mode === "foreign") return providerNotice + "Не нашёл новых зарубежных треков без повторов. Попробуй расширить жанры.";
    if (mode === "adjacent") return providerNotice + "Даже в смежных направлениях не нашлось новых подходящих треков без повторов.";
    return providerNotice + "Подходящие новые треки в текущем круге жанров закончились. Могу расширить поиск на смежные направления или включить уже знакомых исполнителей, но с новыми песнями.";
  }
  const title = mode === "familiar" ? "Новые треки знакомых исполнителей" : mode === "adjacent" ? "Расширенная подборка" : mode === "russian" ? "Русская музыка · персональная подборка" : mode === "foreign" ? "Зарубежная музыка · персональная подборка" : "Персональная подборка" + (spotifyRateLimited ? " · резервный каталог" : "");
  const note = (spotifyRateLimited
      ? (yandexCatalog.length && deezerFallback.length
          ? "Spotify сейчас недоступен или ограничен. Использую Яндекс Музыку и Deezer."
          : yandexCatalog.length
            ? "Spotify сейчас недоступен или ограничен. Использую Яндекс Музыку."
            : deezerFallback.length
              ? "Spotify сейчас недоступен или ограничен. Использую Deezer; Яндекс Музыка не вернула подходящие результаты."
              : reusableCandidateTracks.length
                ? "Spotify сейчас недоступен или ограничен. Использую сохранённый каталог рекомендаций и музыкальный профиль; новые данные из резервных источников пока недоступны."
                : "Spotify сейчас недоступен или ограничен. Резервные каталоги не вернули подходящие результаты.")
      : mode === "familiar" ? "Знакомые исполнители · новые для тебя треки." : mode === "adjacent" ? "Поиск расширен на смежные направления." : mode === "russian" ? "Российские и русскоязычные исполнители; учитываю кириллицу и проверенный список групп." : mode === "foreign" ? "Зарубежные исполнители; кириллические названия и русскоязычные группы исключены." : "По твоему профилю.") +
    " Не более половины подборки — уже прослушанные треки; ранее рекомендованные и дизлайкнутые исключаются." +
    (picks.length < recommendationTarget ? "\nНашлось только " + picks.length + " подходящих треков." : "");
  const catalogGenreMap = new Map(
    [...russianCatalogItems, ...catalogCandidateItems]
      .map(item => [normalizeMusicArtistKey(item.name), item])
      .filter(([key, item]) => key && item?.genres?.length)
  );
  const profileGenreMap = new Map(
    candidateProfileArtists
      .filter(item => Array.isArray(item?.genres) && item.genres.length)
      .map(item => [normalizeMusicArtistKey(item.name), item])
  );
  for (const track of picks) {
    const artistKey = normalizeMusicArtistKey(track?.artists?.[0]?.name);
    const catalogArtist = catalogGenreMap.get(artistKey);
    const profileArtist = profileGenreMap.get(artistKey);
    const genreNames = catalogArtist?.genres?.length ? catalogArtist.genres : (profileArtist?.genres || []);
    if (!genreNames.length) continue;
    const sources = catalogArtist?.sources?.length ? catalogArtist.sources : ["Spotify"];
    track._catalogGenreInfo = {
      genres: genreNames.map(name => ({ name: String(name), count: 1, sources })),
      sources,
      sourceCount: sources.length,
      sourceLinks: catalogArtist?.urls || []
    };
  }
  return renderTrackList(accessToken, title, picks, note, chatId, db, env, nextState, {
    // Alice can use cached catalog/profile genres without network enrichment;
    // Telegram cards additionally query independent genre sources.
    // Telegram callbacks run in the background, so they can afford bounded
    // metadata enrichment even when Spotify is rate-limited. Keep Alice's
    // latency-sensitive voice path on cached/curated metadata only.
    skipMetadataEnrichment: Boolean(!options.telegram && (options.fast || (mode === "russian" && spotifyRateLimited)))
  });
}
async function similarMusic(accessToken, query, chatId, db, env) {
  const q=String(query||"").trim();
  if(!q)return "Укажи исполнителя или трек: «Похожее на Gojira».";
  const ap=new URLSearchParams({q,type:"artist",limit:"5"});
  const tp=new URLSearchParams({q,type:"track",limit:"5"});
  const [a,t]=await Promise.all([spotifyRequest("/search?"+ap,accessToken),spotifyRequest("/search?"+tp,accessToken)]);
  const artist = a.data?.artists?.items?.[0];
  const track = t.data?.tracks?.items?.[0];
  const normalizeQuery = input => String(input || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const exactTrackMatch = track && normalizeQuery(track.name) === normalizeQuery(q);
  const seed = exactTrackMatch ? track.artists?.[0] : artist || track?.artists?.[0];
  const verified = seed?.name ? await getVerifiedArtistGenres(accessToken, seed, env) : { genres: [] };
  const genres = [...new Set([...(seed?.genres || []), ...(verified.genres || []).map(item => item.name)])];
  const queries = genres.slice(0, 5).map(g => 'genre:"' + g + '"');
  if (!queries.length && seed?.name) {
    // Spotify's related-artists and genre metadata can be empty for some accounts.
    // Fall back to the user's established heavy-music discovery lanes rather than
    // returning an empty list or recommending the seed artist itself.
    queries.push(...["metalcore", "progressive metal", "groove metal", "post-hardcore", "deathcore"]
      .map(genre => 'genre:"' + genre + '"'));
  }
  if (!queries.length) return "Не нашёл ориентир в Spotify. Уточни название.";
  const batches = await Promise.all(queries.map(x => searchSpotifyTracks(accessToken, x, 30).catch(() => [])));
  const names=new Set((track?.artists||[]).map(x=>x.name.toLowerCase()));
  if (seed?.name) names.add(String(seed.name).toLowerCase());
  const state = await loadMusicRecommendationState(chatId, db);
  const listenedIds = await getListenedTrackIds(accessToken);
  const yandexProfile = await maybeSyncYandexMusicProfile(env);
  const exclusionIndex = createMusicExclusionIndex({
    yandexProfile,
    listenedTrackIds: listenedIds,
    recommendationState: state
  });
  const candidates = uniqueTracks(batches.flat()).filter(x =>
    (x.artists || []).every(y => !names.has(y.name.toLowerCase())) && !exclusionIndex.has(x)
  );
  const picks = [];
  addEligibleRecommendationTracks({ candidates, picks, exclusionIndex, limit: 8, maxTracksPerArtist: 2 });
  return renderTrackList(accessToken, "Похожая музыка на " + q, picks,
    "Подборка по жанровой близости; не более половины — из прослушанного.", chatId, db, env, state);
}
async function genreMusic(accessToken, query, chatId, db, env) {
  const q = String(query || "").trim();
  if (!q) return "Укажи жанр или настроение: «Жанр progressive metal».";
  let tracks = await searchSpotifyTracks(accessToken, 'genre:"' + q + '"', 50).catch(() => []);
  if (!tracks.length) tracks = await searchSpotifyTracks(accessToken, q, 50);
  const state = await loadMusicRecommendationState(chatId, db);
  const listenedIds = await getListenedTrackIds(accessToken);
  const yandexProfile = await maybeSyncYandexMusicProfile(env);
  const exclusionIndex = createMusicExclusionIndex({
    yandexProfile,
    listenedTrackIds: listenedIds,
    recommendationState: state
  });
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: uniqueTracks(tracks).filter(track => !exclusionIndex.has(track)),
    picks,
    exclusionIndex,
    limit: 8,
    maxTracksPerArtist: 2
  });
  return renderTrackList(accessToken, "Подборка: " + q, picks,
    "Подборка по жанру; не более половины — из прослушанного.", chatId, db, env, state);
}

export function extractSpotifyRecommendationText(result) {
  if (typeof result === "string") return result;
  if (Array.isArray(result?.messages)) {
    return result.messages.map(message =>
      typeof message === "string" ? message : String(message?.text || "")
    ).filter(Boolean).join("\n\n");
  }
  if (typeof result?.text === "string") return result.text;
  if (typeof result?.voiceText === "string") return result.voiceText;
  return "";
}

export function classifySpotifyRecommendationResult(result) {
  const recommendationText = extractSpotifyRecommendationText(result);
  const trackCount = (recommendationText.match(/\d+\. <b>/g) || []).length;
  let status = "empty_response";
  if (trackCount > 0) status = "recommendations";
  else if (/подходящие новые треки в текущем круге жанров закончились/i.test(recommendationText)) status = "no_new_tracks";
  else if (/spotify (?:временно )?ограничил доступ/i.test(recommendationText)) status = "provider_limited";
  else if (recommendationText) status = "no_recommendations";
  return {
    status,
    trackCount,
    recommendationText,
    ok: status === "recommendations" || status === "no_new_tracks" || status === "provider_limited"
  };
}

export async function handleSpotifyCommand(text, chatId, env = {}, options = {}) {
  try {
    const value = String(text || "").trim();
    if (/^(?:синхронизируй|обнови)\s+(?:историю\s+)?яндекс\s+музык(?:и|у)|^\/yandex_sync$/i.test(value)) {
      const result = await syncYandexMusicProfile(env);
      if (!result.connected) return "Яндекс Музыка пока не подключена. Открой ссылку подключения, чтобы авторизовать аккаунт.";
      return "Синхронизация Яндекс Музыки завершена.\nИстория: " + result.historyCount + " треков.\nЛюбимые: " + result.likedCount + " треков." +
        (result.stale ? "\nСохранил прежнюю историю: новые данные пока недоступны." : "") +
        (result.likesStale ? "\nИзбранное оставил по предыдущей полной синхронизации: часть треков не удалось проверить." : "");
    }
    const recommendationMatch = /^(?:персональные рекомендации|подбери мне музыку|посоветуй музыку|моя музыка|что мне послушать)$/i.test(value) || value.toLowerCase() === "/music_recommend";
    const expandedMatch = /^(?:расширь поиск|расширь жанры|смежные жанры|\/expand)$/i.test(value);
    const familiarMatch = /^(?:знакомые исполнители|включи знакомых исполнителей|новые треки знакомых|\/familiar)$/i.test(value);
    const russianMatch = /^(?:русская музыка|российская музыка|русский рок|русский металл|русская подборка|\/music_ru)$/i.test(value);
    const foreignMatch = /^(?:зарубежная музыка|иностранная музыка|зарубежный рок|зарубежный металл|зарубежная подборка|\/music_foreign)$/i.test(value);
    if (recommendationMatch || expandedMatch || familiarMatch || russianMatch || foreignMatch) {
      let accessToken = null;
      try { accessToken = await getAccessToken(env); }
      catch (error) { console.warn("Spotify unavailable; continuing with alternate music catalog:", error?.name || "Error"); }
      const mode = expandedMatch ? "adjacent" : familiarMatch ? "familiar" : russianMatch ? "russian" : foreignMatch ? "foreign" : "new";
      return await personalizedMusic(accessToken, chatId, env.DB, env, mode, options);
    }
    if (/^(?:каталог исполнителей|каталог жанров|аналитика музыки|статистика музыкального каталога|\/music_catalog)$/i.test(value)) {
      const stats = await getMusicCatalogStats(env.DB);
      const refreshedAt = stats.updatedAt ? new Date(stats.updatedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "ещё не обновлялся";
      const topGenres = stats.topGenres.map(item => "• " + item.name + " — " + item.count).join("\n");
      const sourceNames = {
        Altwall: "Altwall", DARKSIDE: "DARKSIDE", RostovRock: "RostovRock",
        MetalUnderground: "Metal Underground", TheMetalNet: "TheMetalNet", IMUDB: "IMUDB",
        Strah: "Strah", "IMUDB-Rostov": "IMUDB Ростов"
      };
      const health = stats.sourceHealth.map(item =>
        (sourceNames[item.source] || item.source) + ": " +
        (item.refreshed ? "обновлён" : "ошибка/нет ответа")
      ).join("\n");
      return "📚 <b>Музыкальный каталог</b>\n" +
        "Исполнителей: <b>" + stats.artistCount + "</b>\n" +
        "Российских: <b>" + stats.russianArtistCount + "</b>\n" +
        "Ростов-на-Дону: <b>" + stats.rostovArtistCount + "</b>\n" +
        "Жанров в дереве Altwall: <b>" + stats.genreCount + "</b>\n" +
        "Исполнителей с жанровыми метками: <b>" + stats.attributedArtistCount + "</b>\n\n" +
        "<b>Частые жанры в базе</b>\n" + (topGenres || "Пока нет жанровых меток.") +
        "\n\n<b>Источники в накопленной базе</b>\n" +
        stats.sourceCounts.map(item => "• " + item.source + " — " + item.count).join("\n") +
        "\n\n<b>Последний опрос источников</b>\n" + (health || "Нет данных") +
        "\nОбновление: " + refreshedAt;
    }

    if (/^(?:мой музыкальный профиль|мой музыкальный вкус|музыкальный профиль|анализ музыки|spotify профиль)$/i.test(value) || value.toLowerCase() === "/music_profile") {
      const accessToken = await getAccessToken(env).catch(() => null);
      const [liveProfile, cachedProfile, yandexProfile] = await Promise.all([
        accessToken ? getMusicProfile(accessToken, env).catch(error => {
          console.warn("Spotify profile display refresh failed:", error?.name || "Error");
          return null;
        }) : Promise.resolve(null),
        getJson(env.DB, "music-profile/chat-" + String(chatId) + ".json", null).catch(() => null),
        maybeSyncYandexMusicProfile(env, undefined, options.executionCtx)
      ]);
      if (spotifyRateLimitedUntil > Date.now()) {
        await putJson(env.DB, SPOTIFY_RATE_LIMIT_KEY, {
          until: spotifyRateLimitedUntil, updatedAt: new Date().toISOString()
        }).catch(() => {});
      }
      const spotifyProfile = mergeMusicProfiles(liveProfile || {}, cachedProfile || {}) || {};
      return renderMusicProfile({
        ...spotifyProfile,
        yandexMusic: yandexProfile,
        spotifyConnected: Boolean(accessToken),
        spotifyLiveAvailable: hasUsableMusicProfile(liveProfile || {}),
        spotifyDataAvailable: hasUsableMusicProfile(liveProfile || {}) || hasUsableMusicProfile(cachedProfile || {})
      });
    }

    const accessToken = await getAccessToken(env);
    if (/^(?:персональные рекомендации|подбери мне музыку|посоветуй музыку|моя музыка|что мне послушать)$/i.test(value) || value.toLowerCase() === "/music_recommend") {
      return await personalizedMusic(accessToken, chatId, env.DB, env, "new", options);
    }
    if (/^(?:расширь поиск|расширь жанры|смежные жанры|\/expand)$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId, env.DB, env, "adjacent", options);
    }
    if (/^(?:знакомые исполнители|включи знакомых исполнителей|новые треки знакомых|\/familiar)$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId, env.DB, env, "familiar", options);
    }
    if (/^(?:русская музыка|российская музыка|русский рок|русский металл|русская подборка|\/music_ru)$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId, env.DB, env, "russian", options);
    }
    if (/^(?:зарубежная музыка|иностранная музыка|зарубежный рок|зарубежный металл|зарубежная подборка|\/music_foreign)$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId, env.DB, env, "foreign", options);
    }
    if (/^(?:ещ[её]|ещ[её] рекомендаци(?:и|й)|ещ[её] музыку|другие варианты|следующ(?:ие|ую) подборк(?:у|и))$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId, env.DB, env);
    }
    const lowerValue = value.toLocaleLowerCase("ru");
    const moodMatch = value.match(/^(?:музыка|подборка|подбери(?: мне)? музыку)\s+(?:для|на)\s+(?!настроения\b)(.+)$/iu);
    if (moodMatch) {
      const mood = moodMatch[1].trim().toLocaleLowerCase("ru");
      const moodQueries = [
        [/трениров|спорт|бег|зал/u, "metal workout"],
        [/работ|концентрац|уч[её]б/u, "instrumental progressive metal"],
        [/дорог|поездк|машин|ночн/u, "progressive metal"],
        [/мрач|т[её]мн|атмосфер/u, "dark progressive metal"],
        [/спокой|расслаб|отдых/u, "post-metal instrumental"],
        [/энерг|бодр/u, "groove metal"]
      ];
      const mapped = moodQueries.find(([pattern]) => pattern.test(mood))?.[1] || moodMatch[1].trim();
      return await genreMusic(accessToken, mapped, chatId, env.DB, env);
    }
    if (/^\/similar$/i.test(value)) return "Укажи исполнителя или трек. Например: /similar Gojira";
    if (/^\/genre$/i.test(value)) return "Укажи жанр. Например: /genre progressive metal";

    const similarMatch = value.match(/(?:похож(?:ее|ую|ие|ая) на|похоже на|в стиле)\\s+(.+)$/iu)?.[1]?.trim() ||
      (lowerValue.startsWith("/similar ") ? value.slice(9).trim() : "");
    if (similarMatch) return await similarMusic(accessToken, similarMatch, chatId, env.DB, env);
    const moodOrGenreMatch = value.match(/^(?:музыка|подборка)\\s+в\\s+жанре\\s+(.+)$/iu)?.[1]?.trim();
    const genrePrefix = ["подборка по жанру", "музыка для настроения", "настроение", "жанр"]
      .find(prefix => lowerValue.startsWith(prefix));
    const genreMatch = moodOrGenreMatch || (genrePrefix ? value.slice(genrePrefix.length).trim() : "") ||
      (lowerValue.startsWith("/genre ") ? value.slice(7).trim() : "");
    if (genreMatch) return await genreMusic(accessToken, genreMatch, chatId, env.DB, env);

    if (/^что играет сейчас/i.test(value)) {
      const { response, data } = await spotifyRequest("/me/player/currently-playing", accessToken);
      const item = data?.item;
      if (!response.ok || !item) return "Сейчас Spotify ничего не воспроизводит.";
      return `Сейчас играет ${item.name} — ${(item.artists || []).map(a => a.name).join(", ")}.`;
    }

    if (/^(?:включи музыку|запусти музыку|проиграй музыку)$/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, false);
      if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере.";
      return await playLikedSongs(accessToken, device);
    }

    const volumeRequest = parseVolume(value);
    if (volumeRequest) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Не вижу активного устройства Spotify. Сначала запусти Spotify на телефоне или компьютере.";
      if (!device.supports_volume) {
        return "Это устройство не позволяет менять громкость через Spotify. Громкость самой колонки BORK меняй обычной командой Алисе: «громкость 30 процентов».";
      }
      const current = Number.isFinite(device.volume_percent) ? device.volume_percent : 50;
      const volume = volumeRequest.kind === "absolute"
        ? volumeRequest.value
        : Math.max(0, Math.min(100, current + volumeRequest.delta));
      const { response } = await spotifyRequest(`/me/player/volume?volume_percent=${volume}&device_id=${encodeURIComponent(device.id)}`, accessToken, { method: "PUT" });
      if (response.ok) return `Громкость Spotify на устройстве «${device.name}» — ${volume} процентов.`;
      if (response.status === 404) return "Активное устройство Spotify отключилось. Открой Spotify и повтори команду.";
      if (response.status === 403) return "Spotify не разрешает менять громкость на этом устройстве.";
      throw new Error("Не удалось изменить громкость Spotify.");
    }

    if (/^перемешай|^включи перемешивание/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Не вижу активного устройства Spotify. Сначала запусти Spotify.";
      const { response } = await spotifyRequest(`/me/player/shuffle?state=true&device_id=${encodeURIComponent(device.id)}`, accessToken, { method: "PUT" });
      if (response.ok) return "Перемешивание включено.";
      throw new Error("Не удалось включить перемешивание.");
    }

    if (/^(?:пауза|останови|поставь на паузу)/i.test(value)
      || /поставь на паузу/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Не вижу активного устройства Spotify. Открой Spotify и начни воспроизведение.";
      const { response } = await spotifyRequest(`/me/player/pause${deviceQuery(device)}`, accessToken, { method: "PUT" });
      if (response.ok) return "Пауза.";
      if (response.status === 404) return "Не вижу активного устройства Spotify.";
      throw new Error("Не удалось поставить воспроизведение на паузу.");
    }

    if (/^(?:продолжи|возобнови)/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Не вижу активного устройства Spotify. Открой Spotify и запусти любой трек.";
      const { response } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, { method: "PUT" });
      if (response.ok) return "Продолжаю воспроизведение.";
      if (response.status === 404) return "Открой Spotify на нужном устройстве и запусти любой трек.";
      throw new Error("Не удалось продолжить воспроизведение.");
    }

    if (/^(?:следующий трек|переключи трек)/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Нет активного устройства Spotify.";
      const { response } = await spotifyRequest(`/me/player/next${deviceQuery(device)}`, accessToken, { method: "POST" });
      if (response.ok) return "Следующий трек.";
      if (response.status === 404) return "Нет активного устройства Spotify.";
      throw new Error("Не удалось переключить трек.");
    }

    if (/^предыдущий трек/i.test(value)) {
      const device = await chooseSpotifyDevice(accessToken, true);
      if (!device) return "Нет активного устройства Spotify.";
      const { response } = await spotifyRequest(`/me/player/previous${deviceQuery(device)}`, accessToken, { method: "POST" });
      if (response.ok) return "Предыдущий трек.";
      if (response.status === 404) return "Нет активного устройства Spotify.";
      throw new Error("Не удалось включить предыдущий трек.");
    }

    let rawRequest = value.replace(/^(?:включи|запусти|поставь|проиграй|начни)\s*/i, "");
    const playlistSearch = rawRequest.match(/^(?:найди|поищи|подбери)\s+(?:мне\s+)?плейлист(?:\s+(.+))?$/iu);
    if (playlistSearch) {
      if (!playlistSearch[1]?.trim()) return "Скажи название плейлиста, который нужно найти.";
      rawRequest = "плейлист " + playlistSearch[1].trim();
    }
    if (/похож(?:ее|ую|ие|ая) на|в стиле/i.test(rawRequest)) {
      const similar = rawRequest.replace(/.*?(?:похожее на|в стиле)\s*/i, "").trim();
      const device = await chooseSpotifyDevice(accessToken, false);
      if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере, затем повтори команду.";
      return await playSearch(accessToken, similar, "artist", device);
    }

    if (/^(?:мои?\s+)?(?:любимые|понравившиеся|лайкнутые)\s+(?:песни|треки)|^(?:мои?\s+)?любимые$/iu.test(rawRequest)) {
      const device = await chooseSpotifyDevice(accessToken, false);
      if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере.";
      return await playLikedSongs(accessToken, device);
    }

    const requested = cleanQuery(rawRequest);
    if (/^(?:мой плейлист|мои плейлисты|плейлист)$/i.test(requested)) {
      const { response, data } = await spotifyRequest("/me/playlists?limit=20", accessToken);
      if (!response.ok) throw new Error("Не удалось получить твои плейлисты Spotify.");
      const playlist = data.items?.[0];
      if (!playlist) return "В твоём аккаунте пока не нашёл плейлистов.";
      const device = await chooseSpotifyDevice(accessToken, false);
      if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере.";
      const { response: playResponse } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ context_uri: playlist.uri })
      });
      if (!playResponse.ok) throw new Error("Spotify не смог запустить плейлист на выбранном устройстве.");
      return `Включаю твой плейлист «${playlist.name}».`;
    }

    if (/^(?:мой плейлист|плейлист)\s+/i.test(rawRequest)) {
      const playlistName = rawRequest.replace(/^(?:мой плейлист|плейлист)\s+/i, "").trim();
      let playlist = await findMyPlaylist(accessToken, playlistName);
      if (!playlist) {
        const params = new URLSearchParams({ q: playlistName, type: "playlist", limit: "5" });
        const { response, data } = await spotifyRequest(`/search?${params}`, accessToken);
        if (!response.ok) throw new Error("Не удалось выполнить поиск плейлистов Spotify.");
        playlist = data.playlists?.items?.find(item => item?.uri) || null;
      }
      if (!playlist) return `В Spotify не нашёл плейлист «${playlistName}» ни в твоей библиотеке, ни в общем поиске.`;
      const device = await chooseSpotifyDevice(accessToken, false);
      if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере.";
      const { response } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ context_uri: playlist.uri })
      });
      if (!response.ok) throw new Error("Spotify нашёл плейлист, но не смог запустить его на выбранном устройстве.");
      return `Включаю плейлист «${playlist.name}».`;
    }

    const kind = /плейлист/i.test(value) ? "playlist" : /(?:песню|песня|трек|композицию)\s+/iu.test(value) ? "track" : "artist";
    const query = requested.replace(/^(?:плейлист)\s+/i, "").trim();
    if (!query) return "Скажи, какого исполнителя или плейлист включить.";
    const device = await chooseSpotifyDevice(accessToken, false);
    if (!device) return "Не вижу доступного устройства Spotify. Открой Spotify на телефоне или компьютере, затем повтори команду.";
    if (kind === "playlist") {
      const personal = await findMyPlaylist(accessToken, query);
      if (personal) {
        const { response } = await spotifyRequest(`/me/player/play${deviceQuery(device)}`, accessToken, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ context_uri: personal.uri })
        });
        if (!response.ok) throw new Error("Spotify нашёл плейлист, но не смог запустить его.");
        return `Включаю твой плейлист «${personal.name}».`;
      }
    }
    return await playSearch(accessToken, query, kind, device);
  } catch (error) {
    console.error("Spotify command failed", error?.name || "Error", error?.message || "unknown");
    if (error?.name === "AbortError") return "Spotify не успел ответить. Повтори команду через несколько секунд.";
    return error.message || "Не удалось выполнить команду Spotify.";
  }
}

export async function diagnoseSpotifyCatalog(env = {}) {
  const accessToken = await getAccessToken(env);
  const params = new URLSearchParams({ q: "metalcore", type: "track", limit: "1" });
  const { response, data } = await spotifyRequest("/search?" + params, accessToken);
  return {
    status: response.status,
    ok: response.ok,
    error: response.ok ? null : {
      status: data?.error?.status || null,
      message: String(data?.error?.message || data?.error || "unknown").slice(0, 240)
    },
    returnedTracks: Array.isArray(data?.tracks?.items) ? data.tracks.items.length : 0
  };
}
