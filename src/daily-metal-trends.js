import { getJson, putJson } from "./d1-store.js";
import { resolveTelegramChatId } from "./telegram-destination.js";
import { fetchDigestCategory } from "../api/_rss.js";

const TIME_ZONE = "Europe/Moscow";
const TELEGRAM_TIMEOUT_MS = 8000;
const MAX_TRACKS = 8;
const YANDEX_DEVICE = "os=unknown; os_version=unknown; manufacturer=unknown; model=unknown; clid=; device_id=unknown; uuid=unknown";
const METAL_GENRE = /metal|metalcore|deathcore|death metal|black metal|groove metal|progressive metal|nu metal|industrial metal|djent|post.?hardcore|hardcore|thrash|sludge|mathcore|alternative metal/i;
const KNOWN_METAL_ARTISTS = new Set([
  "gojira","meshuggah","lamb of god","jinjer","slipknot","korn","deftones","tool","opeth","mastodon",
  "sleep token","bad omens","spiritbox","currents","polaris","northlane","erra","architects","trivium",
  "killswitch engage","while she sleeps","bring me the horizon","parkway drive","motionless in white",
  "ice nine kills","falling in reverse","i prevail","dayseeker","the plot in you","carnifex","whitechapel",
  "lorna shore","fit for an autopsy","shadow of intent","amon amarth","behemoth","rammstein","system of a down",
  "sepultura","machine head","sylosis","fear factory","static-x","disturbed","linkin park","avenged sevenfold",
  "bullet for my valentine","asking alexandria","bad wolves","thousand below","invent animate","silent planet",
  "northlane","after the burial","periphery","animals as leaders","between the buried and me","dream theater",
  "porcupine tree","rivers of nihilism","gojira","ghost","avatar","electric callboy","сlouds","stigmata",
  "tracktor bowling","amatory","слот","нуки","louna","психея"
]);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  })[char]);
}
function moscowDateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return fields.year + "-" + fields.month + "-" + fields.day;
}
function previousMoscowDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  return new Date(Date.UTC(fields.year, fields.month - 1, fields.day) - 86400000).toISOString().slice(0, 10);
}
function dateLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric"
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}
function normalize(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/\.(mp3|m4a|aac|ogg|flac|wav)$/i, "").replace(/ё/g,"е")
    .replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
