import { searchWebResults } from "./search-provider.js";
import { searchDirectMarketplace } from "./marketplace-direct.js";
const MAX_RESULTS = 5;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}
function cleanText(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
function tokenize(value) {
  return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) || [];
}
function extractPrice(value) {
  const match = String(value || "").match(/(?:от\s*)?(\d[\d\s\u00a0]{0,12})\s*(?:₽|руб(?:\.|лей)?)/i);
  if (!match) return "";
  const amount = match[1].replace(/[\s\u00a0]/g, "");
  return amount ? new Intl.NumberFormat("ru-RU").format(Number(amount)) + " ₽" : "";
}
function extractRating(value) {
  const match = String(value || "").match(/(?:рейтинг\s*)?([0-5][,.]\d)\s*(?:из\s*5|\/\s*5|⭐)?/i);
  return match ? match[1].replace(",", ".") + "/5" : "";
}
function extractReviewCount(value) {
  const match = String(value || "").match(/(?:^|\s)(\d[\d\s\u00a0]{0,12}?)\s*(?:отзыв(?:а|ов)?|оцен(?:ка|ок|ки))/i);
  return match ? Number(match[1].replace(/[\s\u00a0]/g, "")) || null : null;
}
function safeOzonUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)ozon\.ru$/i.test(url.hostname) || !/^\/product\//i.test(url.pathname)) return "";
    url.hostname = "www.ozon.ru";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return ""; }
}
function relevanceScore(queryTokens, title, snippet) {
  const titleTokens = new Set(tokenize(title));
  const snippetTokens = new Set(tokenize(snippet));
  let score = 0;
  for (const token of queryTokens) {
    if (titleTokens.has(token)) score += 4;
    else if (snippetTokens.has(token)) score += 1;
  }
  return score;
}

export function parseOzonProductResults(query, organic = [], reviewOrganic = []) {
  const queryTokens = [...new Set(tokenize(query).filter(token => token.length > 1))];
  const reviews = (Array.isArray(reviewOrganic) ? reviewOrganic : []).map(item => ({
    title: cleanText(item.title), snippet: cleanText(item.snippet), link: String(item.link || "")
  })).filter(item => item.title || item.snippet);
  const products = new Map();

  for (const item of Array.isArray(organic) ? organic : []) {
    const link = safeOzonUrl(item.link);
    if (!link) continue;
    const title = cleanText(item.title);
    const snippet = cleanText(item.snippet);
    if (!title) continue;
    const score = relevanceScore(queryTokens, title, snippet);
    if (queryTokens.length && score === 0) continue;
    const titleTokens = new Set(tokenize(title));
    const reviewEvidence = reviews.filter(review => {
      const reviewTokens = new Set(tokenize(review.title + " " + review.snippet));
      let shared = 0;
      for (const token of titleTokens) if (token.length > 2 && reviewTokens.has(token)) shared++;
      return shared >= Math.min(2, Math.max(1, Math.ceil(titleTokens.size * 0.2)));
    }).slice(0, 4);
    const negative = reviewEvidence.filter(review =>
      /не работает|сломал[а-я]*|брак|недостат|минус|шумит|греется|течет|теч[её]т|царап|поврежд|перестал|разочар|не рекоменд|быстро износ|плох[а-я]* качество/i.test(review.title + " " + review.snippet)
    );
    const positive = reviewEvidence.filter(review =>
      /достоинств|плюс|отличн|хорош|качеств|рекоменд|удобн|доволен|работает отлично/i.test(review.title + " " + review.snippet)
    );
    const combined = title + " " + snippet;
    const candidate = {
      title, snippet, link,
      price: extractPrice(combined),
      rating: extractRating(combined),
      reviewCount: extractReviewCount(combined),
      score,
      positiveSignals: positive.map(review => review.snippet || review.title).filter(Boolean).slice(0, 2),
      negativeSignals: negative.map(review => review.snippet || review.title).filter(Boolean).slice(0, 3),
      reviewEvidenceCount: reviewEvidence.length
    };
    const previous = products.get(link);
    if (!previous || candidate.score > previous.score || (!previous.price && candidate.price)) products.set(link, candidate);
  }

  return [...products.values()].sort((a, b) =>
    b.score - a.score || (b.reviewCount || 0) - (a.reviewCount || 0) || a.title.localeCompare(b.title, "ru")
  ).slice(0, MAX_RESULTS);
}

