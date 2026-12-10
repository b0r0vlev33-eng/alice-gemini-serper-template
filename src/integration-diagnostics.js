import { searchWebResults } from "./search-provider.js";
const SERPER_ENDPOINT = "https://google.serper.dev/search";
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

function providerFailureStatus(result) {
  const detail = safeProviderError(result?.data).toLocaleLowerCase("en");
  if (Number(result?.status) === 429) return "rate_limited";
  if (Number(result?.status) === 402 || /not enough credits|insufficient credits|credit balance|out of credits|quota exceeded/.test(detail)) {
    return "quota_exhausted";
  }
  return "rejected";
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

async function checkSerper(env) {
  if (!env.SERPER_API_KEY) return { status: "not_configured" };
  try {
    const [primary, reviews] = await Promise.all([
      requestJson(SERPER_ENDPOINT, {
        method: "POST",
        headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ q: "site:ozon.ru/product робот-пылесос", gl: "ru", hl: "ru", num: 5 })
      }),
      requestJson(SERPER_ENDPOINT, {
        method: "POST",
        headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ q: "site:ozon.ru/product робот-пылесос отзывы достоинства недостатки", gl: "ru", hl: "ru", num: 5 })
      })
    ]);
    if (!primary.ok) {
      const error = safeProviderError(primary.data);
      return { status: providerFailureStatus(primary), httpStatus: primary.status, ...(error ? { error } : {}) };
    }
    const products = parseOzonProductResults("робот-пылесос", primary.data?.organic, reviews.ok ? reviews.data?.organic : []);
    return {
      status: "ok",
      ozonProductResults: products.length,
      searchMode: "strict_product_path",
      reviewEvidenceMatches: products.filter(item => item.reviewEvidenceCount > 0).length
    };
  } catch {
    return { status: "unreachable" };
  }
}

async function checkKinopoisk(env) {
  if (!env.SERPER_API_KEY) return { status: "not_configured" };
  try {
    const result = await requestJson(SERPER_ENDPOINT, {
      method: "POST",
      headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ q: 'site:kinopoisk.ru/film/ "Семь" 1995 рейтинг', gl: "ru", hl: "ru", num: 5 })
    });
    if (!result.ok) {
      const error = safeProviderError(result.data);
      return { status: providerFailureStatus(result), httpStatus: result.status, ...(error ? { error } : {}) };
    }
    const match = parseKinopoiskResult({ type: "film", title: "Семь", year: "1995" }, result.data?.organic);
    return { status: "ok", cardFound: Boolean(match?.kinopoiskUrl), ratingFound: Boolean(match?.kpRating) };
  } catch {
    return { status: "unreachable" };
  }
}

async function checkBingFallback() {
  try {
    const [ozon, kinopoisk] = await Promise.all([
      searchWebResults("site:ozon.ru/product робот-пылесос", "", { gl: "ru", hl: "ru", num: 10, forceBing: true }),
      searchWebResults('site:kinopoisk.ru/film/ "Семь" 1995 рейтинг', "", { gl: "ru", hl: "ru", num: 10, forceBing: true })
    ]);
    const products = parseOzonProductResults("робот-пылесос", ozon.organic, []);
    const match = parseKinopoiskResult({ type: "film", title: "Семь", year: "1995" }, kinopoisk.organic);
    return {
      status: "ok",
      provider: "bing_rss",
      ozonRawResultCount: ozon.organic.length,
      ozonProductResults: products.length,
      kinopoiskRawResultCount: kinopoisk.organic.length,
      kinopoiskCardFound: Boolean(match?.kinopoiskUrl),
      kinopoiskRatingFound: Boolean(match?.kpRating),
      samples: {
        ozon: ozon.organic.slice(0, 3).map(item => ({ title: item.title, link: item.link })),
        kinopoisk: kinopoisk.organic.slice(0, 3).map(item => ({ title: item.title, link: item.link }))
      }
    };
  } catch (error) {
    return { status: "unreachable", error: safeProviderError({ message: error?.message || error?.name || "Bing RSS unavailable" }) };
  }
}


function decodeSearchHtml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)));
}