async function fetchJson(url, options = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      headers: { "User-Agent": "PersonalMusicTrendRadar/1.0", ...(options.headers || {}) },
      signal: controller.signal
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}
function findTrackEntries(root) {
  const seen = new Set();
  const arrays = [];
  function walk(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      const score = value.filter(item => item && typeof item === "object" &&
        (item.track || (item.id && (item.artists || item.title)))).length;
      if (score >= 3) arrays.push({ value, score });
      for (const item of value.slice(0, 120)) walk(item, depth + 1);
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (["tracks","chart","playlist","result","items","data"].includes(key)) walk(child, depth + 1);
        else if (depth < 5 && child && typeof child === "object") walk(child, depth + 1);
      }
    }
  }
  walk(root);
  arrays.sort((a,b) => b.score - a.score);
  return arrays[0]?.value || [];
}
async function getYandexArtistGenres(artistId) {
  try {
    const data = await fetchJson("https://api.music.yandex.net/artists/" + encodeURIComponent(artistId) + "/brief-info", {
      headers: { "X-Yandex-Music-Device": YANDEX_DEVICE, "x-yandex-music-without-invocation-info": "1" }
    }, 2500);
    const artist = data?.result?.artist || data?.artist || data?.result || {};
    return Array.isArray(artist.genres) ? artist.genres : [];
  } catch { return []; }
}
export async function fetchYandexChart(region) {
  const urls = [
    "https://api.music.yandex.net/landing3/chart/" + region,
    "https://api.music.yandex.net/landing3/chart"
  ];
  let data = null;
  for (const url of urls) {
    try {
      data = await fetchJson(url, {
        headers: {
          "X-Yandex-Music-Device": YANDEX_DEVICE,
          "x-yandex-music-without-invocation-info": "1",
          "Accept": "application/json"
        }
      }, 4500);
      if (data) break;
    } catch (error) {
      console.warn("Yandex chart source unavailable:", region, error?.message || "Error");
    }
  }
  if (!data) return [];
  let entries = findTrackEntries(data);
  let tracks = entries.map((entry, index) => {
    const track = entry?.track || entry;
    const artists = Array.isArray(track?.artists) ? track.artists : [];
    return {
      id: String(track?.id || entry?.id || ""),
      title: String(track?.title || track?.name || ""),
      artists: artists.map(artist => ({ id: String(artist.id || ""), name: String(artist.name || "") })).filter(a => a.name),
      position: Number(entry?.chart?.position || entry?.chart?.positionInChart || entry?.originalIndex + 1 || index + 1),
      url: "https://music.yandex.ru/track/" + encodeURIComponent(String(track?.id || entry?.id || ""))
    };
  }).filter(track => track.id && track.title && track.artists.length);
  if (!tracks.length) return [];
  const genreCache = new Map();
  const artistIds = [...new Set(tracks.flatMap(track => track.artists.map(a => a.id)).filter(Boolean))].slice(0, 30);
  await Promise.all(artistIds.map(async id => genreCache.set(id, await getYandexArtistGenres(id))));
  return tracks.filter(track => track.artists.some(artist => {
    const known = KNOWN_METAL_ARTISTS.has(normalize(artist.name));
    const genres = genreCache.get(artist.id) || [];
    return known || genres.some(genre => METAL_GENRE.test(String(genre)));
  })).map(track => ({
    ...track,
    source: region === "world" ? "Яндекс Музыка · мировой чарт" : "Яндекс Музыка · чарт России",
    chartRegion: region
  }));
}
export async function fetchYouTubeChart(country = "", extraArtists = []) {
  const pageCountry = country ? "/" + country.toLowerCase() : "/global";
  const pageUrl = "https://charts.youtube.com/charts/TopSongs" + pageCountry + "/weekly";
  const chartId = "weekly:0:0" + (country ? ":" + country.toUpperCase() : "");
  const url = "https://charts.youtube.com/youtubei/v1/browse?alt=json&key=AIzaSyCzEW7JUJdSql0-2V4tHUb6laYm4iAE_dM";
  try {
    const data = await fetchJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Referer": pageUrl, "Origin": "https://charts.youtube.com" },
      body: JSON.stringify({
        browseId: "FEmusic_analytics_charts_home",
        context: {
          capabilities: {},
          client: {
            clientName: "WEB_MUSIC_ANALYTICS", clientVersion: "0.2",
            experimentIds: [], experimentsToken: "", gl: country.toUpperCase() || "US",
            hl: "en", theme: "MUSIC"
          },
          request: { internalExperimentFlags: [] }
        },
        query: "chart_params_type=WEEK&perspective=CHART&flags=viral_video_chart&selected_chart=TRACKS&chart_params_id=" + chartId
      })
    }, 5000);
    const section = data?.contents?.sectionListRenderer?.contents?.[0]?.musicAnalyticsSectionRenderer;
    const content = section?.content || {};
    const output = [];
    const artistAllowlist = new Set([...KNOWN_METAL_ARTISTS, ...extraArtists.map(normalize)]);
    const topSongs = content.trackTypes?.[0]?.trackViews || [];
    for (const [index, item] of topSongs.entries()) {
      const artists = (item.artists || []).filter(a => a?.name).map(a => ({ name: String(a.name) }));
      if (!artists.length || !artists.some(a => artistAllowlist.has(normalize(a.name)))) continue;
      const videoId = String(item.encryptedVideoId || item.id || "");
      output.push({
        kind: "track", title: String(item.title || item.name || ""),
        artists, position: index + 1,
        source: "YouTube Music · недельный топ песен" + (country ? " (" + country.toUpperCase() + ")" : " (мир)"),
        url: videoId ? "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId) : pageUrl,
        chartType: "youtube-weekly"
      });
    }
    const trending = content.videos?.[1]?.videoViews || [];
    for (const [index, item] of trending.entries()) {
      const artists = (item.artists || []).filter(a => a?.name).map(a => ({ name: String(a.name) }));
      if (!artists.length || !artists.some(a => KNOWN_METAL_ARTISTS.has(normalize(a.name)))) continue;
      const videoId = String(item.id || "");
      output.push({
        kind: "track", title: String(item.title || item.name || ""),
        artists, position: index + 1,
        source: "YouTube Music · трендовые клипы" + (country ? " (" + country.toUpperCase() + ")" : " (мир)"),
        url: videoId ? "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId) : pageUrl,
        chartType: "youtube-trending"
      });
    }
    return output.filter(item => item.title);
  } catch (error) {
    console.warn("YouTube Music Charts unavailable:", country || "global", error?.message || "Error");
    return [];
  }
}


const FALLBACK_METAL_ARTISTS = [
  "Gojira", "Meshuggah", "Lamb of God", "Jinjer",
  "AMATORY", "Architects", "Trivium", "Spiritbox"
];

