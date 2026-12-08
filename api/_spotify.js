import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { get, put } from "@vercel/blob";

const spotifyRequestContext = new AsyncLocalStorage();

function spotifyFetch(url, options = {}) {
  const signal = spotifyRequestContext.getStore()?.signal;
  return fetch(url, { ...options, ...(signal ? { signal } : {}) });
}

const SPOTIFY = "https://api.spotify.com/v1";
const AUTH = "https://accounts.spotify.com";
const SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
  "user-read-private",
  "user-top-read",
  "user-read-recently-played"
].join(" ");

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Не настроена переменная ${name} в Vercel.`);
  return value;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function stateSignature(state) {
  return createHmac("sha256", requiredEnv("SPOTIFY_CLIENT_SECRET")).update(state).digest("hex");
}

export function spotifyLogin(req, res) {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
  const redirectUri = requiredEnv("SPOTIFY_REDIRECT_URI");
  const state = randomBytes(24).toString("hex");
  const signedState = `${state}.${stateSignature(state)}`;
  res.setHeader("Set-Cookie", `spotify_oauth_state=${signedState}; HttpOnly; Secure; SameSite=Lax; Path=/api/spotify; Max-Age=600`);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: SCOPES,
    redirect_uri: redirectUri,
    state
  });
  res.status(302).setHeader("Location", `${AUTH}/authorize?${params}`);
  return res.end();
}

function readCookie(req, name) {
  const raw = req.headers?.cookie || "";
  const item = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : "";
}

function htmlPage(title, body) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:680px;margin:40px auto;padding:0 18px;line-height:1.55"><h2>${title}</h2>${body}</body></html>`;
}