function unwrapSearchLink(value, provider) {
  const raw = decodeSearchHtml(value);
  try {
    const url = new URL(raw, provider === "duckduckgo" ? "https://html.duckduckgo.com" : provider === "google" ? "https://www.google.com" : "https://search.yahoo.com");
    if (provider === "duckduckgo" && url.hostname.endsWith("duckduckgo.com")) {
      const target = url.searchParams.get("uddg");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    if (provider === "google" && url.hostname.endsWith("google.com")) {
      const target = url.searchParams.get("q") || url.searchParams.get("url");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    if (provider === "yahoo" && url.hostname.endsWith("yahoo.com")) {
      const pathTarget = url.pathname.match(/\/RU=([^/]+)/i)?.[1];
      const target = url.searchParams.get("RU") || url.searchParams.get("url") || (pathTarget ? decodeURIComponent(pathTarget) : "");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    return url.href;
  } catch { return raw; }
}

function parseSearchHtml(html, provider, limit = 10) {
  const source = String(html || "");
  const anchors = [...source.matchAll(/<a\b([^>]*?)href=(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi)];
  const output = [];
  for (const match of anchors) {
    const attrs = match[1] + " " + match[4];
    const isResult = provider === "duckduckgo"
      ? /class=["'][^"']*\bresult__a\b/i.test(attrs)
      : provider === "mojeek"
        ? /class=["'][^"']*\bob\b/i.test(attrs)
        : true;
    if (!isResult) continue;
    const title = decodeSearchHtml(match[5].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).trim();
    const link = unwrapSearchLink(match[3], provider);
    if (!title || !/^https?:\/\//i.test(link)) continue;
    let host = "";
    try { host = new URL(link).hostname; } catch {}
    if (host.endsWith("duckduckgo.com") || host.endsWith("mojeek.com")) continue;
    output.push({ title, link, snippet: "" });
    if (output.length >= limit) break;
  }
  return output;
}

async function fetchFreeSearch(provider, query) {
  const endpoints = {
    duckduckgo: "https://html.duckduckgo.com/html/",
    mojeek: "https://www.mojeek.com/search",
    yahoo: "https://search.yahoo.com/search",
    google: "https://www.google.com/search",
    startpage: "https://www.startpage.com/sp/search",
    aol: "https://search.aol.com/aol/search"
  };
  const url = new URL(endpoints[provider]);
  url.searchParams.set(provider === "yahoo" ? "p" : provider === "startpage" ? "query" : "q", String(query || "").slice(0, 300));
  if (provider === "google") url.searchParams.set("num", "10");
  const response = await fetch(url.toString(), {
    headers: {
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
    },
    signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) throw new Error(provider + " HTTP " + response.status);
  const html = await response.text();
  const organic = parseSearchHtml(html, provider, 10);
  if (!organic.length) throw new Error(provider + " returned no parseable search results");
  return organic;
}

// Compare real provider results and product/movie parser matches without touching account data.
async function checkFreeSearchAlternatives(selectedProviders) {
  const queries = {
    ozon: "site:ozon.ru/product робот-пылесос",
    kinopoisk: 'site:kinopoisk.ru/film/ "Семь" 1995 рейтинг'
  };
  const output = {};
  const allowedProviders = ["duckduckgo", "mojeek", "yahoo", "google", "startpage", "aol"];
  const providersToCheck = Array.isArray(selectedProviders) && selectedProviders.length
    ? selectedProviders.filter(provider => allowedProviders.includes(provider)).slice(0, 1)
    : allowedProviders;
  for (const provider of providersToCheck) {
    try {
      const [ozon, kinopoisk] = await Promise.all([
        fetchFreeSearch(provider, queries.ozon),
        fetchFreeSearch(provider, queries.kinopoisk)
      ]);
      const products = parseOzonProductResults("робот-пылесос", ozon, []);
      const film = parseKinopoiskResult({ type: "film", title: "Семь", year: "1995" }, kinopoisk);
      output[provider] = {
        status: products.length || film?.kinopoiskUrl ? "usable_results" : "no_relevant_results",
        transportStatus: "ok",
        ozonRawResultCount: ozon.length,
        ozonProductResults: products.length,
        kinopoiskRawResultCount: kinopoisk.length,
        kinopoiskCardFound: Boolean(film?.kinopoiskUrl),
        kinopoiskRatingFound: Boolean(film?.kpRating),
        samples: {
          ozon: ozon.slice(0, 3).map(item => ({ title: item.title, link: item.link })),
          kinopoisk: kinopoisk.slice(0, 3).map(item => ({ title: item.title, link: item.link }))
        }
      };
    } catch (error) {
      output[provider] = { status: "unreachable_or_unparseable", error: safeProviderError({ message: error?.message || error?.name || "Search failed" }) };
    }
  }
  return { readOnly: true, providers: output };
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
    const searchParams = new URLSearchParams({ q: "metalcore", type: "track", limit: "1" });
    const catalog = await requestJson("https://api.spotify.com/v1/search?" + searchParams, {
      headers: { Authorization: "Bearer " + token.data.access_token }
    });
    if (!catalog.ok) {
      return {
        status: catalog.status === 429 ? "rate_limited" : "catalog_unavailable",
        oauthReady,
        stage: "catalog_search",
        httpStatus: catalog.status,
        ...(catalog.retryAfter ? { retryAfter: catalog.retryAfter } : {}),
        error: String(catalog.data?.error?.message || catalog.data?.error || "unknown").slice(0, 160)
      };
    }
    const firstTrack = Array.isArray(catalog.data?.tracks?.items) ? catalog.data.tracks.items[0] : null;
    if (!firstTrack?.name) {
      return { status: "catalog_empty", oauthReady, apiVerified: true, catalogVerified: false };
    }
    return {
      status: "ok",
      oauthReady,
      apiVerified: true,
      catalogVerified: true,
      sampleTrack: {
        title: String(firstTrack.name).slice(0, 120),
        artist: String(firstTrack.artists?.[0]?.name || "").slice(0, 100)
      }
    };
  } catch (error) {
    return {
      status: "unreachable",
      oauthReady,
      errorType: String(error?.name || "Error").slice(0, 40),
      error: String(error?.message || "unknown").replace(/(?:Bearer|Basic)\\s+[^\\s]+/gi, "[redacted]").slice(0, 120)
    };
  }
}

export async function runIntegrationSmokeTest(env = {}, options = {}) {
  const [telegram, ozon, cinema, kinopoisk, spotify, gemini] = await Promise.all([
    checkTelegram(env),
    checkSerper(env),
    checkTmdb(env),
    checkKinopoisk(env),
    options.skipSpotify === true ? Promise.resolve({ status: "skipped", reason: "deployment_quota_sparing" }) : checkSpotify(env),
    options.skipGemini === true ? Promise.resolve({ status: "skipped", reason: "deployment_quota_sparing" }) : checkGemini(env)
  ]);
  const checks = { telegram, ozon, cinema, kinopoisk, spotify, gemini };
  if (options.forceBing === true) checks.bingFallback = await checkBingFallback();
  if (options.forceAlternativeSearch === true) checks.freeSearchAlternatives = await checkFreeSearchAlternatives(options.alternativeSearchProviders);
  return { ok: true, readOnly: true, checks };
}