export function scoreDeezerFallbackTrack(track, extraArtists = [], artistIndex = 0, trackIndex = 0, now = Date.now()) {
  const artist = normalize(track?.artist?.name || track?.artists?.[0]?.name || "");
  const extra = extraArtists.map(normalize);
  const extraIndex = extra.indexOf(artist);
  const fallbackIndex = FALLBACK_METAL_ARTISTS.map(normalize).indexOf(artist);
  const artistFit = extraIndex >= 0
    ? Math.max(16, 28 - extraIndex * 0.25)
    : fallbackIndex >= 0
      ? Math.max(4, 22 - fallbackIndex * 2.5)
      : 3;
  const rank = Math.max(0, Number(track?.rank) || 0);
  const popularityFit = Math.min(12, Math.log10(rank + 1) * 1.8);
  const releaseDate = String(track?.album?.release_date || track?.release_date || "");
  const releaseYear = Number(releaseDate.slice(0, 4));
  const currentYear = new Date(now).getUTCFullYear();
  const age = Number.isFinite(releaseYear) && releaseYear >= 1900
    ? Math.max(0, currentYear - releaseYear)
    : 12;
  const freshness = Math.max(0, 12 - age * 1.5);
  const catalogOrderFit = Math.max(0, 7 - Math.max(0, Number(trackIndex) || 0));
  return Math.round((artistFit + popularityFit + freshness + catalogOrderFit) * 100) / 100;
}

async function fetchDeezerArtistTracks(extraArtists = []) {
  const artists = [...new Set([...extraArtists, ...FALLBACK_METAL_ARTISTS]
    .map(name => String(name || "").trim()).filter(Boolean))].slice(0, 8);
  const results = await Promise.allSettled(artists.map(async (artist, artistIndex) => {
    const query = 'artist:"' + artist.replace(/["\\]/g, "") + '"';
    const data = await fetchJson(
      "https://api.deezer.com/search/track?q=" + encodeURIComponent(query) + "&limit=8",
      {},
      3500
    );
    return (data?.data || []).map((track, index) => {
      const artistName = String(track?.artist?.name || artist);
      const title = String(track?.title || "");
      const search = [artistName, title].filter(Boolean).join(" ");
      return {
        kind: "track",
        title,
        artists: [{ name: artistName }],
        position: index + 1,
        source: "Deezer · поиск по тяжёлой сцене",
        chartType: "deezer-artist-search",
        chartSourceUrl: String(track?.link || ""),
        url: "https://www.youtube.com/results?search_query=" + encodeURIComponent(search),
        relevanceScore: scoreDeezerFallbackTrack({ ...track, artist: { name: artistName } }, extraArtists, artistIndex, index)
      };
    }).filter(track => track.title);
  }));
  const unique = new Map();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const track of result.value) {
      const key = trackKey(track);
      const previous = unique.get(key);
      if (key !== "|" && (!previous || Number(track.relevanceScore || 0) > Number(previous.relevanceScore || 0))) unique.set(key, track);
    }
  }
  return [...unique.values()];
}

async function fetchDeezerMetalChart() {
  try {
    const data = await fetchJson("https://api.deezer.com/chart/0/tracks?limit=100", {}, 3500);
    return (data?.data || []).map((track, index) => {
      const artist = track.artist || {};
      return {
        title: String(track.title || ""),
        artists: [{ name: String(artist.name || "") }],
        position: index + 1,
        url: String(track.link || ""),
        source: "Deezer · мировой чарт"
      };
    }).filter(track => track.title && KNOWN_METAL_ARTISTS.has(normalize(track.artists[0]?.name)));
  } catch (error) {
    console.warn("Deezer chart source unavailable:", error?.message || "Error");
    return [];
  }
}
async function loadPreviousSnapshot(dateKey, db) {
  // The previous run stores its snapshot under the current Moscow date.
  // At 07:00 the following day, that key is yesterday's report date.
  try {
    return await getJson(db, "music-trends/snapshots/" + dateKey + ".json", {});
  } catch { return {}; }
}
async function saveSnapshot(dateKey, tracks, db) {
  try {
    await putJson(db, "music-trends/snapshots/" + dateKey + ".json", {
      capturedAt: new Date().toISOString(),
      tracks: tracks.map(track => ({
        key: normalize(track.title) + "|" + normalize(track.artists.map(a => a.name).join(" ")),
        title: track.title, artist: track.artists.map(a => a.name).join(", "),
        source: track.source, position: track.position
      }))
    });
  } catch (error) { console.warn("Trend snapshot could not be saved:", error?.name || "Error"); }
}

function trackKey(track) {
  const title = track?.title || track?.name || "";
  const artists = Array.isArray(track?.artists) ? track.artists.map(a => typeof a === "string" ? a : a?.name || "").filter(Boolean) : [];
  return normalize(title) + "|" + normalize(artists.join(" "));
}

function youtubeVideoUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)youtube\.com$/i.test(url.hostname) && !/(^|\.)youtu\.be$/i.test(url.hostname)) return "";
    const id = url.hostname.endsWith("youtu.be") ? url.pathname.split("/").filter(Boolean)[0] : url.searchParams.get("v");
    return id ? "https://www.youtube.com/watch?v=" + encodeURIComponent(id) : "";
  } catch { return ""; }
}

