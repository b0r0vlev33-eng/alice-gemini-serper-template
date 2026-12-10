import { deleteObject, getJson, putJson } from "./d1-store.js";
import { syncMusicLibraryPreferences } from "./user-profile.js";

const OAUTH = "https://oauth.yandex.ru";
const API = "https://api.music.yandex.net";
// Public OAuth client credentials used by the community Yandex Music API
// implementation for the official Android app. This integration is read-only.
const CLIENT_ID = "23cabbbdc6cd418abb4b39c32c41195d";
const CLIENT_SECRET = "53bc75238f0c4d08a118e51fe9203300";
const TOKEN_KEY = "yandex-music/oauth/token.json";
const PROFILE_KEY = "yandex-music/profile.json";
// Reuse the short-lived token within one Worker isolate and share a single
// decrypt/refresh operation across concurrent catalog searches.
const yandexTokenCache = new WeakMap();
const yandexTokenRefreshes = new WeakMap();

function randomHex(bytes = 24) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), x => x.toString(16).padStart(2, "0")).join("");
}
function html(title, body, script = "") {
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:620px;margin:40px auto;padding:0 18px;line-height:1.55"><h2>${title}</h2>${body}<script>${script}</script></body></html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
  });
}
function readCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  const item = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(name.length + 1)); } catch { return ""; }
}
function cookie(value, maxAge) {
  return "ym_oauth_state=" + encodeURIComponent(value) + "; HttpOnly; Secure; SameSite=Lax; Path=/api/yandex; Max-Age=" + maxAge;
}
function jsonError(message, status = 502) {
  return Response.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
}
async function encryptionKey(env) {
  if (!env.CRON_SECRET) throw new Error("CRON_SECRET is required for encrypted Yandex Music token storage");
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("personal-assistant:yandex-music-token:v1:" + env.CRON_SECRET));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptToken(value, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(env);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { version: 1, iv: Array.from(iv), ciphertext: Array.from(new Uint8Array(ciphertext)) };
}
async function decryptToken(value, env) {
  if (!value || value.version !== 1 || !Array.isArray(value.iv) || !Array.isArray(value.ciphertext)) return null;
  const key = await encryptionKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(value.iv) }, key, new Uint8Array(value.ciphertext));
  return JSON.parse(new TextDecoder().decode(plaintext));
}
async function saveToken(token, env) {
  const stored = await encryptToken({
    accessToken: String(token.access_token),
    refreshToken: String(token.refresh_token || ""),
    expiresAt: Date.now() + Math.max(60, Number(token.expires_in || 3600)) * 1000
  }, env);
  await putJson(env.DB, TOKEN_KEY, stored);
}
async function refreshToken(token, env) {
  if (!token.refreshToken) return token;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: token.refreshToken,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET
  });
  const response = await fetch(OAUTH + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error("Yandex Music token refresh failed (HTTP " + response.status + ")");
  const next = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || token.refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000
  };
  await putJson(env.DB, TOKEN_KEY, await encryptToken(next, env));
  return next;
}
export async function getYandexAccessToken(env) {
  const db = env?.DB;
  const cacheable = Boolean(db && (typeof db === "object" || typeof db === "function"));
  const cached = cacheable ? yandexTokenCache.get(db) : null;
  if (cached?.accessToken && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
  if (cacheable) {
    const pending = yandexTokenRefreshes.get(db);
    if (pending) return pending;
  }
  const load = async () => {
    const encrypted = await getJson(env.DB, TOKEN_KEY, null);
    if (!encrypted) return null;
    let token = await decryptToken(encrypted, env);
    if (!token?.accessToken) return null;
    if (Number(token.expiresAt || 0) < Date.now() + 60_000) token = await refreshToken(token, env);
    if (cacheable && token?.accessToken) {
      yandexTokenCache.set(db, {
        accessToken: token.accessToken,
        expiresAt: Number(token.expiresAt || Date.now() + 3600_000)
      });
    }
    return token.accessToken;
  };
  if (!cacheable) return load();
  const pending = load();
  yandexTokenRefreshes.set(db, pending);
  try {
    return await pending;
  } finally {
    if (yandexTokenRefreshes.get(db) === pending) yandexTokenRefreshes.delete(db);
  }
}
async function yandexRequest(path, token, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    headers: { Authorization: "OAuth " + token, Accept: "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Yandex Music API HTTP " + response.status);
  if (data?.error) throw new Error("Yandex Music API returned an error");
  return data?.result ?? data;
}
function normalizeTrack(track, source) {
  if (!track || track.id == null) return null;
  const artists = (Array.isArray(track.artists) ? track.artists : [])
    .map(a => ({ id: a?.id == null ? "" : String(a.id), name: String(a?.name || "").trim() }))
    .filter(a => a.name);
  const name = String(track.title || track.name || "").trim();
  if (!name || !artists.length) return null;
  const album = Array.isArray(track.albums) ? track.albums[0] : track.album;
  return {
    id: "yandex-" + String(track.id),
    yandexId: String(track.id),
    name,
    artists,
    album: { id: String(album?.id || ""), name: String(album?.title || album?.name || "") },
    _source: source
  };
}
export function normalizeYandexMusicData(history, liked) {
  const historyTabs = history?.historyTabs || history?.history_tabs || [];
  const recentRaw = [];
  for (const tab of historyTabs) for (const group of tab?.items || []) {
    for (const item of group?.tracks || []) {
      const track = item?.data?.fullModel || item?.data?.full_model || item?.track || item;
      const normalized = normalizeTrack(track, "history");
      if (normalized) recentRaw.push(normalized);
    }
  }
  const likedRaw = liked?.library?.tracks || liked?.tracks || [];
  const recent = [...new Map(recentRaw.map(track => [track.id, track])).values()];
  const saved = [...new Map(likedRaw.map(track => normalizeTrack(track, "liked")).filter(Boolean).map(track => [track.id, track])).values()];
  const artists = [...new Map([...recent, ...saved].flatMap(track => track.artists).map(artist => [artist.id || artist.name.toLowerCase(), artist])).values()];
  return { recent, saved, artists, updatedAt: new Date().toISOString(), historyCount: recent.length, likedCount: saved.length };
}
export async function syncYandexMusicProfile(env) {
  const token = await getYandexAccessToken(env);
  if (!token) return { connected: false, historyCount: 0, likedCount: 0 };
  const status = await yandexRequest("/account/status", token);
  const uid = status?.account?.uid ?? status?.uid;
  if (uid == null) throw new Error("Yandex Music account status did not include an account ID");
  const [historyResult, likedResult] = await Promise.allSettled([
    yandexRequest("/music-history?fullModelsCount=100", token),
    yandexRequest("/users/" + encodeURIComponent(uid) + "/likes/tracks", token)
  ]);
  const old = await getJson(env.DB, PROFILE_KEY, null);
  const history = historyResult.status === "fulfilled" ? historyResult.value : null;
  let liked = likedResult.status === "fulfilled" ? likedResult.value : null;
  let likesSnapshotAvailable = likedResult.status === "fulfilled" && Boolean(liked) &&
    (Array.isArray(liked?.library?.tracks) || Array.isArray(liked?.tracks));

  // The likes endpoint returns lightweight references { id, albumId }, not
  // complete Track objects. Resolve them through POST /tracks before normalizing.
  if (liked) {
    const references = liked?.library?.tracks || liked?.tracks || [];
    const fullTracks = references.filter(track => track && (track.title || track.name) && Array.isArray(track.artists));
    const unresolved = references.filter(track => track?.id != null && !(track.title || track.name));
    const resolved = [];
    for (let offset = 0; offset < unresolved.length; offset += 100) {
      const batch = unresolved.slice(offset, offset + 100);
      const ids = batch.map(track => String(track.id) + (track.albumId != null ? ":" + String(track.albumId) : ""));
      const body = new URLSearchParams();
      for (const id of ids) body.append("track-ids", id);
      const tracks = await yandexRequest("/tracks", token, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body
      });
      if (Array.isArray(tracks)) resolved.push(...tracks);
      else if (Array.isArray(tracks?.tracks)) resolved.push(...tracks.tracks);
    }
    // A successful likes-reference response is not a complete library snapshot
    // until every lightweight reference can be resolved. Preserve the previous
    // full favorites snapshot rather than silently dropping unresolved tracks.
    const expectedIds = new Set(unresolved.map(track => String(track.id)));
    const resolvedIds = new Set(resolved.map(track => String(track?.id ?? "")).filter(Boolean));
    const unresolvedIdsRemain = [...expectedIds].some(id => !resolvedIds.has(id));
    if (unresolvedIdsRemain) likesSnapshotAvailable = false;
    liked = { library: { tracks: [...fullTracks, ...resolved] } };
  }
  const normalized = normalizeYandexMusicData(history, liked);
  if (!normalized.recent.length && !normalized.saved.length && old &&
      historyResult.status !== "fulfilled" && !likesSnapshotAvailable) {
    return { connected: true, historyCount: old.recent?.length || 0, likedCount: old.saved?.length || 0, stale: true, errors: [historyResult, likedResult].filter(x => x.status === "rejected").length };
  }
  const merge = (fresh, prior) => [...new Map([...(fresh || []), ...(prior || [])].map(track => [
    String(track.yandexId || track.id || (track.name + "|" + track.artists?.[0]?.name)), track
  ])).values()].slice(0, 1000);
  const recent = merge(normalized.recent, old?.recent);
  // Listening history is a rolling window, so retain prior history entries.
  // Liked tracks are a complete library snapshot: when the likes endpoint
  // succeeds, replace the previous set so unfavorited tracks stop teaching the profile.
  const saved = likesSnapshotAvailable ? normalized.saved.slice(0, 1000) : (old?.saved || []).slice(0, 1000);
  const artists = [...new Map([...recent, ...saved].flatMap(track => track.artists || [])
    .map(artist => [artist.id || artist.name.toLocaleLowerCase("ru"), artist])).values()];
  const profile = {
    recent,
    saved,
    artists,
    updatedAt: new Date().toISOString(),
    historyUpdatedAt: historyResult.status === "fulfilled" ? new Date().toISOString() : old?.historyUpdatedAt || null,
    likesUpdatedAt: likesSnapshotAvailable ? new Date().toISOString() : old?.likesUpdatedAt || null,
    source: "Yandex Music"
  };
  await putJson(env.DB, PROFILE_KEY, profile);

  // A Telegram/Alice-linked user gets one shared music profile. Refresh its
  // inferred artist preferences immediately after a Yandex library sync, using
  // both current Yandex likes and the Spotify snapshot already stored in D1.
  const sharedProfileId = String(env.USER_PROFILE_ID || "").trim();
  if (sharedProfileId) {
    const spotifyProfile = await getJson(env.DB, "music-profile/chat-" + sharedProfileId + ".json", null).catch(() => null);
    await syncMusicLibraryPreferences(env.DB, sharedProfileId, {
      spotify: spotifyProfile?.saved || [],
      yandex: profile.saved || []
    }).catch(error => console.warn("Shared music library preference sync failed:", error?.name || "Error"));
  }
  return {
    connected: true,
    historyCount: profile.recent.length,
    likedCount: profile.saved.length,
    stale: false,
    likesStale: !likesSnapshotAvailable && Boolean(old?.saved?.length)
  };
}
export async function handleYandexConnect(request, env) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (!env.DB || !env.CRON_SECRET) return html("Подключение пока недоступно", "<p>Не настроено защищённое хранилище Cloudflare.</p>");
  try {
    const deviceId = randomHex(8);
    const response = await fetch(OAUTH + "/device/code", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, device_id: deviceId, device_name: "My Metal Assistant" })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.device_code || !data.user_code || !data.verification_url) {
      return html("Яндекс не выдал код", "<p>Не удалось начать авторизацию. Попробуй позже.</p>");
    }
    const state = randomHex(24);
    const pending = {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUrl: data.verification_url,
      interval: Math.max(2, Number(data.interval || 5)),
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 300)) * 1000
    };
    await putJson(env.DB, "yandex-music/oauth/pending/" + state, pending);
    const body = "<p>1. Открой страницу Яндекса и подтверди доступ:</p><p><a style='font-size:20px' href='" + String(data.verification_url).replace(/&/g, "&amp;").replace(/'/g, "&#39;") + "'>Открыть Яндекс</a></p><p>2. Введи этот код:</p><p style='font-size:30px;font-weight:700;letter-spacing:3px'>" + String(data.user_code).replace(/[&<>]/g, "") + "</p><p id='status'>Ожидаю подтверждения… Не закрывай эту страницу.</p>";
    const script = "const status=document.getElementById('status');const interval=" + pending.interval * 1000 + ";async function poll(){try{const r=await fetch('/api/yandex/poll',{method:'POST'});const d=await r.json();if(d.ok&&d.connected){status.textContent='Яндекс Музыка подключена. История: '+d.historyCount+', любимые треки: '+d.likedCount+'. Можно закрыть страницу.';return;}if(d.expired||d.error){status.textContent=d.error||'Код истёк. Запусти подключение заново.';return;}status.textContent='Ожидаю подтверждения…';setTimeout(poll,interval);}catch(e){status.textContent='Временная ошибка связи. Повторяю…';setTimeout(poll,interval*2);}}setTimeout(poll,interval);";
    return new Response(html("Подключение Яндекс Музыки", body, script).body, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": cookie(state, Math.ceil((pending.expiresAt - Date.now()) / 1000)) }
    });
  } catch (error) {
    console.error("Yandex Music connect failed:", error?.name || "Error");
    return html("Ошибка подключения", "<p>Не удалось начать авторизацию Яндекс Музыки. Попробуй позже.</p>");
  }
}
export async function handleYandexPoll(request, env) {
  if (request.method !== "POST") return jsonError("Method not allowed", 405);
  const state = readCookie(request, "ym_oauth_state");
  if (!state || !/^[a-f0-9]{48}$/.test(state)) return jsonError("Сессия авторизации не найдена. Запусти подключение заново.", 400);
  const key = "yandex-music/oauth/pending/" + state;
  const pending = await getJson(env.DB, key, null);
  if (!pending) return jsonError("Сессия авторизации истекла. Запусти подключение заново.", 400);
  if (Date.now() > pending.expiresAt) {
    await deleteObject(env.DB, key);
    return Response.json({ ok: false, expired: true, error: "Код истёк. Запусти подключение заново." }, { status: 400 });
  }
  const response = await fetch(OAUTH + "/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "device_code", code: pending.deviceCode, client_id: CLIENT_ID, client_secret: CLIENT_SECRET
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data.error === "authorization_pending") return Response.json({ ok: true, pending: true }, { headers: { "Cache-Control": "no-store" } });
    await deleteObject(env.DB, key);
    return jsonError("Яндекс отклонил или завершил авторизацию. Запусти подключение заново.", 400);
  }
  if (!data.access_token) return jsonError("Яндекс не вернул токен доступа.", 502);
  await saveToken(data, env);
  await deleteObject(env.DB, key);
  let sync = { connected: true, historyCount: 0, likedCount: 0 };
  try { sync = await syncYandexMusicProfile(env); }
  catch (error) { console.warn("Yandex Music initial sync failed:", error?.name || "Error"); }
  return Response.json({ ok: true, connected: true, historyCount: sync.historyCount || 0, likedCount: sync.likedCount || 0 }, { headers: { "Cache-Control": "no-store" } });
}
export async function handleYandexStatus(request, env) {
  if (request.method !== "GET") return jsonError("Method not allowed", 405);
  try {
    const token = await getYandexAccessToken(env);
    const profile = await getJson(env.DB, PROFILE_KEY, null);
    return Response.json({
      ok: true, connected: Boolean(token),
      historyCount: profile?.recent?.length || 0,
      likedCount: profile?.saved?.length || 0,
      updatedAt: profile?.updatedAt || null,
      historyUpdatedAt: profile?.historyUpdatedAt || null,
      likesUpdatedAt: profile?.likesUpdatedAt || null
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("Не удалось проверить подключение Яндекс Музыки.", 503);
  }
}
export function normalizeYandexSearchResults(result, limit = 20) {
  const section = result?.tracks || result?.tracksWithAds || result?.searchResult?.tracks;
  const items = Array.isArray(section?.results) ? section.results
    : Array.isArray(section) ? section
    : Array.isArray(result?.results) ? result.results : [];
  return items.slice(0, Math.max(1, Math.min(50, Number(limit) || 20))).map(item => {
    const raw = item?.track || item?.data?.fullModel || item;
    const track = normalizeTrack(raw, "catalog");
    if (!track) return null;
    const albumId = track.album?.id;
    const yandexId = track.yandexId;
    return {
      ...track,
      external_urls: {
        yandex: albumId ? "https://music.yandex.ru/album/" + encodeURIComponent(albumId) + "/track/" + encodeURIComponent(yandexId) : "https://music.yandex.ru/"
      },
      album: { ...track.album, external_urls: albumId ? { yandex: "https://music.yandex.ru/album/" + encodeURIComponent(albumId) } : {} },
      _catalogSource: "yandex"
    };
  }).filter(Boolean);
}

export async function searchYandexMusicTracks(query, env, limit = 20, timeoutMs = 4500) {
  const text = String(query || "").trim();
  if (!text) return [];
  const token = await getYandexAccessToken(env);
  if (!token) return [];
  const params = new URLSearchParams({ text, type: "track", page: "0" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(250, Number(timeoutMs) || 4500));
  try {
    const result = await yandexRequest("/search?" + params, token, { signal: controller.signal });
    return normalizeYandexSearchResults(result, limit);
  } finally {
    clearTimeout(timer);
  }
}

export async function maybeSyncYandexMusicProfile(env, maxAgeMs = 6 * 60 * 60 * 1000, executionCtx = null) {
  try {
    const current = await getJson(env.DB, PROFILE_KEY, null);
    const updatedAt = Date.parse(current?.updatedAt || "");
    if (current && Number.isFinite(updatedAt) && Date.now() - updatedAt < maxAgeMs) return current;
    // Alice can rank against the complete last-known snapshot immediately.
    // Cloudflare waitUntil refreshes the same full profile after the response,
    // so the voice request does not block on Yandex account/history/library APIs.
    if (current && executionCtx && typeof executionCtx.waitUntil === "function") {
      executionCtx.waitUntil(syncYandexMusicProfile(env).catch(error => {
        console.warn("Yandex Music background refresh failed:", error?.name || "Error");
      }));
      return current;
    }
    await syncYandexMusicProfile(env);
    return await getJson(env.DB, PROFILE_KEY, null);
  } catch (error) {
    console.warn("Yandex Music background sync unavailable:", error?.name || "Error");
    return await getJson(env.DB, PROFILE_KEY, null).catch(() => null);
  }
}
