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

export async function inspectKinopoiskPublicProfile(userId, fetchImpl = fetch) {
  const id = String(userId || "").trim();
  if (!/^\d{1,12}$/.test(id)) {
    return { ok: false, userId: "", status: "invalid_user_id", httpStatus: 0, itemCount: 0, sampleTitles: [] };
  }
  const url = KINOPOISK_PROFILE_ORIGIN + "/user/" + id + "/votes/list/ord/date/page/1/";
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
    return {
      ...parseKinopoiskProfilePage(html, id, response.status),
      finalUrlHost: (() => { try { return new URL(response.url || url).hostname; } catch { return "unknown"; } })(),
      contentType: response.headers?.get?.("content-type") || ""
    };
  } catch (error) {
    return {
      ok: false,
      userId: id,
      status: error?.name === "AbortError" ? "timeout" : "unreachable",
      httpStatus: 0,
      itemCount: 0,
      sampleTitles: []
    };
  } finally {
    clearTimeout(timer);
  }
}