async function serperSearch(query, apiKey, timeoutMs = 7000) {
  return searchWebResults(query, apiKey, { gl: "ru", hl: "ru", num: 5, timeoutMs });
}

export function buildOzonSearchUrl(query) {
  return "https://www.ozon.ru/search/?text=" + encodeURIComponent(String(query || "").trim());
}
export function isOzonShoppingIntent(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  if (/^\/(?:ozon|products|shop)(?:\s|$)|^(?:найти|найди|подбери|поиск|сравни)\s+(?:мне\s+)?(?:на\s+)?(?:озон(?:е)?|ozon)(?:\s|$)|^ozon\s*:/iu.test(text)) return true;
  if (/^(?:товары|товар|подбор(?:ка)?\s+товар(?:а|ов)?|найти\s+товар|найди\s+товар|подбери\s+товар|помоги\s+выбрать(?:\s+товар)?|что\s+купить|покупки)[.!?]*$/iu.test(text)) return true;
  const product = /ноутбук|смартфон|телефон|наушник|пылесос|робот[- ]пылесос|колонк[аиу]|телевизор|монитор|клавиатур|компьютерн(?:ая|ую)\s+мыш|роутер|ssd|видеокарт|процессор|оперативн(?:ая|ую)\s+памят|дрел[ьи]|шуруповерт|кофемашин|кофевар|мультиварк|чайник|фен\b|утюг|стиральн(?:ая|ую)\s+машин|посудомоечн|кресл[оа]|стол\b|рюкзак|куртк|кроссовк|обув|велосипед|моноблок|планшет|powerbank|пауэрбанк|зарядн(?:ое|ый)\s+устройств/iu.test(text);
  const shopping = /хочу купить|нужно купить|ищу|подбери|посоветуй|что купить|что лучше взять|сравни|выбери|купить|заказать|для покупки|помоги выбрать/iu.test(text);
  const budget = /(?:до|не дороже|бюджет|цена|за)\s*\d[\d\s]{2,}\s*(?:₽|руб|р\b)?/iu.test(text);
  return product && (shopping || budget);
}
export function extractOzonQuery(value) {
  const text = String(value || "").trim();
  if (/^(?:товары|товар|подбор(?:ка)?\s+товар(?:а|ов)?|найти\s+товар|найди\s+товар|подбери\s+товар|помоги\s+выбрать(?:\s+товар)?|что\s+купить|покупки)[.!?]*$/iu.test(text)) return "";
  return text
    .replace(/^\/(?:ozon|products|shop)(?:@\w+)?\s*/i, "")
    .replace(/^(?:найти|найди|подбери|поиск|сравни)\s+(?:мне\s+)?(?:товар\s+)?(?:на\s+)?(?:озон(?:е)?|ozon)\s*/iu, "")
    .replace(/^(?:найти|найди|подбери|ищу)\s+(?:мне\s+)?товар\s+/iu, "")
    .replace(/^помоги\s+выбрать\s+/iu, "")
    .replace(/^ozon\s*:\s*/i, "")
    .replace(/^озон\s*:\s*/iu, "")
    .trim().slice(0, 180);
}

function formatWildberriesAlternative(query, items, ozonSearchUrl) {
  const cards = items.slice(0, MAX_RESULTS).map((item, index) => {
    const details = [];
    if (Number.isFinite(Number(item.price)) && Number(item.price) > 0) {
      details.push("Цена WB: " + Number(item.price).toLocaleString("ru-RU") + " ₽");
    }
    if (Number.isFinite(Number(item.rating)) && Number(item.rating) > 0) {
      details.push("Рейтинг WB: " + Number(item.rating).toFixed(1) + "/5");
    }
    if (Number.isFinite(Number(item.reviewCount)) && Number(item.reviewCount) > 0) {
      details.push("Оценок: " + Number(item.reviewCount).toLocaleString("ru-RU"));
    }
    if (!details.length) details.push("Цена и рейтинг не подтверждены");
    return (index + 1) + ". <b>" + escapeHtml(item.title) + "</b>\n" +
      details.join(" · ") +
      '\n<a href="' + escapeHtml(item.link) + '">Открыть карточку Wildberries</a>';
  });
  return "<b>Подтверждённых карточек Ozon сейчас нет.</b> Поиск Ozon временно ограничен; ниже — отдельная альтернатива с Wildberries, это другой маркетплейс.\n\n" +
    "<b>Похожие товары на Wildberries по запросу:</b> " + escapeHtml(query) + "\n\n" +
    cards.join("\n\n") +
    '\n\n<a href="' + escapeHtml(ozonSearchUrl) + '">Открыть поиск Ozon</a>';
}

