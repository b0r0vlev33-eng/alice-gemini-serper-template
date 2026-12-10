const SEARCH_CONFIG = {
  ozon: {
    origin: "https://www.ozon.ru",
    searchUrl: query => "https://www.ozon.ru/search/?text=" + encodeURIComponent(query),
    pathPattern: /^\\/product\\/[^/]+\\/?$/i
  },
  yandex: {
    origin: "https://market.yandex.ru",
    searchUrl: query => "https://market.yandex.ru/search?text=" + encodeURIComponent(query),
    pathPattern: /^\\/(?:product--[^/]+\\/\\d+|card\\/[^/]+)\\/?$/i
  }
};

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function stripHtml(value) {
  return decodeHtml(String(value || "")
    .replace(/<script\\b[\\s\\S]*?<\\/script>/gi, " ")
    .replace(/<style\\b[\\s\\S]*?<\\/style>/gi, " ")
    .replace(/<[^>]+>/g, " "))
    .replace(/\\s+/g, " ")
    .trim();
}

function classifyPage(html, response, marketplace) {
  const source = String(html || "");
  const host = (() => {
    try { return new URL(response.url || SEARCH_CONFIG[marketplace].origin).hostname; }
    catch { return "unknown"; }
  })();
  if (response.status === 404) return "not_found";
  if (response.status === 403 || /captcha|доступ ограничен|подтвердите, что вы не робот|unusual traffic/i.test(source)) return "blocked";
  if (/passport\\.yandex\\.|sso\\.passport\\.|войти в аккаунт|авторизуйтесь/i.test(host + " " + source.slice(0, 12000))) return "login_required";
  if (!response.ok) return "http_error";
  return "ok";
}

function safeProductLink(raw, baseUrl, marketplace) {
  try {
    const url = new URL(decodeHtml(raw), baseUrl);
    const host = url.hostname.toLowerCase();
    if (marketplace === "ozon") {
      if (!(host === "ozon.ru" || host.endsWith(".ozon.ru")) || !SEARCH_CONFIG.ozon.pathPattern.test(url.pathname)) return "";
      url.hostname = "www.ozon.ru";
    } else {
      if (!(host === "market.yandex.ru" || host.endsWith(".market.yandex.ru")) || !SEARCH_CONFIG.yandex.pathPattern.test(url.pathname)) return "";
      url.hostname = "market.yandex.ru";
    }
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function extractPriceAround(source, index, length) {
  const excerpt = source.slice(Math.max(0, index - 260), Math.min(source.length, index + length + 420));
  const match = excerpt.match(/(?:от\\s*)?(\\d[\\d\\s\\u00a0]{2,})\\s*(?:₽|руб(?:\\.|лей)?)/i);
  if (!match) return "";
  const value = Number(match[1].replace(/[\\s\\u00a0]/g, ""));
  return Number.isSafeInteger(value) && value > 0 && value <= 10000000 ? value : "";
}

export function parseDirectMarketplaceSearch(html, marketplace, response = {}) {
  const source = String(html || "");
  const baseUrl = SEARCH_CONFIG[marketplace]?.origin;
  if (!baseUrl) return { status: "unsupported_marketplace", productCount: 0, products: [] };
  const pageResponse = { status: Number(response.status || 200), ok: response.ok !== false, url: response.url || baseUrl };
  const status = classifyPage(source, pageResponse, marketplace);
  const title = stripHtml(source.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1] || "").slice(0, 180);
  const products = new Map();
  const anchorPattern = /<a\\b([^>]*?)href=["']([^"']+)["']([^>]*)>([\\s\\S]*?)<\\/a>/gi;
  for (const match of source.matchAll(anchorPattern)) {
    const link = safeProductLink(match[2], baseUrl, marketplace);
    if (!link || products.has(link)) continue;
    const attributes = match[1] + " " + match[3];
    const label = attributes.match(/(?:aria-label|title)=["']([^"']+)["']/i)?.[1] || "";
    const productTitle = (stripHtml(match[4]) || stripHtml(label)).slice(0, 180);
    const price = extractPriceAround(source, match.index || 0, match[0].length);
    products.set(link, { title: productTitle, url: link, price });
  }
  const found = [...products.values()].filter(item => item.title);
  return {
    status: status === "ok" && found.length ? "usable_results" : status === "ok" ? "no_product_cards" : status,
    transportStatus: response.ok === false ? "error" : "ok",
    httpStatus: pageResponse.status,
    finalUrlHost: pageResponse.url ? (() => { try { return new URL(pageResponse.url).hostname; } catch { return "unknown"; } })() : baseUrl,
    pageTitle: title,
    htmlLength: source.length,
    productCount: found.length,
    products: found.slice(0, 5)
  };
}

async function probeMarketplace(marketplace, query, fetchImpl) {
  const config = SEARCH_CONFIG[marketplace];
  const url = config.searchUrl(query);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
        "User-Agent": "Mozilla/5.0 (compatible; PersonalAssistant/1.0)"
      },
      signal: AbortSignal.timeout(9000)
    });
    const html = await response.text();
    return { marketplace, searchUrl: url, ...parseDirectMarketplaceSearch(html, marketplace, {
      status: response.status, ok: response.ok, url: response.url || url
    }) };
  } catch (error) {
    return {
      marketplace,
      searchUrl: url,
      status: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable",
      transportStatus: "error",
      httpStatus: 0,
      productCount: 0,
      products: []
    };
  }
}

export async function inspectDirectMarketplaceCatalogs(query, fetchImpl = fetch) {
  const cleanQuery = String(query || "").trim().slice(0, 120);
  if (!cleanQuery) return { ok: false, error: "empty_query", query: "", results: [] };
  const results = await Promise.all([
    probeMarketplace("ozon", cleanQuery, fetchImpl),
    probeMarketplace("yandex", cleanQuery, fetchImpl)
  ]);
  return {
    ok: true,
    readOnly: true,
    query: cleanQuery,
    results,
    usableMarketplaceCount: results.filter(item => item.status === "usable_results").length
  };
}
