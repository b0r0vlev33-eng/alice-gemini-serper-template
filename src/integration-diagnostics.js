import { searchWebResults } from "./search-provider.js";
const TMDB_ENDPOINT = "https://api.themoviedb.org/3";
const SPOTIFY_AUTH = "https://accounts.spotify.com";
import { parseOzonProductResults } from "./ozon-search.js";
import { parseKinopoiskResult } from "./kinopoisk-lookup.js";
import { diagnoseGemini } from "./alice-handler.js";

function statusForMissing(required) {
  return required.every(Boolean) ? null : "not_configured";
}

async function requestJson(url, options = {}, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data, retryAfter: response.headers.get("Retry-After") || "" };
  } finally {
    clearTimeout(timer);
  }
}

async function checkGemini(env) {
  return diagnoseGemini(env);
}

async function checkTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return { status: "not_configured" };
  try {
    const base = "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/";
    const [identity, webhook] = await Promise.all([
      requestJson(base + "getMe"),
      requestJson(base + "getWebhookInfo")
    ]);
    if (!identity.ok || !identity.data?.ok) return { status: "rejected" };
    const webhookUrl = String(webhook.data?.result?.url || "");
    let webhookHost = "not_registered";
    try { if (webhookUrl) webhookHost = new URL(webhookUrl).hostname; } catch {}
    return { status: "ok", botUsername: String(identity.data?.result?.username || ""), webhookHost };
  } catch {
    return { status: "unreachable" };
  }
}

function safeProviderError(data) {
  const value = data?.message || data?.error?.message || data?.error_description ||
    data?.error?.code || data?.error || data?.detail || "";
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  return String(raw || "")
    .replace(/(api[-_ ]?key|authorization|token)(?:\\s+is|\\s*[:=])\\s*[^\\s,;]+/gi, "$1 [redacted]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .slice(0, 160);
}

async function checkSerper(env, options = {}) {
  if (!env.SERPER_API_KEY && options.forceBing !== true) return { status: "not_configured" };
  try {
    const [primary, reviews] = await Promise.all([
      searchWebResults("site:ozon.ru/product робот-пылесос", env.SERPER_API_KEY, { gl: "ru", hl: "ru", num: 5, forceBing: options.forceBing }),
      searchWebResults("site:ozon.ru/product робот-пылесос отзывы достоинства недостатки", env.SERPER_API_KEY, { gl: "ru", hl: "ru", num: 5, forceBing: options.forceBing })
    ]);
    const products = parseOzonProductResults("робот-пылесос", primary.organic, reviews.organic);
    return {
      status: "ok",
      ozonProductResults: products.length,
      searchMode: "strict_product_path",
      reviewEvidenceMatches: products.filter(item => item.reviewEvidenceCount > 0).length,
      ...(primary.provider === "bing_rss" ? {
        searchProvider: "bing_rss",
        ...(primary.providerError ? { serperError: safeProviderError({ message: primary.providerError }) } : {})
      } : {})
    };
  } catch (error) {
    return { status: "unreachable", error: safeProviderError({ message: error?.message || error?.name || "Search unavailable" }) };
  }
}

async function checkKinopoisk(env, options = {}) {
  if (!env.SERPER_API_KEY && options.forceBing !== true) return { status: "not_configured" };
  try {
    const result = await searchWebResults('site:kinopoisk.ru/film/ "Семь" 1995 рейтинг', env.SERPER_API_KEY, {
      gl: "ru", hl: "ru", num: 5, forceBing: options.forceBing
    });
    const match = parseKinopoiskResult({ type: "film", title: "Семь", year: "1995" }, result.organic);
    return {
      status: "ok",
      cardFound: Boolean(match?.kinopoiskUrl),
      ratingFound: Boolean(match?.kpRating),
      ...(result.provider === "bing_rss" ? {
        searchProvider: "bing_rss",
        ...(result.providerError ? { serperError: safeProviderError({ message: result.providerError }) } : {})
      } : {})
    };
  } catch (error) {
    return { status: "unreachable", error: safeProviderError({ message: error?.message || error?.name || "Search unavailable" }) };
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
  const hasClient = Boolean(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);
  const oauthReady = hasClient && Boolean(env.SPOTIFY_REDIRECT_URI);
  const apiReady = hasClient && Boolean(env.SPOTIFY_REFRESH_TOKEN);
  if (!apiReady) return { status: "not_configured", oauthReady };

  try {
    const credentials = btoa(String(env.SPOTIFY_CLIENT_ID) + ":" + String(env.SPOTIFY_CLIENT_SECRET));
    const token = await requestJson(SPOTIFY_AUTH + "/api/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + credentials,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: String(env.SPOTIFY_REFRESH_TOKEN)
      })
    });
    if (!token.ok || !token.data?.access_token) {
      return {
        status: token.status === 429 ? "rate_limited" : "rejected",
        oauthReady,
        stage: "token_refresh",
        httpStatus: token.status,
        ...(token.retryAfter ? { retryAfter: token.retryAfter } : {}),
        error: String(token.data?.error || "unknown").slice(0, 80),
        errorDescription: String(token.data?.error_description || "").slice(0, 160)
      };
    }

    const profile = await requestJson("https://api.spotify.com/v1/me", {
      headers: { Authorization: "Bearer " + token.data.access_token }
    });
    if (!profile.ok || !profile.data?.id) {
      return {
        status: profile.status === 429 ? "rate_limited" : "rejected",
        oauthReady,
        stage: "profile",
        httpStatus: profile.status,
        ...(profile.retryAfter ? { retryAfter: profile.retryAfter } : {}),
        error: String(profile.data?.error?.message || profile.data?.error || "unknown").slice(0, 160)
      };
    }
    return { status: "ok", oauthReady, apiVerified: true };
  } catch {
    return { status: "unreachable", oauthReady };
  }
}

export async function runIntegrationSmokeTest(env = {}, options = {}) {
  const [telegram, ozon, cinema, kinopoisk, spotify, gemini] = await Promise.all([
    checkTelegram(env),
    checkSerper(env, options),
    checkTmdb(env),
    checkKinopoisk(env, options),
    options.skipSpotify === true ? Promise.resolve({ status: "skipped", reason: "deployment_quota_sparing" }) : checkSpotify(env),
    options.skipGemini === true ? Promise.resolve({ status: "skipped", reason: "deployment_quota_sparing" }) : checkGemini(env)
  ]);
  return {
    ok: true,
    readOnly: true,
    checks: { telegram, ozon, cinema, kinopoisk, spotify, gemini }
  };
}