export async function searchOzonProducts(query, env = {}, timeoutMs = 7000) {
  const cleanQuery = String(query || "").trim().slice(0, 180);
  if (!cleanQuery) return "Опиши товар, бюджет и важные характеристики. Например: «робот-пылесос для квартиры до 15000 рублей».";
  const searchUrl = buildOzonSearchUrl(cleanQuery);
  const startedAt = Date.now();
  const remainingMs = () => Math.max(100, Math.min(7000, Number(timeoutMs) - (Date.now() - startedAt)));
  let primary;
  let reviewSearch;
  try {
    [primary, reviewSearch] = await Promise.all([
      serperSearch("site:ozon.ru/product " + cleanQuery, env.SERPER_API_KEY, remainingMs()),
      serperSearch("site:ozon.ru/product " + cleanQuery + " отзывы достоинства недостатки", env.SERPER_API_KEY, remainingMs())
    ]);
  } catch (error) {
    console.warn("Ozon search unavailable:", error?.name || "Error");
  }

  let products = parseOzonProductResults(cleanQuery, primary?.organic, reviewSearch?.organic);
  // Strict product-path searches can miss indexed Ozon cards. Retry with a broader
  // domain query only when the first pass produced no verified product URLs.
  if (!products.length && remainingMs() > 350) {
    for (const fallbackQuery of [
      "ozon.ru " + cleanQuery + " цена купить",
      "site:ozon.ru " + cleanQuery + " купить"
    ]) {
      if (remainingMs() <= 350) break;
      try {
        const fallback = await serperSearch(fallbackQuery, env.SERPER_API_KEY, remainingMs());
        products = parseOzonProductResults(cleanQuery, fallback?.organic, reviewSearch?.organic);
        if (products.length) break;
      } catch (error) {
        console.warn("Ozon fallback search unavailable:", error?.name || "Error");
      }
    }
  }

  if (!products.length) {
    try {
      const alternative = await searchDirectMarketplace("wildberries", cleanQuery);
      if (alternative?.ok && Array.isArray(alternative.items) && alternative.items.length) {
        return formatWildberriesAlternative(cleanQuery, alternative.items, searchUrl);
      }
    } catch (error) {
      console.warn("Wildberries alternative search unavailable:", error?.name || "Error");
    }
    return "Не удалось получить подтверждённые карточки Ozon или альтернативные карточки Wildberries по этому запросу. Можно открыть поиск Ozon напрямую:\n" +
      '<a href="' + escapeHtml(searchUrl) + '">Открыть Ozon</a>';
  }

  const items = products.map((product, index) => {
    const details = [];
    if (product.price) details.push("Цена: " + escapeHtml(product.price));
    if (product.rating) details.push("Рейтинг: " + escapeHtml(product.rating));
    if (product.reviewCount) details.push("Отзывов: " + product.reviewCount.toLocaleString("ru-RU"));
    if (!details.length) details.push("Цена и рейтинг не извлечены из открытого сниппета");
    const positive = product.positiveSignals.length
      ? "\nПлюсы по доступным фрагментам отзывов: " + escapeHtml(product.positiveSignals.join(" / ").slice(0, 260))
      : "";
    const negative = product.negativeSignals.length
      ? "\nЗамечания в доступных фрагментах отзывов: " + escapeHtml(product.negativeSignals.join(" / ").slice(0, 320))
      : "\nМинусы: открытых фрагментов отзывов недостаточно для надёжного вывода";
    const snippet = product.snippet ? "\nХарактеристики/описание: " + escapeHtml(product.snippet.slice(0, 260)) : "";
    return (index + 1) + ". <b>" + escapeHtml(product.title) + "</b>\n" + details.join(" · ") +
      snippet + positive + negative + '\n<a href="' + escapeHtml(product.link) + '">Открыть карточку Ozon</a>';
  });
  return "<b>Подборка Ozon по запросу:</b> " + escapeHtml(cleanQuery) + "\n\n" +
    items.join("\n\n") +
    "\n\nСортировка — по совпадению с запросом. Отзывы и характеристики показаны только там, где их удалось получить из открытых фрагментов; это не полный аудит всех отзывов." +
    "\n<a href=\"" + escapeHtml(searchUrl) + "\">Открыть всю выдачу Ozon</a>";
}
