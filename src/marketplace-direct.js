const WILDBERRIES_SEARCH = "https://search.wb.ru/exactmatch/ru/common/v18/search";

const SEARCH_CONFIG = {
  ozon: {
    origin: "https://www.ozon.ru",
    url: query => "https://www.ozon.ru/search/?text=" + encodeURIComponent(query),
    path: /^\/product\/[^/]+\/?$/i
  },
  yandex: {
    origin: "https://market.yandex.ru",
    url: query => "https://market.yandex.ru/search?text=" + encodeURIComponent(query),
    path: /^\/(?:product--[^/]+\/\d+|card\/[^/]+)\/?$/i
  }
};

function clean(value) {
  return String(value || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}
function tokens(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) || [];
}
function normalizeLink(raw, marketplace) {
  try {
    const config = SEARCH_CONFIG[marketplace];
    const url = new URL(raw, config.origin);
    if (url.hostname !== new URL(config.origin).hostname || !config.path.test(url.pathname)) return "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return ""; }
}
function parsePrice(value) {
  const match = String(value || "").match(/(\d[\d\s\u00a0]{0,12})\s*(?:₽|руб(?:\.|лей)?)/i);
  if (!match) return null;
  const amount = Number(match[1].replace(/[\s\u00a0]/g, ""));
  return Number.isFinite(amount) && amount >= 1 && amount <= 10000000 ? amount : null;
}

export function parseDirectMarketplaceSearch(html, marketplace, query, httpStatus = 200) {
  if (!SEARCH_CONFIG[marketplace]) return { ok: false, status: "unsupported_marketplace", itemCount: 0, items: [] };
  const source = String(html || "");
  const challengeDetected = /captcha|smartcaptcha|showcaptcha|проверка браузера|доступ ограничен|подтвердите, что вы не робот/i.test(source);
  if (httpStatus === 403 || httpStatus === 429 || challengeDetected) {
    return { ok: false, status: "blocked", httpStatus, itemCount: 0, items: [] };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { ok: false, status: "unavailable", httpStatus, itemCount: 0, items: [] };
  }
  const queryTokens = tokens(query).filter(token => token.length > 1);
  const requiredModelTokens = new Set();
  for (let index = 0; index < queryTokens.length; index += 1) {
    if (!/\d/.test(queryTokens[index])) continue;
    requiredModelTokens.add(queryTokens[index]);
    const previous = queryTokens[index - 1] || "";
    const next = queryTokens[index + 1] || "";
    if (/^[a-z]{1,3}$/i.test(previous)) requiredModelTokens.add(previous);
    if (/^[a-z]{1,4}$/i.test(next)) requiredModelTokens.add(next);
  }
  const results = new Map();
  const anchorPattern = /<a\b([^>]*?)href=["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of source.matchAll(anchorPattern)) {
    const link = normalizeLink(match[2], marketplace);
    if (!link) continue;
    const attrs = match[1] + " " + match[3];
    const title = clean(match[4]) || clean(attrs.match(/(?:title|aria-label)=["']([^"']+)["']/i)?.[1]);
    if (!title) continue;
    const titleTokens = new Set(tokens(title));
    if ([...requiredModelTokens].some(token => !titleTokens.has(token))) continue;
    const score = queryTokens.reduce((sum, token) => sum + (titleTokens.has(token) ? 2 : 0), 0);
    if (queryTokens.length && score === 0) continue;
    // Only trust a price contained in the same anchor/card markup. A nearby price may belong to another product.
    const item = { title: title.slice(0, 180), link, price: parsePrice(match[0]) };
    const previous = results.get(link);
    if (!previous || (previous.price == null && item.price != null)) results.set(link, item);
  }
  const items = [...results.values()].slice(0, 10);
  return {
    ok: items.length > 0,
    status: items.length > 0 ? "usable_results" : "no_relevant_results",
    httpStatus,
    itemCount: items.length,
    items
  };
}


function normalizeWildberriesPayload(payload, query) {
  const products = Array.isArray(payload?.products) ? payload.products :
    Array.isArray(payload?.data?.products) ? payload.data.products : [];
  const queryTokens = tokens(query).filter(token => token.length > 1);
  const requiredModelTokens = new Set();
  for (let index = 0; index < queryTokens.length; index += 1) {
    if (!/\d/.test(queryTokens[index])) continue;
    requiredModelTokens.add(queryTokens[index]);
    if (/^[a-z]{1,3}$/i.test(queryTokens[index - 1] || "")) requiredModelTokens.add(queryTokens[index - 1]);
    if (/^[a-z]{1,4}$/i.test(queryTokens[index + 1] || "")) requiredModelTokens.add(queryTokens[index + 1]);
  }
  const modelPrefix = String(query || "").match(/\b([a-z]{1,3})-(?=\d)/i)?.[1]?.toLocaleLowerCase("en");
  if (modelPrefix) requiredModelTokens.add(modelPrefix);
  const items = products.map(product => {
    const id = Number(product?.id ?? product?.root ?? product?.nmId);
    const title = [product?.brand, product?.name].filter(Boolean).join(" ").trim();
    if (!Number.isSafeInteger(id) || id <= 0 || !title) return null;
    const titleTokens = new Set(tokens(title));
    if ([...requiredModelTokens].some(token => !titleTokens.has(token))) return null;
    const sizeWithPrice = (Array.isArray(product?.sizes) ? product.sizes : [])
      .find(size => Number(size?.price?.product ?? size?.price?.sale ?? size?.price?.total ?? 0) > 0);
    const sizePrice = sizeWithPrice?.price?.product ?? sizeWithPrice?.price?.sale ?? sizeWithPrice?.price?.total ?? null;
    const sizeBasicPrice = sizeWithPrice?.price?.basic ?? sizeWithPrice?.price?.original ?? null;
    const rawPrice = [product?.salePriceU, sizePrice, product?.priceU]
      .map(Number).find(value => Number.isFinite(value) && value > 0) || 0;
    const rawOriginalPrice = [product?.priceU, sizeBasicPrice]
      .map(Number).find(value => Number.isFinite(value) && value > rawPrice) || 0;
    const price = rawPrice > 0 ? Math.round(rawPrice / 100) : null;
    const originalPrice = rawOriginalPrice > rawPrice ? Math.round(rawOriginalPrice / 100) : null;
    const rating = Number(product?.reviewRating ?? product?.rating ?? 0);
    const feedbacks = Number(product?.feedbacks ?? product?.feedbackCount ?? 0);
    // A one-review score is too volatile to present as a meaningful product rating.
    const verifiedRating = Number.isFinite(rating) && rating > 0 &&
      Number.isFinite(feedbacks) && feedbacks >= 10 ? rating : null;
    return {
      title: title.slice(0, 180),
      link: "https://www.wildberries.ru/catalog/" + id + "/detail.aspx",
      price,
      originalPrice,
      rating: verifiedRating,
      reviewCount: Number.isFinite(feedbacks) && feedbacks >= 0 ? feedbacks : null,
      marketplace: "wildberries"
    };
  }).filter(Boolean).slice(0, 10);
  return {
    ok: items.length > 0,
    status: items.length ? "usable_results" : "no_relevant_results",
    itemCount: items.length,
    items
  };
}

export async function searchDirectMarketplace(marketplace, query, fetchImpl = fetch) { 
  const config = SEARCH_CONFIG[marketplace];
  const cleanQuery = String(query || "").trim().slice(0, 160);
  if ((!config && marketplace !== "wildberries") || !cleanQuery) return { ok: false, status: "invalid_request", itemCount: 0, items: [] };

  if (marketplace === "wildberries") {
    const url = new URL(WILDBERRIES_SEARCH);
    url.searchParams.set("appType", "1");
    url.searchParams.set("curr", "rub");
    url.searchParams.set("dest", "-1257786");
    url.searchParams.set("lang", "ru");
    url.searchParams.set("page", "1");
    url.searchParams.set("query", cleanQuery);
    url.searchParams.set("resultset", "catalog");
    url.searchParams.set("sort", "popular");
    url.searchParams.set("spp", "30");
    try {
      const response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Accept-Language": "ru-RU,ru;q=0.9",
          "User-Agent": "Mozilla/5.0",
          Referer: "https://www.wildberries.ru/"
        },
        signal: AbortSignal.timeout(7000)
      });
      const payload = await response.json().catch(() => ({}));
      const parsed = response.ok ? normalizeWildberriesPayload(payload, cleanQuery) : {
        ok: false,
        status: response.status === 403 || response.status === 429 ? "blocked" : "unavailable",
        itemCount: 0,
        items: []
      };
      return {
        ...parsed,
        marketplace,
        query: cleanQuery,
        httpStatus: response.status,
        finalHost: (() => { try { return new URL(response.url || url).hostname; } catch { return "unknown"; } })()
      };
    } catch (error) {
      return {
        ok: false,
        status: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable",
        marketplace,
        query: cleanQuery,
        itemCount: 0,
        items: []
      };
    }
  }

  const url = config.url(cleanQuery);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(7000)
    });
    const html = await response.text();
    const parsed = parseDirectMarketplaceSearch(html, marketplace, cleanQuery, response.status);
    return {
      ...parsed,
      marketplace,
      query: cleanQuery,
      finalHost: (() => { try { return new URL(response.url || url).hostname; } catch { return "unknown"; } })(),
      contentType: response.headers?.get?.("content-type") || ""
    };
  } catch (error) {
    return {
      ok: false,
      status: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable",
      marketplace,
      query: cleanQuery,
      itemCount: 0,
      items: []
    };
  }
}