export function parseYouTubeSongResults(organic = []) {
  const excluded = /reaction|review|обзор|реакци|interview|интервью|live session|live performance|concert|концерт|cover|кавер|full album|полный альбом|playlist|плейлист|tutorial|разбор|shorts|parody|пароди|comedy|комеди|funny|юмор|satire|сатир|joke|шутк|meme|мем/i;
  const output = [];
  for (const [index, item] of (Array.isArray(organic) ? organic : []).entries()) {
    const url = youtubeVideoUrl(item?.link);
    const rawTitle = String(item?.title || "").trim();
    if (!url || !rawTitle || excluded.test(rawTitle)) continue;
    const officialMatch = rawTitle.match(/official music video|official video|official audio|lyric video|official lyric video|visualizer|official visualizer/i);
    if (!officialMatch) continue;
    let clean = rawTitle
      .replace(/\s*[|｜]\s*YouTube\s*$/i, "")
      .replace(/\s*[|｜]\s*(?:official music video|official video|official audio|lyric video|visualizer)\s*$/i, "")
      .replace(/\s*[\[(]\s*(?:official|lyric|visualizer)[^\])]*[\])]/ig, "")
      .replace(/\s+(?:official music video|official video|official audio|official lyric video|lyric video|official visualizer|visualizer)\s*$/i, "")
      .replace(/\s*[-–—|:]\s*$/, "").trim();
    const parts = clean.split(/\s+[—–-]\s+|:\s+/);
    if (parts.length < 2) continue;
    const artist = parts.shift().trim().replace(/^\d+\.\s*/, "");
    const title = parts.join(" — ").trim();
    if (artist.length < 2 || artist.length > 90 || title.length < 2 || title.length > 140) continue;
    if (/^(official|music|lyrics|topic|various artists)$/i.test(artist)) continue;
    if (/^(?:new )?(?:metalcore|deathcore|metal|progressive metal)(?: song)?$/i.test(title)) continue;
    const snippet = String(item?.snippet || "").slice(0, 500);
    const officialLabel = officialMatch[0];
    const seedArtist = /^(?:gojira|meshuggah|lamb of god|jinjer|amatory|black veil brides|bring me the horizon|the plot in you|trivium|carnifex|architects|asking alexandria|spiritbox|northlane|parkway drive|behemoth|rammstein)$/i.test(artist);
    const publishedDate = String(item?.date || item?.datePublished || "");
    const relevanceScore = (/official music video|official video/i.test(officialLabel) ? 4 : 3) +
      // A year or "new single" in a generic search snippet may describe a different track.
      // Only the matched video title or its own publication date can increase the freshness score.
      (/2026|new single|new song|нов(?:ый|ая|ое) сингл|нов(?:ая|ый) песня/i.test(rawTitle + " " + publishedDate) ? 2 : 0) +
      (/metalcore|deathcore|progressive metal|djent|alternative metal|post.?hardcore/i.test(rawTitle + " " + snippet) ? 1 : 0) +
      (seedArtist ? 1.5 : 0) - index * 0.01;
    output.push({
      kind: "track", title, artists: [{ name: artist }], url,
      source: "YouTube · официальные музыкальные видео",
      youtubeTitle: rawTitle, youtubeSnippet: snippet, officialLabel,
      publishedDate, relevanceScore
    });
  }
  const unique = new Map();
  for (const item of output) {
    const key = trackKey(item);
    const previous = unique.get(key);
    if (!previous || item.relevanceScore > previous.relevanceScore) unique.set(key, item);
  }
  return [...unique.values()];
}

export async function searchYouTubeSongCandidates(apiKey) {
  if (!apiKey) return [];
  const searches = [
    { q: 'site:youtube.com/watch (Architects OR Bring Me The Horizon OR Spiritbox OR Jinjer OR AMATORY) new single official music video 2026', gl: "us", hl: "en" },
    { q: 'site:youtube.com/watch progressive metal deathcore official audio new single 2026', gl: "us", hl: "en" },
    { q: 'site:youtube.com/watch российский металкор официальный клип новая песня 2026', gl: "ru", hl: "ru" }
  ];
  const results = await Promise.allSettled(searches.map(async search => {
    const data = await fetchJson("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ ...search, num: 8 })
    }, 6500);
    return parseYouTubeSongResults(data?.organic).map(item => ({
      ...item, searchQuery: search.q,
      relevanceScore: item.relevanceScore + (search.gl === "ru" ? 0.1 : 0)
    }));
  }));
  const unique = new Map();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      const key = trackKey(item);
      const previous = unique.get(key);
      if (!previous || item.relevanceScore > previous.relevanceScore) unique.set(key, item);
    }
  }
  return [...unique.values()].sort((a, b) => b.relevanceScore - a.relevanceScore);
}

