import { searchWebResults } from "./search-provider.js";
import { getJson, putJson } from "./d1-store.js";
import { searchDirectMarketplace } from "./marketplace-direct.js";

const MAX_RESULTS = 5;

function cleanText(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}
function tokenize(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) || [];
}
function safeProductUrl(value, marketplace) {
  try {
    const url = new URL(String(value || ""));
    const host = url.hostname.toLowerCase();
    if (marketplace === "ozon") {
      if (!(host === "ozon.ru" || host.endsWith(".ozon.ru"))) return "";
      const productPath = url.pathname.match(/^\/product\/([^/]+)(?:\/reviews\/?)?\/?$/i);
      if (!productPath) return "";
      url.pathname = "/product/" + productPath[1] + "/";
      url.hostname = "www.ozon.ru";
    } else {
      if (!(host === "market.yandex.ru" || host.endsWith(".market.yandex.ru"))) return "";
      if (!/^\/product--[^/]+\/\d+\/?$/i.test(url.pathname) && !/^\/card\/[^/]+\/?$/i.test(url.pathname)) return "";
      url.hostname = "market.yandex.ru";
    }
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return ""; }
}

export function extractStructuredProductPrice(html) {
  const source = String(html || "");
  const parseValue = value => {
    const raw = String(value ?? "").replace(/[^\d.,]/g, "");
    if (!raw) return null;
    let normalized = raw;
    if (/[.,]\d{2}$/.test(raw)) {
      normalized = raw.replace(/[.,](?=\d{3}(?:[.,]|$))/g, "").replace(",", ".");
    } else {
      normalized = raw.replace(/[.,]/g, "");
    }
    const price = Math.round(Number(normalized));
    return Number.isFinite(price) && price >= 1 && price <= 10000000 ? price : null;
  };
  const metaTags = source.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    if (!/(?:itemprop|property)=["'](?:price|product:price:amount)["']/i.test(tag)) continue;
    const content = tag.match(/content=["']([^"']+)["']/i)?.[1];
    const price = parseValue(content);
    if (price != null) return price;
  }
  const scripts = [...source.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const script of scripts) {
    try {
      const parsed = JSON.parse(script[1]);
      const pending = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== "object") continue;
        const offers = Array.isArray(value.offers) ? value.offers : value.offers ? [value.offers] : [];
        const prices = offers
          .filter(offer => !offer.priceCurrency || String(offer.priceCurrency).toUpperCase() === "RUB")
          .map(offer => parseValue(offer.price ?? offer.lowPrice))
          .filter(price => price != null);
        if (prices.length) return Math.min(...prices);
        pending.push(...Object.values(value));
      }
    } catch { /* ignore malformed JSON-LD */ }
  }
  return null;
}

async function fetchMarketplacePagePrice(url, timeoutMs = 4500) {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/html",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; PersonalAssistant/1.0)"
      },
      signal: AbortSignal.timeout(Math.max(100, Math.min(4500, Number(timeoutMs) || 4500)))
    });
    if (!response.ok) return null;
    const html = await response.text();
    return extractStructuredProductPrice(html);
  } catch {
    return null;
  }
}

