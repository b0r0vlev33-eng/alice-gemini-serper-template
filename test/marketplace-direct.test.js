import test from "node:test";
import assert from "node:assert/strict";
import { inspectDirectMarketplaceCatalogs, parseDirectMarketplaceSearch } from "../src/marketplace-direct.js";

test("direct marketplace parser extracts only verified Ozon and Yandex Market product cards", () => {
  const ozon = parseDirectMarketplaceSearch(
    '<title>Поиск Ozon</title><a href="/product/robot-vacuum-123/"><span>Roborock Q8 Max робот-пылесос</span><span>19 990 ₽</span></a>',
    "ozon",
    { status: 200, ok: true, url: "https://www.ozon.ru/search/?text=Roborock" }
  );
  assert.equal(ozon.status, "usable_results");
  assert.equal(ozon.productCount, 1);
  assert.match(ozon.products[0].url, /^https:\/\/www\.ozon\.ru\/product\//);
  assert.equal(ozon.products[0].price, 19990);
  const noNearbyPrice = parseDirectMarketplaceSearch('<a href="/product/robot-vacuum-123/">Roborock Q8 Max</a><span>1 ₽</span>', "ozon", { status: 200, ok: true });
  assert.equal(noNearbyPrice.products[0].price, "", "prices outside a verified card must not be attributed to it");

  const yandex = parseDirectMarketplaceSearch(
    '<title>Яндекс Маркет</title><a href="/product--roborock-q8-max/12345"><span>Roborock Q8 Max</span><span>21 490 ₽</span></a>',
    "yandex",
    { status: 200, ok: true, url: "https://market.yandex.ru/search?text=Roborock" }
  );
  assert.equal(yandex.status, "usable_results");
  assert.equal(yandex.productCount, 1);
  assert.match(yandex.products[0].url, /^https:\/\/market\.yandex\.ru\/product--/);
  assert.equal(yandex.products[0].price, 21490);
});

test("direct marketplace parser classifies anti-bot, login, and empty results without inventing products", () => {
  assert.equal(parseDirectMarketplaceSearch("<title>Captcha</title><div>SmartCaptcha</div>", "ozon", { status: 200, ok: true }).status, "blocked");
  assert.equal(parseDirectMarketplaceSearch("<title>Login</title>", "yandex", { status: 200, ok: true, url: "https://sso.passport.yandex.ru/redirect" }).status, "login_required");
  assert.equal(parseDirectMarketplaceSearch("<title>Search</title><p>No cards</p>", "ozon", { status: 200, ok: true }).status, "no_product_cards");
  assert.equal(parseDirectMarketplaceSearch("<title>Not found</title>", "ozon", { status: 404, ok: false }).status, "not_found");
});

test("direct marketplace inspection queries both catalogues read-only and returns structured outcomes", async () => {
  const urls = [];
  const result = await inspectDirectMarketplaceCatalogs("Roborock Q8 Max", async url => {
    urls.push(String(url));
    if (String(url).includes("ozon.ru")) {
      return new Response('<title>Ozon</title><a href="/product/roborock-q8-max-123/"><span>Roborock Q8 Max</span></a>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    return new Response("<title>Market</title><p>Search results</p>", {
      status: 200, headers: { "content-type": "text/html" }
    });
  });
  assert.equal(result.ok, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.usableMarketplaceCount, 1);
  assert.equal(result.results[0].status, "usable_results");
  assert.equal(result.results[1].status, "no_product_cards");
  assert.equal(urls.length, 2);
  assert.ok(urls.some(url => url.includes("ozon.ru/search")));
  assert.ok(urls.some(url => url.includes("market.yandex.ru/search")));
});