export async function spotifyCallback(req, res) {
  const query = req.query || {};
  const code = String(query.code || "");
  const state = String(query.state || "");
  const cookie = readCookie(req, "spotify_oauth_state");
  const [cookieState, signature] = cookie.split(".");
  if (!code || !state || !cookieState || !signature || !safeEqual(state, cookieState) || !safeEqual(signature, stateSignature(cookieState))) {
    res.setHeader("Set-Cookie", "spotify_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/spotify; Max-Age=0");
    return res.status(400).send(htmlPage("Не удалось подтвердить вход", "<p>Ссылка авторизации устарела или проверка безопасности не прошла. Запусти подключение заново.</p>"));
  }

  try {
    const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
    const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET");
    const redirectUri = requiredEnv("SPOTIFY_REDIRECT_URI");
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const response = await spotifyFetch(`${AUTH}/api/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.refresh_token) {
      console.error("Spotify token exchange failed", response.status, data.error || "no refresh token");
      return res.status(502).send(htmlPage("Spotify не подключён", "<p>Spotify не выдал токен. Проверь Client ID, Client Secret и точное совпадение Redirect URI в Spotify Dashboard и Vercel. Затем повтори подключение.</p>"));
    }

    const token = String(data.refresh_token).replace(/[&<>"]/g, "");
    const body = `<p>Аккаунт Spotify успешно авторизован. Остался один шаг — сохранить токен на сервере.</p><p><b>Скопируй этот токен и добавь его в Vercel → Settings → Environment Variables как <code>SPOTIFY_REFRESH_TOKEN</code> (Production).</b></p><textarea id="token" readonly style="box-sizing:border-box;width:100%;height:100px">${token}</textarea><p><button onclick="navigator.clipboard.writeText(document.getElementById('token').value)">Скопировать токен</button></p><p>Не отправляй токен в чат и никому его не показывай. После добавления переменной нажми Redeploy в Vercel.</p>`;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Set-Cookie", "spotify_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/spotify; Max-Age=0");
    return res.status(200).send(htmlPage("Spotify подключён почти готово", body));
  } catch (error) {
    console.error("Spotify OAuth callback failed", error.message);
    return res.status(500).send(htmlPage("Ошибка подключения", "<p>Не удалось завершить подключение. Проверь настройки Vercel и попробуй снова.</p>"));
  }
}

async function spotifyRequest(path, accessToken, options = {}) {
  const response = await spotifyFetch(`${SPOTIFY}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, ...(options.headers || {}) }
  });
  if (response.status === 204) return { response, data: null };
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function getAccessToken() {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
  const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET");
  const refreshToken = requiredEnv("SPOTIFY_REFRESH_TOKEN");
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const response = await spotifyFetch(`${AUTH}/api/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    console.error("Spotify refresh failed", response.status, data.error || "unknown");
    throw new Error("Не получилось обновить доступ Spotify. Проверь SPOTIFY_REFRESH_TOKEN в Vercel и переподключи аккаунт.");
  }
  return data.access_token;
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


async function getPagedLibrary(accessToken, path, maxPages = 6) {
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const { response, data } = await spotifyRequest(path + separator + "limit=50&offset=" + (page * 50), accessToken);
    if (!response.ok) break;
    const items = Array.isArray(data?.items) ? data.items : [];
    all.push(...items);
    if (!data?.next || items.length < 50) break;
  }
  return all;
}
async function getMusicProfile(accessToken) {
  const paths = [
    "/me/top/artists?time_range=medium_term&limit=20",
    "/me/top/tracks?time_range=medium_term&limit=20",
    "/me/player/recently-played?limit=20"
  ];
  const results = await Promise.all(paths.map(async path => {
    const { response, data } = await spotifyRequest(path, accessToken);
    if (!response.ok) return [];
    return Array.isArray(data?.items) ? data.items : [];
  }));
  const [artists, tracksRaw, recentRaw] = results;
  const [savedTrackItems, savedAlbumItems] = await Promise.all([
    getPagedLibrary(accessToken, "/me/tracks"),
    getPagedLibrary(accessToken, "/me/albums")
  ]);
  const tracks = tracksRaw;
  const recent = recentRaw.map(x => x.track).filter(Boolean);
  const saved = savedTrackItems.map(x => x.track).filter(Boolean);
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
  const genreResults = await Promise.all(libraryArtists.slice(0, 15).map(async artist => {
    const { response, data } = await spotifyRequest("/artists/" + encodeURIComponent(artist.id), accessToken);
    return response.ok && Array.isArray(data?.genres) ? data.genres : [];
  }));
  const counts = new Map();
  for (const artist of artists) for (const genre of artist.genres || []) counts.set(genre, (counts.get(genre) || 0) + 2);
  for (const genres of genreResults) for (const genre of genres) counts.set(genre, (counts.get(genre) || 0) + 1);
  const genres = [...counts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,12).map(x=>x[0]);
  return { artists, tracks, recent, saved, genres, libraryArtists, savedAlbumCount: savedAlbumItems.length };
}


function escapeTelegram(value) {
  return String(value || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
function renderMusicProfile(profile) {
  const artists = profile.artists.slice(0,8).map((a,i)=>(i+1)+". "+escapeTelegram(a.name)).join("\n") || "Пока нет списка исполнителей.";
  const tracks = profile.tracks.slice(0,8).map((t,i)=>(i+1)+". "+escapeTelegram(t.name)+" — "+escapeTelegram((t.artists||[]).map(a=>a.name).join(", "))).join("\n") || "Пока нет списка треков.";
  const genres = profile.genres.length ? profile.genres.map(escapeTelegram).join(", ") : "Жанры не предоставлены Spotify.";
  return "<b>Твой музыкальный профиль Spotify</b>\n\n<b>Ведущие жанры</b>\n"+genres+"\n\n<b>Топ исполнителей за последние 6 месяцев</b>\n"+artists+"\n\n<b>Топ треков</b>\n"+tracks+"\n\nНедавно прослушано: "+profile.recent.length+" треков; в любимых: "+profile.saved.length+".";
}
async function searchSpotifyTracks(accessToken, query, limit=20) {
  const params = new URLSearchParams({q:query,type:"track",limit:String(limit)});
  const {response,data}=await spotifyRequest("/search?"+params,accessToken);
  if(!response.ok) {
    const message = String(data?.error?.message || data?.error || "unknown").slice(0,120);
    console.warn("Spotify catalog search failed:", response.status, message);
    throw new Error("Не удалось выполнить поиск в каталоге Spotify.");
  }
  return (data.tracks?.items||[]).filter(x=>x?.id);
}
function uniqueTracks(items) {
  const ids=new Set();
  return items.filter(x=>{if(!x?.id||ids.has(x.id))return false;ids.add(x.id);return true;});
}
function recommendationTrackKey(track) {
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return normalize(track?.name) + "|" + normalize(track?.artists?.[0]?.name);
}
async function loadMusicRecommendationState(chatId) {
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
    const blob = await get(pathname, { access: "private", useCache: false });
    if (!blob) return { recentTrackIds: [], recentTrackKeys: initialTrackKeys, feedback: {}, trackMeta: {} };
    const parsed = JSON.parse(await new Response(blob.stream).text());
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
async function saveMusicRecommendationState(chatId, state) {
  if (!chatId) return;
  const pathname = "music-recommendations/chat-" + String(chatId) + ".json";
  try {
    await put(pathname, JSON.stringify(state), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json"
    });
  } catch (error) {
    console.warn("Music recommendation history could not be saved:", error?.name || "Error");
  }
}
function normalizeGenre(value) {
  return String(value || "").toLocaleLowerCase("en").replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9а-яё ]/gi, " ").replace(/\s+/g, " ").trim();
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
async function fetchGenreJson(url) {
  try {
    const response = await spotifyFetch(url, { headers: { "User-Agent": "PersonalMusicBot/1.0 (genre metadata)" } });
    return response.ok ? await response.json().catch(() => null) : null;
  } catch { return null; }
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
async function getLastFmGenres(artistName) {
  const apiKey = process.env.LASTFM_API_KEY;
  if (!apiKey || !artistName) return [];
  try {
    const q = new URLSearchParams({ method: "artist.getTopTags", artist: artistName, api_key: apiKey, format: "json", autocorrect: "1" });
    const data = await fetchGenreJson("https://ws.audioscrobbler.com/2.0/?" + q);
    return (data?.toptags?.tag || []).filter(item => Number(item.count || 0) >= 10).slice(0, 10).map(item => item.name);
  } catch { return []; }
}
async function getVerifiedArtistGenres(accessToken, artist) {
  const [spotify, musicbrainz, deezer, lastfm] = await Promise.all([
    artist?.id ? spotifyRequest("/artists/" + encodeURIComponent(artist.id), accessToken)
      .then(({ response, data }) => response.ok && Array.isArray(data?.genres) ? data.genres : []).catch(() => []) : [],
    getMusicBrainzGenres(artist?.name || ""),
    getDeezerGenres(artist?.name || ""),
    getLastFmGenres(artist?.name || "")
  ]);
  const votes = new Map();
  const sources = [];
  for (const [source, values] of [["Spotify", spotify], ["MusicBrainz", musicbrainz], ["Deezer", deezer], ["Last.fm", lastfm]]) {
    if (values.length) {
      sources.push(source);
      addGenreVotes(votes, values, source);
    }
  }
  const genres = [...votes.values()]
    .map(item => ({ name: item.name, count: item.sources.size, sources: [...item.sources] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 4);
  return { genres, sources, sourceCount: sources.length };
}
async function enrichTrackMetadata(accessToken, tracks) {
  const cache = new Map();
  return Promise.all(tracks.slice(0, 8).map(async track => {
    const artist = track.artists?.[0];
    if (!artist?.name) return { ...track, genreInfo: { genres: [], sources: [], sourceCount: 0 } };
    const key = artist.id || artist.name.toLocaleLowerCase("ru");
    if (!cache.has(key)) cache.set(key, getVerifiedArtistGenres(accessToken, artist));
    return { ...track, genreInfo: await cache.get(key) };
  }));
}
async function renderTrackList(accessToken, title, tracks, note="", chatId) {
  if(!tracks.length)return "Не удалось найти подходящие треки в Spotify.";
  const enriched = await enrichTrackMetadata(accessToken, tracks);
  const state = chatId ? await loadMusicRecommendationState(chatId) : null;
  const keyboard = [];
  const rendered = enriched.map((t,i)=>{
    const artists=(t.artists||[]).map(a=>a.name).join(", ");
    const primaryArtist=(t.artists||[])[0]?.name || "Исполнитель не указан";
    const trackUrl=t.external_urls?.spotify||"https://open.spotify.com/track/"+t.id;
    const album=t.album?.name || "Альбом не указан";
    const albumUrl=t.album?.external_urls?.spotify;
    const year=String(t.album?.release_date||"").slice(0,4) || "год не указан";
    const genreInfo = t.genreInfo || { genres: [], sources: [], sourceCount: 0 };
    const genres = genreInfo.genres.length ? genreInfo.genres.map(g => g.name + " (" + g.count + ")").join(", ") : "не подтверждены";
    const sourceLine = genreInfo.sources.length ? genreInfo.sources.join(", ") : "нет данных";
    const details = 'Альбом: '+escapeTelegram(album)+'\nЖанры: '+escapeTelegram(genres)+'\nИсточники: '+escapeTelegram(sourceLine)+'\nГод: '+escapeTelegram(year)+'\n<a href="'+escapeTelegram(trackUrl)+'">Открыть трек</a>'+(albumUrl?' · <a href="'+escapeTelegram(albumUrl)+'">Альбом</a>':'');
    if (chatId && t.id) {
      keyboard.push([
        { text: "👍 Нравится", callback_data: "mf:l:" + String(t.id) },
        { text: "👎 Не нравится", callback_data: "mf:d:" + String(t.id) }
      ]);
      state.trackMeta[String(t.id)] = { name: t.name, artists, primaryArtist };
    }
    return (i+1)+". <b>"+escapeTelegram(primaryArtist)+" — "+escapeTelegram(t.name)+"</b>\n<tg-spoiler>"+details+"</tg-spoiler>";
  });
  if (chatId) {
    await saveMusicRecommendationState(chatId, { ...state, trackMeta: state.trackMeta, updatedAt: new Date().toISOString() });
  }
  const message = "<b>"+escapeTelegram(title)+"</b>"+(note ? "\n"+escapeTelegram(note) : "")+"\n\n"+rendered.join("\n\n");
  return chatId ? { text: message, reply_markup: { inline_keyboard: keyboard } } : message;
}
async function personalizedMusic(accessToken, chatId) {
  const p = await getMusicProfile(accessToken);
  const familiarArtists = new Set([...p.artists, ...(p.libraryArtists || [])].map(a => String(a.name || "").toLocaleLowerCase("ru")));
  const state = await loadMusicRecommendationState(chatId);
  const previouslySuggested = new Set(state.recentTrackIds);
  const previouslySuggestedKeys = new Set(state.recentTrackKeys || []);
  const feedback = state.feedback || {};
  const dislikedTrackIds = new Set(Object.entries(feedback).filter(([,v]) => v?.vote === "dislike").map(([id]) => id));
  const likedArtistNames = [...new Set(Object.values(feedback).filter(v => v?.vote === "like").map(v => String(v.primaryArtist || "").trim()).filter(Boolean))];
  const dislikedArtistNames = new Set(Object.values(feedback).filter(v => v?.vote === "dislike").map(v => String(v.primaryArtist || "").toLocaleLowerCase("ru")));
  const excluded = new Set([...p.tracks, ...p.recent, ...p.saved].map(t => t.id));
  const libraryGenres = (p.genres || []).filter(genre => /metal|core|death|groove|djent|post-hardcore|alternative metal|nu metal|industrial metal/i.test(genre));

  // Expand the user's actual top artists into adjacent scenes instead of searching
  // broad genre terms that tend to return the same popular local artist repeatedly.
  const neighbors = {
    "[amatory]": ["Stigmata", "Jane Air", "Слот", "Tracktor Bowling", "Нуки"],
    "black veil brides": ["Motionless In White", "Falling In Reverse", "Ice Nine Kills", "Asking Alexandria"],
    "bring me the horizon": ["Bad Omens", "I Prevail", "Dayseeker", "Sleep Token"],
    "the plot in you": ["Thousand Below", "Caskets", "Holding Absence", "Dayseeker"],
    "gradience": ["Currents", "Polaris", "ERRA", "Invent Animate"],
    "trivium": ["Killswitch Engage", "Lamb of God", "Sylosis", "Machine Head"],
    "carnifex": ["Shadow of Intent", "Whitechapel", "Fit For An Autopsy", "Lorna Shore"],
    "architects": ["While She Sleeps", "Northlane", "Silent Planet", "Spiritbox"]
  };
  const candidates = [];
  for (const artist of [...p.artists, ...(p.libraryArtists || []).slice(0, 40)]) {
    const key = String(artist.name || "").toLocaleLowerCase("ru");
    for (const name of neighbors[key] || []) {
      if (!familiarArtists.has(name.toLocaleLowerCase("ru")) && !candidates.includes(name)) candidates.push(name);
    }
  }
  for (const name of likedArtistNames) {
    if (!familiarArtists.has(name.toLocaleLowerCase("ru")) && !candidates.includes(name)) candidates.unshift(name);
  }
  const defaults = ["Gojira", "Meshuggah", "Jinjer", "Spiritbox", "Currents", "Polaris", "While She Sleeps", "Bad Omens", "Killswitch Engage", "Lamb of God"];
  for (const name of defaults) {
    if (!familiarArtists.has(name.toLocaleLowerCase("ru")) && !candidates.includes(name)) candidates.push(name);
  }

  const genreBatches = await Promise.all(libraryGenres.slice(0, 5).map(genre => searchSpotifyTracks(accessToken, 'genre:"' + genre + '"', 50).catch(() => [])));
  const batches = await Promise.all(candidates.slice(0, 16).map(async name => {
    try {
      const found = await searchSpotifyTracks(accessToken, 'artist:"' + name + '"', 50);
      return found.filter(track => (track.artists || []).some(a => String(a.name || "").toLocaleLowerCase("ru") === name.toLocaleLowerCase("ru")));
    } catch { return []; }
  }));

  // A recommendation can contain several credited artists. Reserve every
  // credited artist, not only the first one, so collaborations cannot cause
  // the same artist to appear again later in the list.
  const usedArtistNames = new Set();
  const picks = [];
  for (const track of uniqueTracks([...genreBatches.flat(), ...batches.flat()])) {
    if (excluded.has(track.id) || previouslySuggested.has(track.id) || previouslySuggestedKeys.has(recommendationTrackKey(track)) || dislikedTrackIds.has(String(track.id))) continue;
    const trackArtists = (track.artists || []).map(a => String(a.name || "").trim()).filter(Boolean);
    if (trackArtists.some(name => dislikedArtistNames.has(name.toLocaleLowerCase("ru")))) continue;
    const artistKeys = trackArtists.map(name => name.toLocaleLowerCase("ru"));
    if (!artistKeys.length || artistKeys.some(name => familiarArtists.has(name) || usedArtistNames.has(name))) continue;
    for (const name of artistKeys) usedArtistNames.add(name);
    picks.push(track);
    if (picks.length >= 8) break;
  }

  if (picks.length) {
    const nextIds = [...state.recentTrackIds, ...picks.map(track => String(track.id))].slice(-2000);
    const nextKeys = [...(state.recentTrackKeys || []), ...picks.map(recommendationTrackKey)].slice(-2000);
    await saveMusicRecommendationState(chatId, { ...state, recentTrackIds: nextIds, recentTrackKeys: nextKeys, updatedAt: new Date().toISOString() });
  }
  if (!picks.length) {
    return "Подходящие новые треки в текущем круге жанров закончились. Могу расширить поиск на смежные направления или включить уже знакомых исполнителей, но с новыми песнями.";
  }
  const note = "Подборка учитывает топ Spotify и артистов из твоей медиатеки. Прослушанные, сохранённые и ранее предложенные треки исключены." +
    (picks.length < 8 ? "\\nНашлось только " + picks.length + " новых подходящих треков. Для большего выбора нужно расширить жанровые рамки." : "");
  return renderTrackList(accessToken, "Персональная подборка", picks, note, chatId);
}
async function similarMusic(accessToken, query, chatId) {
  const q=String(query||"").trim();
  if(!q)return "Укажи исполнителя или трек: «Похожее на Gojira».";
  const ap=new URLSearchParams({q,type:"artist",limit:"5"});
  const tp=new URLSearchParams({q,type:"track",limit:"5"});
  const [a,t]=await Promise.all([spotifyRequest("/search?"+ap,accessToken),spotifyRequest("/search?"+tp,accessToken)]);
  const artist=a.data?.artists?.items?.[0], track=t.data?.tracks?.items?.[0], seed=artist||track?.artists?.[0];
  const genres=seed?.genres||[];
  const queries=genres.slice(0,3).map(g=>'genre:"'+g+'"');
  if(!queries.length&&seed?.name)queries.push('artist:"'+seed.name+'"');
  if(!queries.length)return "Не нашёл ориентир в Spotify. Уточни название.";
  const batches=await Promise.all(queries.map(x=>searchSpotifyTracks(accessToken,x,20).catch(()=>[])));
  const names=new Set((track?.artists||[]).map(x=>x.name.toLowerCase()));
  const picks=uniqueTracks(batches.flat()).filter(x=>(x.artists||[]).every(y=>!names.has(y.name.toLowerCase()))).slice(0,8);
  return renderTrackList(accessToken, "Похожая музыка на "+q,picks,"Подборка по жанровым меткам Spotify.",chatId);
}
async function genreMusic(accessToken, query, chatId) {
  const q=String(query||"").trim();
  if(!q)return "Укажи жанр или настроение: «Жанр progressive metal».";
  let tracks=await searchSpotifyTracks(accessToken,'genre:"'+q+'"',20).catch(()=>[]);
  if(!tracks.length)tracks=await searchSpotifyTracks(accessToken,q,20);
  return renderTrackList(accessToken, "Подборка: "+q,uniqueTracks(tracks),"Поиск в каталоге Spotify.",chatId);
}

export async function handleSpotifyCommand(text, chatId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  return spotifyRequestContext.run({ signal: controller.signal }, async () => {
  try {
    const accessToken = await getAccessToken();

    const value = String(text || "").trim();
    if (/^(?:мой музыкальный профиль|мой музыкальный вкус|музыкальный профиль|анализ музыки|spotify профиль)$/i.test(value) || value.toLowerCase() === "/music_profile") {
      return renderMusicProfile(await getMusicProfile(accessToken));
    }
    if (/^(?:персональные рекомендации|подбери мне музыку|посоветуй музыку|моя музыка|что мне послушать)$/i.test(value) || value.toLowerCase() === "/music_recommend") {
      return await personalizedMusic(accessToken, chatId);
    }
    if (/^(?:ещ[её]|ещ[её] рекомендаци(?:и|й)|ещ[её] музыку|другие варианты|следующ(?:ие|ую) подборк(?:у|и))$/i.test(value)) {
      return await personalizedMusic(accessToken, chatId);
    }
    const lowerValue = value.toLocaleLowerCase("ru");
    const similarPrefixes = ["похожее на", "похоже на", "музыка похожая на", "найди похожее на", "в стиле"];
    const similarPrefix = similarPrefixes.find(prefix => lowerValue.startsWith(prefix));
    const similarMatch = similarPrefix ? value.slice(similarPrefix.length).trim() : (lowerValue.startsWith("/similar ") ? value.slice(9).trim() : "");
    if (similarMatch) return await similarMusic(accessToken, similarMatch, chatId);
    const genrePrefixes = ["подборка по жанру", "музыка для настроения", "настроение", "жанр"];
    const genrePrefix = genrePrefixes.find(prefix => lowerValue.startsWith(prefix));
    const genreMatch = genrePrefix ? value.slice(genrePrefix.length).trim() : (lowerValue.startsWith("/genre ") ? value.slice(7).trim() : "");
    if (genreMatch) return await genreMusic(accessToken, genreMatch, chatId);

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
    if (/похожее на|в стиле/i.test(rawRequest)) {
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
  } finally {
    clearTimeout(timer);
  }
  });
}
