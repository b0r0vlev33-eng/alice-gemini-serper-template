import test from "node:test";
import assert from "node:assert/strict";
import {
  compareMarketplacePrices,
  extractCompareQuery,
  extractStructuredProductPrice,
  isMarketplaceCompareIntent,
  listSavedCoupons,
  parseMarketplaceResults,
  renderSavedCoupons,
  saveCouponMessage
} from "../src/marketplace-compare.js";

function makeDb() {
  const objects = new Map();
  return {
    objects,
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (sql.includes("FROM blob_objects")) {
            const value = objects.get(args[0]);
            return value === undefined ? null : { key: args[0], value, content_type: "application/json" };
          }
          return null;
        },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) {
            objects.set(args[0], args[1]);
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM blob_objects")) {
            const existed = objects.delete(args[0]);
            return { meta: { changes: existed ? 1 : 0 } };
          }
          return { meta: { changes: 0 } };
        }
      };
    }
  };
}

test("comparison intent and query extraction recognize button and natural phrases", () => {
  assert.equal(isMarketplaceCompareIntent("Сравнить цены"), true);
  assert.equal(isMarketplaceCompareIntent("сравни цены на Sony WH-1000XM5"), true);
  assert.equal(isMarketplaceCompareIntent("где дешевле Roborock Q8 Max"), true);
  assert.equal(isMarketplaceCompareIntent("сравни стоимость Dyson V15"), true);
  assert.equal(extractCompareQuery("сравни цены на Sony WH-1000XM5"), "Sony WH-1000XM5");
  assert.equal(extractCompareQuery("где дешевле Roborock Q8 Max"), "Roborock Q8 Max");
  assert.equal(extractCompareQuery("сравни стоимость товара на Dyson V15"), "Dyson V15");
  assert.equal(extractCompareQuery("/compare Roborock Q8 Max"), "Roborock Q8 Max");
  assert.equal(isMarketplaceCompareIntent("Музыка сегодня"), false);
});

test("marketplace parser filters unrelated domains and extracts separate card price", () => {
  const ozon = parseMarketplaceResults("Sony WH-1000XM5", [
    {
      title: "Sony WH-1000XM5 беспроводные наушники",
      snippet: "Цена 34 990 ₽. Цена по Ozon Карте: 31 990 ₽. Рейтинг 4,8 из 5",
      link: "https://www.ozon.ru/product/sony-wh-1000xm5-123/"
    },
    {
      title: "Sony WH-1000XM5",
      snippet: "Цена 1 ₽",
      link: "https://fake-ozon.ru/product/123"
    }
  ], "ozon");
  assert.equal(ozon.length, 1);
  assert.equal(ozon[0].price, 34990);
  assert.equal(ozon[0].cardPrice, 31990);
  const market = parseMarketplaceResults("Sony WH-1000XM5", [
    {
      title: "Sony WH-1000XM5",
      snippet: "Обычная цена 33 500 ₽, зелёная цена 32 400 ₽ при оплате Яндекс Пэй",
      link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
    }
  ], "yandex");
  assert.equal(market.length, 1);
  assert.equal(market[0].price, 33500);
  assert.equal(market[0].cardPrice, 32400);
  const reviewSubpage = parseMarketplaceResults("Sony WH-1000XM5", [{
    title: "Sony WH-1000XM5",
    snippet: "Цена 2506 ₽",
    link: "https://www.ozon.ru/product/sony-wh-1000xm5-123/question/456/"
  }], "ozon");
  assert.equal(reviewSubpage.length, 0);
  const wrongVariant = parseMarketplaceResults("Sony WH-1000XM5", [{
    title: "Sony WF-1000XM5 серебро",
    snippet: "Беспроводные наушники, цена 33 948 ₽",
    link: "https://market.yandex.ru/product--sony-wf-1000xm5/12345"
  }], "yandex");
  assert.equal(wrongVariant.length, 0, "WF-1000XM5 must not match a request for WH-1000XM5");
});