function extractPrices(text) {
  const source = String(text || "");
  const matches = [...source.matchAll(/(\d[\d\s\u00a0]{0,12})\s*(?:₽|руб(?:\.|лей)?)/gi)];
  const values = matches.map(match => ({
    value: Number(match[1].replace(/[\s\u00a0]/g, "")),
    index: match.index || 0,
    length: match[0].length
  })).filter(item => Number.isFinite(item.value) && item.value > 0);
  const cardPrice = values.find(item => {
    const before = source.slice(Math.max(0, item.index - 42), item.index);
    const after = source.slice(item.index + item.length, Math.min(source.length, item.index + item.length + 32));
    return /(?:зел[её]н(?:ая|ую)\s+цен|по\s+(?:ozon\s+)?карт[еыу]|при\s+оплате\s+(?:ozon\s+)?карт|яндекс\s*пэй|yandex\s*pay|ozon\s*карт)[^\d]{0,18}$/i.test(before) ||
      /^\s*(?:по\s+(?:ozon\s+)?карт[еыу]|при\s+оплате\s+(?:ozon\s+)?карт|яндекс\s*пэй|yandex\s*pay|ozon\s*карт)/i.test(after);
  });
  return { price: values[0]?.value || null, cardPrice: cardPrice?.value || null };
}
function requiredModelTokens(query) {
  const tokens = tokenize(query).filter(token => token.length > 1);
  const required = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    if (!/\d/.test(tokens[index])) continue;
    required.add(tokens[index]);
    const previous = tokens[index - 1] || "";
    const next = tokens[index + 1] || "";
    // Short model-family prefixes distinguish variants such as Sony WH- vs WF-1000XM5.
    if (/^[a-z]{1,3}$/i.test(previous)) required.add(previous);
    // Short suffixes distinguish named variants such as Q8 Max or iPhone Pro.
    if (/^[a-z]{1,4}$/i.test(next)) required.add(next);
  }
  return [...required];
}
function matchesRequestedModel(query, title) {
  const required = requiredModelTokens(query);
  if (!required.length) return true;
  const titleTokens = new Set(tokenize(title));
  return required.every(token => titleTokens.has(token));
}
function relevance(query, title, snippet) {
  const q = new Set(tokenize(query).filter(token => token.length > 1));
  const titleTokens = new Set(tokenize(title));
  const snippetTokens = new Set(tokenize(snippet));
  let score = 0;
  for (const token of q) {
    if (titleTokens.has(token)) score += 4;
    else if (snippetTokens.has(token)) score += 1;
  }
  return score;
}
export function parseMarketplaceResults(query, organic, marketplace) {
  const products = new Map();
  for (const item of Array.isArray(organic) ? organic : []) {
    const link = safeProductUrl(item.link, marketplace);
    const title = cleanText(item.title);
    if (!link || !title) continue;
    const snippet = cleanText(item.snippet);
    // Never present a different model family as a match just because it shares a suffix.
    if (!matchesRequestedModel(query, title)) continue;
    const score = relevance(query, title, snippet);
    if (score === 0) continue;
    const prices = extractPrices(title + " " + snippet);
    const candidate = {
      marketplace, title, snippet, link, score,
      price: prices.price,
      priceSource: prices.price ? "search_snippet" : "",
      cardPrice: prices.cardPrice,
      rating: (title + " " + snippet).match(/(?:рейтинг\s*)?([0-5][,.]\d)\s*(?:из\s*5|\/\s*5|⭐)/i)?.[1]?.replace(",", ".") || ""
    };
    const previous = products.get(link);
    if (!previous || candidate.score > previous.score || (!previous.price && candidate.price)) products.set(link, candidate);
  }
  return [...products.values()].sort((a, b) => b.score - a.score || (a.price || Infinity) - (b.price || Infinity)).slice(0, MAX_RESULTS);
}
export function extractCompareQuery(value) {
  return String(value || "").trim()
    .replace(/^\/(?:compare|сравнить)(?:@\w+)?\s*/i, "")
    .replace(/^(?:сравни\s+(?:цены|товары|маркетплейсы|стоимость)|где\s+дешевле|сравнить\s+(?:цены|товары)|найди\s+(?:самую\s+низкую\s+цену|дешевле))\s*/iu, "")
    .replace(/^товар(?:а|ов)?\s+/iu, "")
    .replace(/^на\s+/iu, "")
    .trim().slice(0, 180);
}
export function isMarketplaceCompareIntent(value) {
  const text = String(value || "").trim();
  return /^\/(?:compare|сравнить)(?:\s|$)/i.test(text) ||
    /^(?:сравни\s+(?:цены|товары|маркетплейсы|стоимость)|где\s+дешевле|сравнить\s+(?:цены|товары)|найди\s+(?:самую\s+низкую\s+цену|дешевле))(?:[\s:,-]|$)/iu.test(text);
}
async function serperSearch(query, apiKey, timeoutMs = 7000) {
  return searchWebResults(query, apiKey, { gl: "ru", hl: "ru", num: 10, timeoutMs });
}
function money(value) {
  return value == null ? "" : new Intl.NumberFormat("ru-RU").format(value) + " ₽";
}
function formatMarketplace(item, name) {
  const cardLabel = name === "Ozon" ? "Цена по Ozon Карте" : "Цена при оплате Яндекс Пэй";
  const card = item.cardPrice ? cardLabel + ": " + money(item.cardPrice) : "Спеццена по карте не подтверждена в сниппете";
  const regular = item.price ? (item.priceSource === "product_page" ? "Цена на странице товара: " : "Цена в выдаче: ") + money(item.price) : "Цена не извлечена";
  return "<b>" + name + ":</b> " + escapeHtml(item.title) + "\n" +
    regular + "\n" + card + "\n<a href=\"" + escapeHtml(item.link) + "\">Открыть товар</a>";
}
export async function compareMarketplacePrices(query, env = {}, coupons = [], timeoutMs = 7000) {
  const cleanQuery = String(query || "").trim().slice(0, 180);
  const startedAt = Date.now();
  const remainingMs = () => Math.max(100, Math.min(7000, Number(timeoutMs) - (Date.now() - startedAt)));
  if (!cleanQuery) return "Что сравнить? Напиши точную модель или название товара. Например: «Sony WH-1000XM5» или «робот-пылесос Roborock Q8 Max».";
  let ozonData = null, marketData = null;
  let ozonError = "", marketError = "";
  const errorReason = error => {
    const message = String(error?.message || "");
    const status = message.match(/HTTP (\d{3})/)?.[1];
    const marker = status ? "HTTP " + status : "";
    const detail = marker ? message.slice(message.indexOf(marker) + marker.length).replace(/^:\s*/, "").slice(0, 80) : "";
    return status ? "HTTP " + status + (detail ? ": " + detail : "") :
      error?.name === "TimeoutError" || error?.name === "AbortError" ? "тайм-аут" : "ошибка сети";
  };
  const initialResults = await Promise.allSettled([
    serperSearch("site:ozon.ru/product " + cleanQuery + " цена Ozon Карта", env.SERPER_API_KEY, remainingMs()),
    serperSearch("site:market.yandex.ru/product-- " + cleanQuery + " цена Яндекс Пэй зеленая цена", env.SERPER_API_KEY, remainingMs())
  ]);
  if (initialResults[0].status === "fulfilled") ozonData = initialResults[0].value;
  else ozonError = errorReason(initialResults[0].reason);
  if (initialResults[1].status === "fulfilled") marketData = initialResults[1].value;
  else marketError = errorReason(initialResults[1].reason);

  let ozon = parseMarketplaceResults(cleanQuery, ozonData?.organic, "ozon");
  let market = parseMarketplaceResults(cleanQuery, marketData?.organic, "yandex");
  // A narrow site: query can miss product pages that Google indexes under alternate paths.
  // Spend extra searches only for a marketplace whose first pass returned no valid cards.
  const mergeProducts = (current, incoming) => {
    const merged = new Map(current.map(item => [item.link, item]));
    for (const item of incoming) {
      const previous = merged.get(item.link);
      if (!previous || (!previous.price && item.price) || (!previous.cardPrice && item.cardPrice) || item.score > previous.score) {
        merged.set(item.link, item);
      }
    }
    return [...merged.values()].sort((a, b) => b.score - a.score || (a.price || Infinity) - (b.price || Infinity)).slice(0, MAX_RESULTS);
  };
  if (remainingMs() > 350 && (!ozon.length || !market.length || !ozon.some(item => item.price) || !market.some(item => item.price))) {
    const fallbackQueries = [];
    if ((!ozon.length || !ozon.some(item => item.price)) && ozonData) {
      fallbackQueries.push(["ozon", "ozon.ru " + cleanQuery + " цена купить"]);
    }
    if ((!market.length || !market.some(item => item.price)) && marketData) {
      fallbackQueries.push(["yandex", "market.yandex.ru " + cleanQuery + " цена купить"]);
    }
    const fallbackResults = await Promise.allSettled(fallbackQueries.map(([, searchQuery]) =>
      serperSearch(searchQuery, env.SERPER_API_KEY, remainingMs())
    ));
    for (let i = 0; i < fallbackResults.length; i += 1) {
      const marketplace = fallbackQueries[i][0];
      const result = fallbackResults[i];
      if (result.status === "rejected") {
        if (marketplace === "ozon") ozonError = errorReason(result.reason);
        else marketError = errorReason(result.reason);
        continue;
      }
      const parsed = parseMarketplaceResults(cleanQuery, result.value?.organic, marketplace);
      if (marketplace === "ozon" && parsed.length) {
        ozon = mergeProducts(ozon, parsed);
        ozonError = "";
      }
      if (marketplace === "yandex" && parsed.length) {
        market = mergeProducts(market, parsed);
        marketError = "";
      }
    }
  }
  if (!ozon.length && !market.length) {
    let wildberries = null;
    try {
      const wbTimeout = Math.max(250, Math.min(3500, Number(timeoutMs) || 3500));
      wildberries = await searchDirectMarketplace("wildberries", cleanQuery, (url, options = {}) =>
        fetch(url, { ...options, signal: AbortSignal.timeout(wbTimeout) })
      );
    } catch { wildberries = null; }
    const pricedWildberriesItems = (Array.isArray(wildberries?.items) ? wildberries.items : [])
      .filter(item => Number.isFinite(Number(item.price)) && Number(item.price) > 0)
      .sort((a, b) => Number(a.price) - Number(b.price));
    if (wildberries?.ok && pricedWildberriesItems.length) {
      const wbItems = pricedWildberriesItems.slice(0, 3).map(item =>
        "• <b>" + escapeHtml(item.title) + "</b>" +
        "\nЦена: " + money(item.price) +
        (item.rating != null ? " · рейтинг " + escapeHtml(item.rating) : "") +
        (item.reviewCount ? " · отзывов " + new Intl.NumberFormat("ru-RU").format(item.reviewCount) : "") +
        '\n<a href="' + escapeHtml(item.link) + '">Открыть на Wildberries</a>'
      ).join("\n\n");
      const savedCoupons = (Array.isArray(coupons) ? coupons : []).slice(0, 10);
      const wbCouponNote = savedCoupons.length
        ? "\n\n<b>Сохранённые промокоды (не учтены в цене Wildberries):</b>\n" +
          savedCoupons.map(item =>
            "• <b>" + escapeHtml(item.code) + "</b>" +
            (item.merchant ? " · " + escapeHtml(item.merchant) : " · площадка не указана") +
            (item.expiresAt ? " · " + (item.expiryInferred ? "ориентировочно до " : "до ") + new Date(item.expiresAt).toLocaleDateString("ru-RU") : "") +
            (item.source ? " · " + escapeHtml(item.source) : "") +
            (item.sourceUrl ? ' · <a href="' + escapeHtml(item.sourceUrl) + '">пост</a>' : "")
          ).join("\n") +
          "\nПромокоды не применены и не вычтены из цен: проверь условия отдельно."
        : "";
      return "<b>Ozon и Яндекс Маркет не вернули подтверждённые карточки.</b> Победителя между ними не определяю.\n\n" +
        "<b>Альтернативные варианты на Wildberries:</b>\n" + wbItems + wbCouponNote +
        "\n\nЭто отдельная площадка, а не сравнение цен с Ozon/Яндекс Маркет. Прямой поиск: " +
        '<a href="https://www.ozon.ru/search/?text=' + encodeURIComponent(cleanQuery) + '">Ozon</a> · ' +
        '<a href="https://market.yandex.ru/search?text=' + encodeURIComponent(cleanQuery) + '">Яндекс Маркет</a>';
    }
    if (!env.SERPER_API_KEY) {
      return "Не удалось подтвердить карточки в бесплатной резервной выдаче. SERPER_API_KEY не настроен. Открой прямую выдачу: " +
        '<a href="https://www.ozon.ru/search/?text=' + encodeURIComponent(cleanQuery) + '">Ozon</a> · ' +
        '<a href="https://market.yandex.ru/search?text=' + encodeURIComponent(cleanQuery) + '">Яндекс Маркет</a>';
    }
    const reasons = [
      "Ozon: " + (ozonError || "карточки не найдены"),
      "Яндекс Маркет: " + (marketError || "карточки не найдены")
    ].join("; ");
    return "Не удалось получить подтверждённые карточки (" + escapeHtml(reasons) + "). Попробуй позже или открой поиск: " +
      '<a href="https://www.ozon.ru/search/?text=' + encodeURIComponent(cleanQuery) + '">Ozon</a> · ' +
      '<a href="https://market.yandex.ru/search?text=' + encodeURIComponent(cleanQuery) + '">Яндекс Маркет</a>';
  }
  const best = list => list.slice().sort((a, b) =>
    (a.cardPrice || a.price || Infinity) - (b.cardPrice || b.price || Infinity)
  )[0];
  let ozonBest = best(ozon);
  let marketBest = best(market);
  const [ozonPagePrice, marketPagePrice] = await Promise.all([
    ozonBest && !ozonBest.price ? fetchMarketplacePagePrice(ozonBest.link) : Promise.resolve(null),
    marketBest && !marketBest.price ? fetchMarketplacePagePrice(marketBest.link) : Promise.resolve(null)
  ]);
  if (ozonPagePrice != null) ozonBest = { ...ozonBest, price: ozonPagePrice, priceSource: "product_page" };
  if (marketPagePrice != null) marketBest = { ...marketBest, price: marketPagePrice, priceSource: "product_page" };
  const queryTokens = tokenize(cleanQuery).filter(token => token.length > 1);
  const modelTokens = queryTokens.filter(token => /\d/.test(token));
  const titleTokens = item => new Set(tokenize(item.title));
  const coversRequestedModel = item => {
    const tokens = titleTokens(item);
    const required = modelTokens.length ? modelTokens : queryTokens.slice(0, Math.min(3, queryTokens.length));
    return required.length > 0 && required.every(token => tokens.has(token));
  };
  const sameModel = Boolean(ozonBest && marketBest &&
    coversRequestedModel(ozonBest) && coversRequestedModel(marketBest));
  const compareCardPrices = sameModel && ozonBest?.cardPrice != null && marketBest?.cardPrice != null;
  const ozonFinal = sameModel ? ((compareCardPrices ? ozonBest?.cardPrice : ozonBest?.price) ?? null) : null;
  const marketFinal = sameModel ? ((compareCardPrices ? marketBest?.cardPrice : marketBest?.price) ?? null) : null;
  const priceBasis = compareCardPrices ? "по специальным ценам карт" : "по обычным ценам из выдачи";
  let conclusion = sameModel
    ? "Не удалось честно определить победителя: не хватает подтверждённых цен."
    : (!ozonBest || !marketBest)
      ? "Нет подтверждённой карточки на одной из площадок: " +
        (!ozonBest ? "Ozon (" + (ozonError || "карточки не найдены") + ")" : "") +
        (!ozonBest && !marketBest ? "; " : "") +
        (!marketBest ? "Яндекс Маркет (" + (marketError || "карточки не найдены") + ")" : "") +
        ". Победителя не определяю."
      : "Не сравниваю цены как равнозначные: поисковая выдача не подтвердила одну и ту же модель/модификацию на обеих площадках. Проверь объём памяти, цвет, комплектацию и продавца по ссылкам.";
  if (sameModel && ozonFinal != null && marketFinal != null) {
    const delta = Math.abs(ozonFinal - marketFinal);
    const ratio = Math.max(ozonFinal, marketFinal) / Math.max(1, Math.min(ozonFinal, marketFinal));
    const winner = ozonFinal < marketFinal ? "Ozon" : marketFinal < ozonFinal ? "Яндекс Маркет" : "одинаковая цена";
    conclusion = ratio >= 2.5
      ? "Не объявляю победителя: разница цен больше чем в 2,5 раза выглядит аномальной для одной модели. Проверь продавца, подлинность, комплект и точную модификацию по карточкам."
      : winner === "одинаковая цена"
        ? "По найденным ценам " + priceBasis + " паритет: " + money(ozonFinal) + "."
        : "Предварительно выгоднее <b>" + winner + "</b> " + priceBasis + " на " + money(delta) +
          " (" + (Math.round(delta / Math.max(ozonFinal, marketFinal) * 1000) / 10).toLocaleString("ru-RU") + "%).";
  }
  const cardNote = "Цены по картам учитываются только когда поисковый фрагмент явно показывает специальную цену. Итог проверь в корзине: скидка может зависеть от региона, продавца, способа оплаты и аккаунта.";
  const blocks = [];
  if (ozonBest) blocks.push(formatMarketplace(ozonBest, "Ozon"));
  if (marketBest) blocks.push(formatMarketplace(marketBest, "Яндекс Маркет"));
  const applicableCoupons = (Array.isArray(coupons) ? coupons : []).filter(item =>
    !item.merchant || ["Ozon", "Яндекс Маркет"].includes(item.merchant)
  ).slice(0, 10);
  const couponNote = applicableCoupons.length
    ? "\n\n<b>Сохранённые промокоды — проверь перед оплатой:</b>\n" + applicableCoupons.map(item =>
        "• <b>" + escapeHtml(item.code) + "</b>" +
        (item.merchant ? " · " + escapeHtml(item.merchant) : " · площадка не указана") +
        (item.expiresAt ? " · " + (item.expiryInferred ? "ориентировочно до " : "до ") + new Date(item.expiresAt).toLocaleDateString("ru-RU") : "") +
        (item.source ? " · " + escapeHtml(item.source) : "") + (item.sourceUrl ? ' · <a href="' + escapeHtml(item.sourceUrl) + '">пост</a>' : "")
      ).join("\n") +
      "\nКупоны не вычтены из итоговой цены: применимость и условия нужно проверить в корзине."
    : "";
  return "<b>Сравнение: " + escapeHtml(cleanQuery) + "</b>\n\n" + blocks.join("\n\n") +
    couponNote + "\n\n" + conclusion + "\n\n<i>" + cardNote + "</i>";
}