function withYoutubeSearchFallback(track) {
  const url = String(track?.url || "");
  if (/youtube\.com|youtu\.be/i.test(url)) return track;
  const query = [Array.isArray(track?.artists) ? track.artists.map(artist => artist.name).join(" ") : "", track?.title || ""]
    .filter(Boolean).join(" ").trim();
  return query ? { ...track, chartSourceUrl: url, url: "https://www.youtube.com/results?search_query=" + encodeURIComponent(query) } : track;
}

export async function getSongOfDayCandidates(apiKey) {
  const serperCandidates = await searchYouTubeSongCandidates(apiKey).catch(() => []);
  if (serperCandidates.length) {
    return {
      candidates: serperCandidates,
      serperCandidateCount: serperCandidates.length,
      fallbackUsed: false,
      fallbackSource: "Serper · YouTube official videos"
    };
  }

  const [yandexRussia, yandexWorld] = await Promise.all([
    fetchYandexChart("russia"),
    fetchYandexChart("world")
  ]);
  const extraArtists = [...new Set([...yandexRussia, ...yandexWorld]
    .flatMap(track => (track.artists || []).map(artist => artist.name))
    .filter(Boolean))].slice(0, 60);
  const [youtubeRussia, youtubeGlobal, deezer] = await Promise.all([
    fetchYouTubeChart("RU", extraArtists),
    fetchYouTubeChart("", extraArtists),
    fetchDeezerMetalChart()
  ]);
  let candidates = [...youtubeRussia, ...youtubeGlobal, ...yandexRussia, ...yandexWorld, ...deezer]
    .map(withYoutubeSearchFallback)
    .filter(track => track?.title && track?.artists?.length);
  if (!candidates.length) candidates = await fetchDeezerArtistTracks(extraArtists);
  return {
    candidates,
    serperCandidateCount: 0,
    fallbackUsed: true,
    fallbackSource: candidates.some(track => track.chartType === "deezer-artist-search")
      ? "Deezer artist search → YouTube"
      : "YouTube Music, Яндекс Музыка и Deezer charts"
  };
}


export async function loadPersonalMusicExclusions(chatId, db) {
  if (!db) return new Set();
  const [yandex, spotify] = await Promise.all([
    getJson(db, "yandex-music/profile.json", null).catch(() => null),
    getJson(db, "music-profile/chat-" + String(chatId || "default") + ".json", null).catch(() => null)
  ]);
  const tracks = [
    ...(yandex?.recent || []), ...(yandex?.saved || []),
    ...(spotify?.recent || []), ...(spotify?.saved || []), ...(spotify?.tracks || []),
    ...(spotify?.yandexMusic?.recent || []), ...(spotify?.yandexMusic?.saved || [])
  ];
  return new Set(tracks.map(trackKey).filter(key => key && key !== "|"));
}

export function chooseSongOfDay(candidates, excludedKeys = new Set(), offered = [], alreadyInDigest = [], now = Date.now()) {
  const excluded = excludedKeys instanceof Set ? excludedKeys : new Set();
  const recentOffered = new Set((Array.isArray(offered) ? offered : []).filter(entry => {
    const offeredAt = Date.parse(entry?.offeredAt);
    const age = now - offeredAt;
    return entry?.key && Number.isFinite(offeredAt) && age >= 0 && age < 30 * 86400000;
  }).map(entry => entry.key));
  const inDigest = new Set((Array.isArray(alreadyInDigest) ? alreadyInDigest : []).map(trackKey));
  return (Array.isArray(candidates) ? candidates : [])
    .filter(track => {
      const key = trackKey(track);
      return key !== "|" && !excluded.has(key) && !recentOffered.has(key) && !inDigest.has(key);
    })
    .sort((a, b) => (Number(b.relevanceScore) || 0) - (Number(a.relevanceScore) || 0) ||
      Date.parse(b.publishedDate || "") - Date.parse(a.publishedDate || ""))[0] || null;
}

export function buildSongOfDayReason(track) {
  if (String(track?.source || "").startsWith("YouTube")) {
    return "Выбрал официальное музыкальное видео или аудио из подходящих тяжёлых направлений. Учитывал соответствие музыкальному профилю и проверил, чтобы композиция не совпадала с доступной историей Яндекс Музыки и Spotify и недавними рекомендациями.";
  }
  if (String(track?.source || "").startsWith("Deezer")) {
    return "Запасной выбор из каталога Deezer по тяжёлой сцене. Ссылка открывает поиск этой композиции на YouTube; подборка учитывает доступную историю и недавние рекомендации.";
  }
  return "Запасной выбор из музыкальных чартов Яндекс Музыки и YouTube: композиция подходит к тяжёлому музыкальному направлению дайджеста и не найдена в доступной истории прослушивания или недавних рекомендациях.";
}