test("comparison searches both marketplaces and reports a provisional winner", async () => {
  const originalFetch = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    queries.push(query);
    if (query.includes("market.yandex.ru")) {
      return Response.json({ organic: [{
        title: "Sony WH-1000XM5 наушники",
        snippet: "Цена 33 500 ₽, зелёная цена 32 400 ₽ при оплате Яндекс Пэй",
        link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
      }] });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 наушники",
      snippet: "Цена 34 990 ₽. Цена по Ozon Карте: 31 990 ₽",
      link: "https://www.ozon.ru/product/sony-wh-1000xm5-123/"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" }, [
      { code: "METAL2026", merchant: "Ozon", expiresAt: null },
      { code: "YANDEX15", merchant: "Яндекс Маркет", expiresAt: null }
    ]);
    assert.equal(queries.length, 2);
    assert.match(result, /METAL2026/);
    assert.match(result, /YANDEX15/);
    assert.match(result, /не вычтены из итоговой цены/);
    assert.match(result, /Ozon/);
    assert.match(result, /Яндекс Маркет/);
    assert.match(result, /выгоднее <b>Ozon<\/b>/);
    assert.match(result, /31/);
    assert.match(result, /32/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("structured product price parser reads RUB offers and price metadata", () => {
  const jsonLd = '<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"19 990.00","priceCurrency":"RUB"}}</script>';
  const meta = '<meta property="product:price:amount" content="25990">';
  assert.equal(extractStructuredProductPrice(jsonLd), 19990);
  assert.equal(extractStructuredProductPrice(meta), 25990);
  assert.equal(extractStructuredProductPrice("<html></html>"), null);
});

test("comparison normalizes Ozon review URLs and reads product page price when snippets omit it", async () => {
  const originalFetch = globalThis.fetch;
  const productPage = '<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"19 990","priceCurrency":"RUB"}}</script>';
  const ozonReviewUrl = "https://www.ozon.ru/product/sony-wh-1000xm5-123/reviews/";
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith("https://www.ozon.ru/product/sony-wh-1000xm5-123/")) return new Response(productPage);
    const query = JSON.parse(options.body).q;
    if (query.startsWith("site:ozon.ru") || query.startsWith("ozon.ru ")) {
      return Response.json({ organic: [{
        title: "Sony WH-1000XM5 беспроводные наушники",
        snippet: "Официальная карточка Sony WH-1000XM5",
        link: ozonReviewUrl
      }] });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 беспроводные наушники",
      snippet: "Цена 22 000 ₽",
      link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.match(result, /Цена на странице товара:/);
    assert.match(result, /Предварительно выгоднее <b>Ozon<\/b>/);
    assert.match(result, /https:\/\/www\.ozon\.ru\/product\/sony-wh-1000xm5-123\//);
    assert.doesNotMatch(result, /\/reviews\//);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison retries with broader marketplace queries when narrow search misses cards", async () => {
  const originalFetch = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    queries.push(query);
    if (query.startsWith("site:")) return Response.json({ organic: [] });
    if (query.includes("market.yandex.ru")) {
      return Response.json({ organic: [{
        title: "Sony WH-1000XM5 беспроводные наушники",
        snippet: "Цена 32 400 ₽",
        link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
      }] });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 беспроводные наушники",
      snippet: "Цена 31 990 ₽",
      link: "https://www.ozon.ru/product/sony-wh-1000xm5-123/"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.equal(queries.length, 4);
    assert.match(result, /Sony WH-1000XM5/);
    assert.match(result, /Ozon/);
    assert.match(result, /Яндекс Маркет/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison retries broad search when cards are found but prices are missing", async () => {
  const originalFetch = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    queries.push(query);
    const yandex = query.includes("market.yandex.ru");
    const broad = !query.startsWith("site:");
    const link = yandex
      ? "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
      : "https://www.ozon.ru/product/sony-wh-1000xm5-123/";
    const title = "Sony WH-1000XM5 беспроводные наушники";
    const snippet = broad
      ? (yandex ? "Цена 31 990 ₽" : "Цена 32 990 ₽")
      : "Официальная карточка товара Sony WH-1000XM5";
    return Response.json({ organic: [{ title, snippet, link }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.equal(queries.length, 4);
    assert.match(result, /Цена в выдаче: 31\s990 ₽/);
    assert.match(result, /Предварительно выгоднее <b>Яндекс Маркет<\/b>/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison preserves a successful marketplace result when the other provider request fails", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    if (query.startsWith("site:ozon.ru") || query.startsWith("ozon.ru ")) {
      return Response.json({ error: "Too many requests" }, { status: 429 });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 беспроводные наушники",
      snippet: "Цена 32 400 ₽",
      link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.match(result, /Sony WH-1000XM5/);
    assert.match(result, /Яндекс Маркет/);
    assert.match(result, /Ozon \(HTTP 429/);
    assert.doesNotMatch(result, /Предварительно выгоднее/);
    assert.match(result, /SAVED20/);
    assert.match(result, /не учтены в цене Wildberries/);
    assert.match(result, /не вычтены из цен/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison reports both marketplace provider error codes when all searches fail", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: "Too many requests" }, { status: 429 });
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.match(result, /Ozon: HTTP 429/);
    assert.match(result, /Яндекс Маркет: HTTP 429/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison refuses to name a winner when requested product variants differ", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    if (query.includes("market.yandex.ru")) {
      return Response.json({ organic: [{
        title: "Samsung Galaxy S24 128GB смартфон",
        snippet: "Цена 59 990 ₽",
        link: "https://market.yandex.ru/product--samsung-galaxy-s24-128gb/12345"
      }] });
    }
    return Response.json({ organic: [{
      title: "Samsung Galaxy S24 256GB смартфон",
      snippet: "Цена 64 990 ₽",
      link: "https://www.ozon.ru/product/samsung-galaxy-s24-256gb-123/"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Samsung Galaxy S24 256GB", { SERPER_API_KEY: "test-key" });
    assert.match(result, /Нет подтверждённой карточки на одной из площадок/i);
    assert.match(result, /Яндекс Маркет/);
    assert.doesNotMatch(result, /Предварительно выгоднее/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison offers verified Wildberries cards when Ozon and Yandex Market are unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("search.wb.ru")) {
      return Response.json({
        products: [
          {
            id: 465472665,
            brand: "Sony",
            name: "WH-1000XM5 Black",
            sizes: [{ price: { product: 2435800, basic: 2999000 } }],
            reviewRating: 4.8,
            feedbacks: 1200
          },
          {
            id: 465472666,
            brand: "Sony",
            name: "WH-1000XM5 Silver",
            sizes: [{ price: { product: 1800000, basic: 2400000 } }],
            reviewRating: 4.9,
            feedbacks: 15
          }
        ]
      });
    }
    return new Response("search unavailable", { status: 400 });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" }, [
      { code: "SAVED20", merchant: "Ozon", description: "Проверить при оплате", expiresAt: null, source: "Сохранённый купон" }
    ]);
    assert.match(result, /Ozon и Яндекс Маркет не вернули подтверждённые карточки/);
    assert.match(result, /Альтернативные варианты на Wildberries/);
    assert.match(result, /18\s*000\s*₽/);
    assert.match(result, /24\s*358\s*₽/);
    const cheapestIndex = result.search(/18[\\s\\u00a0\\u202f]000\\s*₽/);
    const higherIndex = result.search(/24[\\s\\u00a0\\u202f]358\\s*₽/);
    assert.ok(cheapestIndex >= 0 && higherIndex > cheapestIndex, "cheapest confirmed Wildberries price should appear first");
    assert.match(result, /wildberries\.ru\/catalog\/465472665/);
    assert.match(result, /wildberries\.ru\/catalog\/465472666/);
    assert.doesNotMatch(result, /Предварительно выгоднее/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("comparison falls back to direct marketplace searches when Serper and Bing are unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 400 });
  try {
    const result = await compareMarketplacePrices("робот-пылесос", {});
    assert.match(result, /SERPER_API_KEY/);
    assert.match(result, /ozon.ru\/search/);
    assert.match(result, /market.yandex.ru\/search/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("saved coupons include public source offers alongside forwarded personal coupons", async () => {
  const db = makeDb();
  db.objects.set("market-coupons/public-sources.json", JSON.stringify({
    items: [{
      code: "OZONPUBLIC20", merchant: "Ozon", description: "Скидка 20%",
      expiresAt: Date.now() + 86400000, savedAt: Date.now(),
      source: "По Блату", sourceUrl: "https://t.me/poblat/123", sourceKind: "community"
    }]
  }));
  const items = await listSavedCoupons(db, "42");
  assert.equal(items.length, 1);
  assert.equal(items[0].code, "OZONPUBLIC20");
  assert.match(renderSavedCoupons(items), /По Блату/);
  assert.match(renderSavedCoupons(items), /t\.me\/poblat\/123/);
});

test("forwarded coupon text is saved, deduplicated, listed, and expired codes are filtered", async () => {
  const db = makeDb();
  const first = await saveCouponMessage(db, "42", "Промокод: METAL2026 на скидку 15% в Ozon. Действует до 31.12.2099");
  assert.equal(first.saved, true);
  assert.equal(first.coupon.code, "METAL2026");
  assert.equal(first.coupon.merchant, "Ozon");
  const duplicate = await saveCouponMessage(db, "42", "Купон METAL2026 скидка");
  assert.equal(duplicate.saved, true);
  const invalid = await saveCouponMessage(db, "42", "Сегодня хорошие скидки без кода");
  assert.equal(invalid.saved, false);
  const items = await listSavedCoupons(db, "42");
  assert.equal(items.length, 1);
  assert.equal(items[0].code, "METAL2026");
  assert.match(renderSavedCoupons(items), /METAL2026/);
  const expired = await saveCouponMessage(db, "42", "Промокод: OLD2025 скидка до 01.01.2020");
  assert.equal(expired.saved, true);
  assert.equal((await listSavedCoupons(db, "42")).length, 1);
});


test("comparison does not announce a winner for an extreme price outlier", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const query = JSON.parse(options.body).q;
    if (query.includes("market.yandex.ru")) {
      return Response.json({ organic: [{
        title: "Sony WH-1000XM5 наушники",
        snippet: "Цена 2506 ₽",
        link: "https://market.yandex.ru/product--sony-wh-1000xm5/12345"
      }] });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 наушники",
      snippet: "Цена 32232 ₽",
      link: "https://www.ozon.ru/product/sony-wh-1000xm5-123/"
    }] });
  };
  try {
    const result = await compareMarketplacePrices("Sony WH-1000XM5", { SERPER_API_KEY: "test-key" });
    assert.match(result, /аномальной/);
    assert.doesNotMatch(result, /Предварительно выгоднее/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Trigger validation with the bounded D1 inventory request.

// Validate the real product-page fallback in the next isolated worker run.
