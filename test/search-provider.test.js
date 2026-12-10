import test from "node:test";
import assert from "node:assert/strict";
import { parseBingRss, searchWebResults } from "../src/search-provider.js";

const rss = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item>
    <title>Робот-пылесос test model</title>
    <link>https://www.ozon.ru/product/test-model-123/</link>
    <description><![CDATA[Цена 12 990 ₽. Подробные характеристики.]]></description>
    <pubDate>Wed, 10 Dec 2026 08:00:00 GMT</pubDate>
  </item>
</channel></rss>`;

test("Bing RSS parser extracts safe result fields and decodes XML entities", () => {
  const results = parseBingRss(rss);
  assert.equal(results.length, 1);
  assert.equal(results[0].title, "Робот-пылесос test model");
  assert.equal(results[0].link, "https://www.ozon.ru/product/test-model-123/");
  assert.match(results[0].snippet, /12 990 ₽/);
  assert.ok(results[0].date);
});

test("search falls back to free Bing RSS when Serper has no credits", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("google.serper.dev")) {
      return Response.json({ message: "Not enough credits" }, { status: 400 });
    }
    return new Response(rss, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };
  try {
    const result = await searchWebResults("site:ozon.ru/product робот-пылесос", "serper-test-key", {
      gl: "ru", hl: "ru", num: 5
    });
    assert.equal(result.provider, "bing_rss");
    assert.equal(result.providerError, "Serper HTTP 400: Not enough credits");
    assert.equal(result.organic.length, 1);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].includes("format=rss"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("forceBing diagnostic bypasses Serper even when a key is configured", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return new Response(rss, { status: 200 });
  };
  try {
    const result = await searchWebResults("robot vacuum", "configured-key", { forceBing: true });
    assert.equal(result.provider, "bing_rss");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes("bing.com/search"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