export function filterPreviouslyOfferedTracks(items, offered = [], now = Date.now(), cooldownDays = 30) {
  const cooldownMs = Math.max(0, Number(cooldownDays) || 0) * 86400000;
  const seen = new Set((Array.isArray(offered) ? offered : [])
    .filter(entry => {
      if (!entry?.key) return false;
      const offeredAt = Date.parse(entry.offeredAt);
      const age = now - offeredAt;
      return Number.isFinite(offeredAt) && age >= 0 && age < cooldownMs;
    })
    .map(entry => entry.key));
  return items.filter(track => !seen.has(trackKey(track)));
}

export function selectDailyTrendTracks(sourceGroups, limit = MAX_TRACKS) {
  const groups = (Array.isArray(sourceGroups) ? sourceGroups : [])
    .map(group => Array.isArray(group) ? group : []);
  const maxDepth = Math.max(0, ...groups.map(group => group.length));
  const selected = [];
  const selectedKeys = new Set();
  for (let round = 0; round < maxDepth && selected.length < limit; round += 1) {
    for (const group of groups) {
      const candidate = group[round];
      if (!candidate) continue;
      const key = trackKey(candidate);
      if (!selectedKeys.has(key)) {
        selectedKeys.add(key);
        selected.push(candidate);
      }
      if (selected.length >= limit) break;
    }
  }
  return selected;
}

async function loadOfferedTracks(db) {
  try {
    const value = await getJson(db, "music-trends/offered.json", { items: [] });
    return Array.isArray(value?.items) ? value.items : [];
  } catch (error) {
    console.warn("Previously offered track history unavailable:", error?.name || "Error");
    return [];
  }
}

async function saveOfferedTracks(db, existing, tracks) {
  const now = new Date();
  const retentionMs = 90 * 86400000;
  const next = new Map((Array.isArray(existing) ? existing : [])
    .filter(entry => {
      const offeredAt = Date.parse(entry?.offeredAt);
      return entry?.key && Number.isFinite(offeredAt) && now.getTime() - offeredAt >= 0 &&
        now.getTime() - offeredAt < retentionMs;
    })
    .map(entry => [entry.key, entry]));
  for (const track of tracks) next.set(trackKey(track), { key: trackKey(track), offeredAt: now.toISOString() });
  try {
    await putJson(db, "music-trends/offered.json", { items: [...next.values()] });
  } catch (error) {
    console.warn("Offered track history could not be saved:", error?.name || "Error");
  }
}

function movementLabel(track, previous) {
  const key = normalize(track.title) + "|" + normalize(track.artists.map(a => a.name).join(" "));
  const old = (previous?.tracks || []).find(item => item.key === key && item.source === track.source);
  if (!old) return "новинка в доступном срезе";
  const delta = Number(old.position) - Number(track.position);
  if (delta > 0) return "↑ +" + delta + " поз.";
  if (delta < 0) return "↓ " + Math.abs(delta) + " поз.";
  return "без изменения";
}
export function buildDailyTrendDigest(items, dateKey = previousMoscowDateKey(), note = "", songOfDay = null) {
  const heading = "<b>МУЗЫКАЛЬНЫЙ РАДАР · " + escapeHtml(dateLabel(dateKey)) + "</b>\n" +
    "Треки из тяжёлых жанров по чартам Яндекс Музыки и YouTube, плюс публикации о трендах.";
  const tracks = items.filter(item => item.kind === "track").slice(0, MAX_TRACKS);
  const articles = items.filter(item => item.kind !== "track").slice(0, 3);
  const blocks = tracks.map((track, index) => {
    const artist = escapeHtml(track.artists.map(a => a.name).join(", "));
    const title = escapeHtml(track.title);
    const sources = escapeHtml(track.source || "Источник");
    const rank = track.position ? " · #" + track.position : "";
    const movement = track.movement ? " · " + escapeHtml(track.movement) : "";
    const links = [];
    if (track.url) links.push('<a href="' + escapeHtml(track.url) + '">Источник</a>');
    links.push('<a href="https://www.youtube.com/results?search_query=' + encodeURIComponent(track.artists.map(a=>a.name).join(" ") + " " + track.title) + '">YouTube</a>');
    links.push('<a href="https://open.spotify.com/search/' + encodeURIComponent(track.artists.map(a=>a.name).join(" ") + " " + track.title) + '">Spotify</a>');
    return (index + 1) + ". <b>" + artist + " — " + title + "</b>\n" + sources + rank + movement + "\n" + links.join(" · ");
  });
  const articleBlocks = articles.map((item,index) => {
    const link = /^https?:\/\//i.test(String(item.link || "")) ? item.link : "";
    return (tracks.length + index + 1) + ". <b>" + escapeHtml(item.title || "Публикация о тренде") + "</b>\n" +
      escapeHtml(item.source || "Источник") + (link ? '\n<a href="' + escapeHtml(link) + '">Открыть</a>' : "");
  });
  const intro = note ? "\n" + escapeHtml(note) : "";
  const songBlock = songOfDay
    ? "\n\n<b>🎧 ПЕСНЯ ДНЯ</b>\n<b>" + escapeHtml(songOfDay.artists.map(a => a.name).join(", ") + " — " + songOfDay.title) + "</b>\n" +
      escapeHtml(songOfDay.recommendationReason || buildSongOfDayReason(songOfDay)) +
      (songOfDay.url ? '\n<a href="' + escapeHtml(songOfDay.url) + '">' +
        (/youtube\.com\/results\?search_query=/i.test(String(songOfDay.url)) ? "Найти на YouTube" : "Открыть на YouTube") +
        '</a>' : "")
    : "\n\n<b>🎧 ПЕСНЯ ДНЯ</b>\nСегодня не удалось найти отдельный подходящий трек с подтверждённым музыкальным видео.";
  const body = [...blocks, ...articleBlocks].join("\n\n");
  return (heading + intro + songBlock + (body ? "\n\n" + body : "\n\nНовых треков без повторов и подтверждённых публикаций за отчётную дату не найдено." )).slice(0, 3900);
}

