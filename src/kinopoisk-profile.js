// Read-only public-page probe; no account cookies or credentials are requested.
const KINOPOISK_PROFILE_ORIGIN = "https://www.kinopoisk.ru";

function decodeHtml(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function stripHtml(value) {
  return decodeHtml(String(value || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseKinopoiskProfilePage(html, userId, httpStatus = 200) {
  const source = String(html || "");
  const title = stripHtml(source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").slice(0, 160);
  const items = new Map();
  const linkPattern = /<a\b[^>]*href=["'](?:https?:\/\/(?:www\.)?kinopoisk\.ru)?\/(film|series)\/(\d+)\/?(?:[?#][^"']*)?["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of source.matchAll(linkPattern)) {
    const id = match[2];
    const itemTitle = stripHtml(match[3]).slice(0, 180);
    if (!itemTitle || items.has(id)) continue;
    items.set(id, { id, type: match[1].toLowerCase(), title: itemTitle });
  }
  const challengeDetected = /smartcaptcha|showcaptcha|captcha-delivery|проверка браузера|доступ ограничен|подтвердите, что вы не робот/i.test(source);
  const authenticationRequired = /passport\.yandex\.(?:ru|com)|войти в яндекс|авторизуйтесь|войдите в аккаунт/i.test(source);
  const hasListContainer = /profileFilmsList|profileFilms|profile-films|user-votes|votes-list/i.test(source);
  const itemsFound = [...items.values()];
  let status = "no_public_list";
  if (httpStatus === 404) status = "not_found";
  else if (challengeDetected) status = "blocked";
  else if (authenticationRequired) status = "login_required";
  else if (httpStatus < 200 || httpStatus >= 300) status = "unavailable";
  else if (itemsFound.length) status = "ok";
  return {
    ok: status === "ok",
    userId: String(userId),
    status,
    httpStatus,
    pageTitle: title,
    hasListContainer,
    itemCount: itemsFound.length,
    sampleTitles: itemsFound.slice(0, 5).map(item => item.title)
  };
}


async function inspectKinopoiskVotesApi(userId, apiToken, fetchImpl) {
  const url = "https://kinopoiskapiunofficial.tech/api/v1/kp_users/" + encodeURIComponent(userId) + "/votes?page=1";
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-API-KEY": String(apiToken)
      },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) {
      const status = response.status === 401 ? "token_rejected" :
        response.status === 402 ? "quota_exhausted" :
        response.status === 403 ? "account_inactive" :
        response.status === 429 ? "rate_limited" :
        response.status === 404 ? "user_not_found" : "api_unavailable";
      return { status, httpStatus: response.status, itemCount: 0, totalVotes: 0, totalPages: 0, sampleTitles: [] };
    }
    const payload = await response.json();
    const items = Array.isArray(payload?.items) ? payload.items : [];
    return {
      status: items.length ? "ok" : "empty",
      httpStatus: response.status,
      itemCount: items.length,
      totalVotes: Number.isFinite(Number(payload?.total)) ? Number(payload.total) : items.length,
      totalPages: Number.isFinite(Number(payload?.totalPages)) ? Number(payload.totalPages) : 1,
      maxImportableVotes: Math.min(1500, Number.isFinite(Number(payload?.total)) ? Number(payload.total) : items.length),
      sampleTitles: items.slice(0, 5).map(item => String(item?.nameRu || item?.nameEn || item?.nameOriginal || "").trim()).filter(Boolean),
      sampleRatings: items.slice(0, 5).map(item => ({
        title: String(item?.nameRu || item?.nameEn || item?.nameOriginal || "").trim(),
        userRating: Number.isFinite(Number(item?.userRating)) ? Number(item.userRating) : null,
        kinopoiskId: Number.isFinite(Number(item?.kinopoiskId)) ? Number(item.kinopoiskId) : null
      })).filter(item => item.title)
    };
  } catch (error) {
    return {
      status: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable",
      httpStatus: 0,
      itemCount: 0,
      totalVotes: 0,
      totalPages: 0,
      sampleTitles: []
    };
  }
}

export async function inspectKinopoiskPublicProfile(userId, fetchImpl = fetch, apiToken = "") {
  const id = String(userId || "").trim();
  if (!/^\d{1,12}$/.test(id)) {
    return { ok: false, userId: "", status: "invalid_user_id", httpStatus: 0, itemCount: 0, sampleTitles: [] };
  }
  const apiResult = apiToken ? await inspectKinopoiskVotesApi(id, apiToken, fetchImpl) : null;
  if (apiResult?.status === "ok") {
    return {
      ok: true,
      userId: id,
      status: "api_ok",
      source: "kinopoisk_unofficial_api",
      httpStatus: apiResult.httpStatus,
      itemCount: apiResult.itemCount,
      totalVotes: apiResult.totalVotes,
      totalPages: apiResult.totalPages,
      maxImportableVotes: apiResult.maxImportableVotes,
      sampleTitles: apiResult.sampleTitles,
      sampleRatings: apiResult.sampleRatings,
      apiStatus: apiResult.status
    };
  }
  const paths = [
    "/user/" + id + "/",
    "/user/" + id + "/votes/list/ord/date/page/1/"
  ];
  const results = [];
  for (const path of paths) {
    const url = KINOPOISK_PROFILE_ORIGIN + path;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "follow",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
        },
        signal: controller.signal
      });
      const html = await response.text();
      const parsed = parseKinopoiskProfilePage(html, id, response.status);
      results.push({
        ...parsed,
        pathType: path.includes("/votes/") ? "votes" : "profile",
        finalUrlHost: (() => { try { return new URL(response.url || url).hostname; } catch { return "unknown"; } })(),
        contentType: response.headers?.get?.("content-type") || ""
      });
      if (parsed.ok) break;
    } catch (error) {
      results.push({
        ok: false,
        userId: id,
        status: error?.name === "AbortError" ? "timeout" : "unreachable",
        httpStatus: 0,
        itemCount: 0,
        sampleTitles: [],
        pathType: path.includes("/votes/") ? "votes" : "profile"
      });
    } finally {
      clearTimeout(timer);
    }
  }
  const successful = results.find(item => item.ok);
  const preferred = successful || results.find(item => item.status === "blocked") ||
    results.find(item => item.status === "login_required") ||
    results.find(item => item.status === "unavailable") ||
    results.find(item => item.status === "timeout" || item.status === "unreachable") ||
    results[0];
  const mergedTitles = [...new Set(results.flatMap(item => item.sampleTitles || []))].slice(0, 5);
  return {
    ...preferred,
    ok: Boolean(successful),
    status: successful ? "ok" : preferred?.status || "unavailable",
    itemCount: results.reduce((sum, item) => sum + (item.itemCount || 0), 0),
    sampleTitles: mergedTitles,
    profilePageStatus: results.find(item => item.pathType === "profile")?.status || "not_checked",
    votesPageStatus: results.find(item => item.pathType === "votes")?.status || "not_checked",
    pagesChecked: results.length,
    apiStatus: apiResult?.status || "not_configured",
    apiHttpStatus: apiResult?.httpStatus || 0,
    apiItemCount: apiResult?.itemCount || 0
  };
}