function extractPromo(value) {
  const text = String(value || "").replace(/ё/g, "е");
  if (!/(промокод|купон|код\s+(?:на|для)\s+скидк|скидк[аиу]|акци[яи])/i.test(text)) return null;
  const patterns = [
    /(?:промокод|купон|код\s+(?:на|для)\s+скидк[уыи])\s*[:№#-]?\s*["«]?([A-ZА-Я0-9][A-ZА-Я0-9_-]{3,23})/iu,
    /(?:код|code)\s*[:=]\s*["«]?([A-ZА-Я0-9][A-ZА-Я0-9_-]{3,23})/iu
  ];
  let code = "";
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) { code = match[1].replace(/[.,;:!?»"']+$/, ""); break; }
  }
  if (!code || /^(СКИДКА|ПРОМОКОД|КУПОН|АКЦИЯ|БЕСПЛАТНО|WELCOME)$/i.test(code)) return null;
  const expiry = text.match(/(?:до|действует\s+до|истекает\s+до)\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i);
  const merchant = /ozon|озон/i.test(text) ? "Ozon" : /яндекс\s*маркет|market\.yandex/i.test(text) ? "Яндекс Маркет" : "";
  return {
    code,
    merchant,
    description: text.replace(/\s+/g, " ").trim().slice(0, 500),
    expiresAt: expiry ? new Date(Number(expiry[3]), Number(expiry[2]) - 1, Number(expiry[1]), 23, 59, 59).getTime() : null,
    savedAt: Date.now()
  };
}
export async function saveCouponMessage(db, chatId, text) {
  if (!db) return { saved: false, reason: "storage" };
  const coupon = extractPromo(text);
  if (!coupon) return { saved: false, reason: "not_coupon" };
  const key = "market-coupons/chat-" + String(chatId) + ".json";
  const state = await getJson(db, key, { items: [] });
  const items = Array.isArray(state?.items) ? state.items : [];
  const normalized = coupon.code.toUpperCase();
  const next = [coupon, ...items.filter(item => String(item.code).toUpperCase() !== normalized)].slice(0, 100);
  await putJson(db, key, { items: next });
  return { saved: true, coupon };
}
export async function listSavedCoupons(db, chatId) {
  if (!db) return [];
  const [state, publicState] = await Promise.all([
    getJson(db, "market-coupons/chat-" + String(chatId) + ".json", { items: [] }),
    getJson(db, "market-coupons/public-sources.json", { items: [] })
  ]);
  const now = Date.now();
  const combined = [...(Array.isArray(state?.items) ? state.items : []), ...(Array.isArray(publicState?.items) ? publicState.items : [])];
  const unique = new Map();
  for (const item of combined) {
    if (item.expiresAt && item.expiresAt < now) continue;
    const key = String(item.merchant || "") + ":" + String(item.code || "").toUpperCase();
    if (key !== ":" && !unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()].sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0));
}
export function renderSavedCoupons(items) {
  if (!items.length) return "Пока нет сохранённых купонов. Перешли мне сообщение из бота со скидкой или промокодом — сохраню его здесь.";
  return "<b>Сохранённые купоны</b>\n\n" + items.slice(0, 20).map(item =>
    "• <b>" + escapeHtml(item.code) + "</b>" + (item.merchant ? " · " + escapeHtml(item.merchant) : "") +
    (item.expiresAt ? " · " + (item.expiryInferred ? "ориентировочно до " : "до ") + new Date(item.expiresAt).toLocaleDateString("ru-RU") : " · срок не указан") +
    (item.source ? " · " + escapeHtml(item.source) : "") + (item.sourceUrl ? ' · <a href="' + escapeHtml(item.sourceUrl) + '">пост</a>' : "") +
    "\n" + escapeHtml(item.description)
  ).join("\n\n");
}
