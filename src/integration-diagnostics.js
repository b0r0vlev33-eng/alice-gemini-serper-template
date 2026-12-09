const SERPER_ENDPOINT = "https://google.serper.dev/search";
const TMDB_ENDPOINT = "https://api.themoviedb.org/3";
const SPOTIFY_AUTH = "https://accounts.spotify.com";

function statusForMissing(required) {
  return required.every(Boolean) ? null : "not_configured";
}

async function requestJson(url, options = {}, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function checkTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return { status: "not_configured" };
  try {
    const result = await requestJson("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/getMe");
    return { status: result.ok && result.data?.ok ? "ok" : "rejected" };
  } catch {
    return { status: "unreachable" };
  }
}

async function checkSerper(env) {
  if (!env.SERPER_API_KEY) return { status: "not_configured" };
  try {
    const result = await requestJson(SERPER_ENDPOINT, {
      method: "POST",
      headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ q: "site:ozon.ru/product робот-пылесос", gl: "ru", hl: "ru", num: 5 })
    });
    if (!result.ok) return { status: "rejected", httpStatus: result.status };
    const products = (Array.isArray(result.data?.organic) ? result.data.organic : [])
      .filter(item => /^https?:\/\/(?:www\.)?ozon\.ru\/product\//i.test(String(item?.link || ""))).length;
    return { status: "ok", ozonProductResults: products };
  } catch {
    return { status: "unreachable" };
  }
}

async function checkTmdb(env) {
  if (!env.TMDB_API_KEY) return { status: "not_configured" };
  try {
    const result = await requestJson(TMDB_ENDPOINT + "/configuration?" + new URLSearchParams({ api_key: env.TMDB_API_KEY }));
    return { status: result.ok && result.data?.images ? "ok" : "rejected", ...(result.ok ? {} : { httpStatus: result.status }) };
  } catch {
    return { status: "unreachable" };
  }
}

async function checkSpotify(env) {
  const missing = statusForMissing([env.SPOTIFY_CLIENT_ID, env.SPOTIFY_CLIENT_SECRET, env.SPOTIFY_REFRESH_TOKEN]);
  if (missing) {
    return {
      status: missing,
      oauthReady: Boolean(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET && env.SPOTIFY_REDIRECT_URI)
    };
  }
  try {
    const credentials = btoa(String(env.SPOTIFY_CLIENT_ID) + ":" + String(env.SPOTIFY_CLIENT_SECRET));
    const token = await requestJson(SPOTIFY_AUTH + "/api/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + credentials,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env.SPOTIFY_REFRESH_TOKEN })
    });
    if (!token.ok || !token.data?.access_token) return { status: "rejected", httpStatus: token.status };
    const profile = await requestJson("https://api.spotify.com/v1/me", {
      headers: { Authorization: "Bearer " + token.data.access_token }
    });
    return { status: profile.ok && profile.data?.id ? "ok" : "rejected", ...(profile.ok ? {} : { httpStatus: profile.status }) };
  } catch {
    return { status: "unreachable" };
  }
}

export async function runIntegrationSmokeTest(env = {}) {
  const [telegram, ozon, cinema, spotify] = await Promise.all([
    checkTelegram(env),
    checkSerper(env),
    checkTmdb(env),
    checkSpotify(env)
  ]);
  return {
    ok: true,
    readOnly: true,
    checks: { telegram, ozon, cinema, spotify }
  };
}
