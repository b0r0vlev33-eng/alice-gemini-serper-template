import test from "node:test";
import assert from "node:assert/strict";
import { parseDirectMarketplaceSearch, searchDirectMarketplace } from "../src/marketplace-direct.js";

test("direct Ozon and Yandex Market parser accepts only marketplace product links and exact model variants", () => {
  const ozon = parseDirectMarketplaceSearch(
    '<a href="/product/sony-wh-1000xm5-black-123456/" title="Sony WH-1000XM5 Black">Sony WH-1000XM5 Black</a><span>29 990 ₽</span><a href="https://evil.example/product/sony-wh-1000xm5/">Fake Sony WH-1000XM5</a><a href="/product/sony-wf-1000xm5/">Sony WF-1000XM5</a>',
    "ozon", "Sony WH-1000XM5", 200
  );
  assert.equal(ozon.status, "usable_results");
  assert.equal(ozon.itemCount, 1);
  assert.equal(ozon.items[0].title, "Sony WH-1000XM5 Black");
  assert.equal(ozon.items[0].price, null, "price outside the product anchor must not be attributed to this card");
  const market = parseDirectMarketplaceSearch(
    '<a href="/product--sony-wh-1000xm5/123456" title="Sony WH-1000XM5">Sony WH-1000XM5</a><span>31 490 ₽</span>',
    "yandex", "Sony WH-1000XM5", 200
  );
  assert.equal(market.status, "usable_results");
  assert.equal(market.itemCount, 1);
  assert.match(market.items[0].link, /^https:\/\/market\.yandex\.ru\/product--/);
});

test("direct marketplace parser reports bot challenges, HTTP errors and no relevant results", () => {
  assert.equal(parseDirectMarketplaceSearch("<title>SmartCaptcha</title>", "ozon", "vacuum", 200).status, "blocked");
  assert.equal(parseDirectMarketplaceSearch("Forbidden", "yandex", "vacuum", 403).status, "blocked");
  assert.equal(parseDirectMarketplaceSearch("<html>empty</html>", "ozon", "vacuum", 200).status, "no_relevant_results");
});

test("direct marketplace search builds a safe marketplace URL and reports transport status", async () => {
  let requested = "";
  const result = await searchDirectMarketplace("ozon", "Sony WH-1000XM5", async (url, options) => {
    requested = String(url);
    assert.equal(options.redirect, "follow");
    return new Response('<a href="/product/sony-wh-1000xm5-123/" title="Sony WH-1000XM5">Sony WH-1000XM5</a>', {
      status: 200, headers: { "content-type": "text/html" }
    });
  });
  assert.match(requested, /^https:\/\/www\.ozon\.ru\/search\/\?text=/);
  assert.equal(result.status, "usable_results");
  assert.equal(result.readOnly, undefined);
});