async function loadTelegramAudioMatches(chatId, tracks, db) {
  try {
    const parsed = await getJson(db, "music-trends/telegram-audio-chat-" + String(chatId) + ".json", null);
    if (!parsed) return [];
    const cached = Array.isArray(parsed.items) ? parsed.items : [];
    const matches = [];
    for (const track of tracks) {
      const title = normalize(track.title);
      const artist = normalize(track.artists.map(a => a.name).join(" "));
      const match = cached.find(item => {
        const cachedTitle = normalize(item.title || item.fileName);
        const cachedArtist = normalize(item.performer || "");
        const titleMatches = title && cachedTitle && (title === cachedTitle || title.includes(cachedTitle) || cachedTitle.includes(title));
        const artistMatches = !cachedArtist || !artist || artist.includes(cachedArtist) || cachedArtist.includes(artist);
        return titleMatches && artistMatches && item.fileId;
      });
      if (match) matches.push({ track, fileId: match.fileId });
      if (matches.length >= 3) break;
    }
    return matches;
  } catch (error) {
    console.warn("Telegram audio lookup failed:", error?.name || "Error");
    return [];
  }
}
async function sendTelegramAudio(botToken, chatId, audioMatch) {
  const caption = (audioMatch.track.artists.map(a => a.name).join(", ") + " — " + audioMatch.track.title).slice(0, 900);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendAudio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, audio: audioMatch.fileId, caption }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.warn("Telegram cached audio delivery failed:", data?.description || response.status);
      return false;
    }
    return true;
  } finally { clearTimeout(timer); }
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
    if (!response.ok || data?.ok !== true) {
      console.error("Daily trend Telegram delivery failed:", data?.description || response.status);
      return false;
    }
    return true;
  } finally { clearTimeout(timer); }
}
async function handler(req, res, env = {}) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const secret = env.CRON_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: "CRON_SECRET is not configured" });
  if ((req.headers?.authorization || "") !== "Bearer " + secret) return res.status(401).json({ ok: false, error: "Unauthorized" });
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = await resolveTelegramChatId(env);
  if (!botToken || !chatId) return res.status(503).json({ ok: false, error: "Telegram configuration is incomplete" });
  try {
    const dateKey = previousMoscowDateKey();
    const [yandexRussia, yandexWorld, deezer, articles] = await Promise.all([
      fetchYandexChart("russia"), fetchYandexChart("world"),
      fetchDeezerMetalChart(),
      fetchDigestCategory("music_trends", { timeoutMs: 2600, maxAgeHours: 48, maxFutureHours: 2, limit: 80 })
    ]);
    const yandexMetalArtists = [...yandexRussia, ...yandexWorld]
      .flatMap(track => track.artists.map(artist => artist.name));
    const [youtubeRussia, youtubeGlobal] = await Promise.all([
      fetchYouTubeChart("RU", yandexMetalArtists),
      fetchYouTubeChart("", yandexMetalArtists)
    ]);
    const previous = await loadPreviousSnapshot(dateKey, env.DB);
    const offeredHistory = await loadOfferedTracks(env.DB);
    const chartTracks = [...yandexRussia, ...yandexWorld, ...youtubeRussia, ...youtubeGlobal, ...deezer];
    const unique = new Map();
    for (const track of chartTracks) {
      const key = normalize(track.title) + "|" + normalize(track.artists.map(a=>a.name).join(" "));
      const current = unique.get(key);
      if (!current || (track.position || 999) < (current.position || 999)) unique.set(key, track);
    }
    const tracks = [...unique.values()].slice(0, 100).map(track => ({
      ...track, kind: "track", movement: movementLabel(track, previous)
    }));
    // Remove only recent repeats before ranking, so old offers do not occupy
    // the first slots and prevent fresh candidates deeper in the charts.
    const availableTracks = filterPreviouslyOfferedTracks(tracks, offeredHistory);
    const sourceGroups = [yandexRussia, youtubeRussia, yandexWorld, youtubeGlobal, deezer]
      .map(group => group.map(track => availableTracks.find(item =>
        normalize(item.title) === normalize(track.title) &&
        normalize(item.artists.map(a => a.name).join(" ")) === normalize(track.artists.map(a => a.name).join(" "))
      )).filter(Boolean));
    const selected = selectDailyTrendTracks(sourceGroups, MAX_TRACKS);
    const [youtubeSongCandidates, personalExclusions] = await Promise.all([
      searchYouTubeSongCandidates(env.SERPER_API_KEY).catch(error => {
        console.warn("YouTube song discovery unavailable:", error?.name || "Error");
        return [];
      }),
      loadPersonalMusicExclusions(chatId, env.DB)
    ]);
    let songOfDayCandidate = chooseSongOfDay(youtubeSongCandidates, personalExclusions, offeredHistory, selected) ||
      chooseSongOfDay(availableTracks, personalExclusions, offeredHistory, selected);
    if (!songOfDayCandidate) {
      const deezerFallback = await fetchDeezerArtistTracks(yandexMetalArtists);
      songOfDayCandidate = chooseSongOfDay(deezerFallback, personalExclusions, offeredHistory, selected);
    }
    const songOfDay = songOfDayCandidate ? {
      ...songOfDayCandidate,
      recommendationReason: buildSongOfDayReason(songOfDayCandidate)
    } : null;
    const yesterdayArticles = articles.filter(item => item.date && moscowDateKey(new Date(item.date)) === dateKey)
      .sort((a,b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, 3).map(item => ({ ...item, kind: "article" }));
    const note = "Срез чартов Яндекс Музыки и YouTube при утренней проверке; стрелка показывает изменение относительно прошлого запуска. Публикации — только за " + dateLabel(dateKey) + ".";
    const freshTracks = selected;
    const noRepeatNote = note + " Ранее предложенные треки исключены из всех следующих выпусков.";
    const message = buildDailyTrendDigest([...freshTracks, ...yesterdayArticles], dateKey, noRepeatNote, songOfDay);
    const sent = await sendTelegram(botToken, chatId, message);
    if (!sent) return res.status(502).json({ ok: false, error: "Telegram delivery failed" });
    // Commit the comparison snapshot only after Telegram confirms delivery.
    await saveSnapshot(moscowDateKey(new Date()), chartTracks, env.DB);
    await saveOfferedTracks(env.DB, offeredHistory, songOfDay ? [...freshTracks, songOfDay] : freshTracks);
    if (songOfDay && env.DB) {
      await putJson(env.DB, "music-trends/song-of-day/latest.json", {
        dateKey,
        title: songOfDay.title,
        artists: (songOfDay.artists || []).map(artist => ({ name: artist.name })),
        url: songOfDay.url || "",
        source: songOfDay.source || "",
        recommendationReason: songOfDay.recommendationReason || buildSongOfDayReason(songOfDay),
        updatedAt: new Date().toISOString()
      });
    }
    const audioMatches = await loadTelegramAudioMatches(chatId, freshTracks, env.DB);
    let audioSent = 0;
    for (const match of audioMatches) {
      if (await sendTelegramAudio(botToken, chatId, match)) audioSent += 1;
    }
    return res.status(200).json({
      ok: true, sent: true, audioSent, date: dateKey,
      yandexRussia: yandexRussia.length, yandexWorld: yandexWorld.length,
      deezer: deezer.length, articles: yesterdayArticles.length, tracks: freshTracks.length,
      youtubeSongCandidates: youtubeSongCandidates.length, songOfDay: songOfDay ? trackKey(songOfDay) : null,
      personalHistoryExcluded: personalExclusions.size, repeatsSuppressed: tracks.length - availableTracks.length
    });
  } catch (error) {
    console.error("Daily metal trend digest failed:", error?.name || "unknown");
    return res.status(500).json({ ok: false, error: "Digest generation failed" });
  }
}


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

export async function getLatestSongOfDay(db) {
  if (!db) return null;
  return getJson(db, "music-trends/song-of-day/latest.json", null).catch(() => null);
}

export async function handleDailyMetalTrends(request, env) {
  const req = {
    method: request.method,
    headers: Object.fromEntries(request.headers.entries()),
    body: {}
  };
  const res = createResponseAdapter();
  await handler(req, res, env);
  return res.toResponse();
}
