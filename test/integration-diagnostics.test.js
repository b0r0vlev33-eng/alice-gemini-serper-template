import test from "node:test";
import assert from "node:assert/strict";
import { runIntegrationSmokeTest } from "../src/integration-diagnostics.js";

test("provider smoke test checks Telegram, Ozon/Serper, TMDB and Spotify without exposing credentials", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push(target);
    if (target.includes("api.telegram.org") && target.endsWith("/getMe")) return Response.json({ ok: true, result: { username: "test_bot" } });
    if (target.includes("api.telegram.org") && target.endsWith("/getWebhookInfo")) return Response.json({ ok: true, result: { url: "https://personal-assistant-migration-test.b0r0vlev33.workers.dev/api/telegram-webhook" } });
    if (target.includes("google.serper.dev")) {
      const query = JSON.parse(options.body).q;
      if (query.includes("kinopoisk")) return Response.json({ organic: [{ title: "Семь (1995) — фильм — Кинопоиск", snippet: "Рейтинг Кинопоиска: 8,3", link: "https://www.kinopoisk.ru/film/377/" }] });
      return Response.json({ organic: [query.includes("отзывы")
        ? { title: "Отзывы робот-пылесос test item", snippet: "Достоинства: хорошо убирает.", link: "https://www.ozon.ru/product/test-item-123/" }
        : { title: "Робот-пылесос test item", snippet: "Робот-пылесос для дома.", link: "https://www.ozon.ru/product/test-item-123/" }
      ] });
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: "ГОТОВО" }] }, finishReason: "STOP" }] });
    }
    if (target.includes("api.themoviedb.org")) return Response.json({ images: {} });
    if (target.includes("accounts.spotify.com")) return Response.json({ access_token: "temporary-access" });
    if (target.includes("api.spotify.com/v1/me")) return Response.json({ id: "spotify-user" });
    if (target.includes("api.spotify.com/v1/search")) return Response.json({ tracks: { items: [{ name: "Test Track", artists: [{ name: "Test Artist" }] }] } });
    throw new Error("Unexpected provider URL");
  };
  try {
    const result = await runIntegrationSmokeTest({
      TELEGRAM_BOT_TOKEN: "telegram-secret",
      GEMINI_API_KEY: "gemini-secret",
      SERPER_API_KEY: "serper-secret",
      TMDB_API_KEY: "tmdb-secret",
      SPOTIFY_CLIENT_ID: "spotify-id",
      SPOTIFY_CLIENT_SECRET: "spotify-secret",
      SPOTIFY_REFRESH_TOKEN: "refresh-secret"
    });
    assert.deepEqual(result, {
      ok: true,
      readOnly: true,
      checks: {
        telegram: { status: "ok", botUsername: "test_bot", webhookHost: "personal-assistant-migration-test.b0r0vlev33.workers.dev" },
        ozon: { status: "ok", ozonProductResults: 1, searchMode: "strict_product_path", reviewEvidenceMatches: 1 },
        cinema: { status: "ok" },
        gemini: { status: "ok", model: "gemini-3.5-flash-lite", answer: "ГОТОВО" },
        kinopoisk: { status: "ok", cardFound: true, ratingFound: true },
        spotify: { status: "ok", oauthReady: false, apiVerified: true, catalogVerified: true, sampleTrack: { title: "Test Track", artist: "Test Artist" } }
      }
    });
    assert.equal(JSON.stringify(result).includes("secret"), false);
    assert.equal(calls.length, 10);
    assert.equal(calls.some(url => url.includes("api.spotify.com/v1/me")), true);
    assert.equal(calls.some(url => url.includes("api.spotify.com/v1/search")), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Serper diagnostics expose sanitized provider errors without leaking API keys", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { message: "Invalid API key" },
    { status: 400 }
  );
  try {
    const result = await runIntegrationSmokeTest({ SERPER_API_KEY: "serper-secret-value" });
    assert.equal(result.checks.ozon.status, "rejected");
    assert.equal(result.checks.ozon.httpStatus, 400);
    assert.match(result.checks.ozon.error, /Invalid API key/);
    assert.equal(result.checks.kinopoisk.status, "rejected");
    assert.equal(result.checks.kinopoisk.httpStatus, 400);
    assert.match(result.checks.kinopoisk.error, /Invalid API key/);
    assert.equal(JSON.stringify(result).includes("serper-secret-value"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Serper credit exhaustion is reported separately from invalid credentials", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { message: "Not enough credits" },
    { status: 400 }
  );
  try {
    const result = await runIntegrationSmokeTest({ SERPER_API_KEY: "configured-key" });
    assert.equal(result.checks.ozon.status, "quota_exhausted");
    assert.equal(result.checks.kinopoisk.status, "quota_exhausted");
    assert.equal(result.checks.ozon.httpStatus, 400);
    assert.match(result.checks.ozon.error, /Not enough credits/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider diagnostics validate Ozon and Kinopoisk through free Bing RSS fallback", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const rss = `<?xml version="1.0"?>
  <rss version="2.0"><channel>
    <item>
      <title>Робот-пылесос test model</title>
      <link>https://www.ozon.ru/product/test-model-123/</link>
      <description><![CDATA[Цена 12 990 ₽. Робот-пылесос для дома.]]></description>
    </item>
    <item>
      <title>Семь (1995) — фильм — Кинопоиск</title>
      <link>https://www.kinopoisk.ru/film/377/</link>
      <description><![CDATA[Рейтинг Кинопоиска: 8,3.]]></description>
    </item>
  </channel></rss>`;
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).includes("bing.com/search")) {
      return new Response(rss, { status: 200, headers: { "content-type": "application/rss+xml" } });
    }
    if (String(url).includes("google.serper.dev")) {
      return Response.json({ message: "Not enough credits" }, { status: 400 });
    }
    throw new Error("Unexpected provider URL: " + String(url));
  };
  try {
    const result = await runIntegrationSmokeTest({ SERPER_API_KEY: "configured-but-not-used" }, {
      forceBing: true, skipGemini: true, skipSpotify: true
    });
    assert.equal(result.checks.bingFallback.status, "ok");
    assert.equal(result.checks.bingFallback.provider, "bing_rss");
    assert.equal(result.checks.bingFallback.ozonRawResultCount, 2);
    assert.equal(result.checks.bingFallback.kinopoiskRawResultCount, 2);
    assert.equal(result.checks.bingFallback.ozonProductResults, 1);
    assert.equal(result.checks.bingFallback.kinopoiskCardFound, true);
    assert.equal(result.checks.bingFallback.kinopoiskRatingFound, true);
    assert.equal(calls.filter(url => url.includes("bing.com/search")).length, 2);
    assert.equal(calls.filter(url => url.includes("google.serper.dev")).length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider smoke test reports missing integrations without attempting network calls", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network must not be called"); };
  try {
    const result = await runIntegrationSmokeTest({});
    assert.deepEqual(result.checks, {
      telegram: { status: "not_configured" },
      ozon: { status: "not_configured" },
      cinema: { status: "not_configured" },
      gemini: { status: "not_configured", model: "gemini-3.5-flash-lite", errorCode: "MISSING_GEMINI_KEY" },
      kinopoisk: { status: "not_configured" },
      spotify: { status: "not_configured", oauthReady: false }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Spotify HTTP 429 is reported as a rate limit rather than invalid credentials", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("accounts.spotify.com")) {
      return Response.json({ error: "rate_limited", error_description: "Too many requests" }, {
        status: 429,
        headers: { "Retry-After": "45" }
      });
    }
    throw new Error("Unexpected provider request");
  };
  try {
    const result = await runIntegrationSmokeTest({
      SPOTIFY_CLIENT_ID: "spotify-id",
      SPOTIFY_CLIENT_SECRET: "spotify-secret",
      SPOTIFY_REFRESH_TOKEN: "refresh-secret"
    });
    assert.deepEqual(result.checks.spotify, {
      status: "rate_limited",
      oauthReady: false,
      stage: "token_refresh",
      httpStatus: 429,
      retryAfter: "45",
      error: "rate_limited",
      errorDescription: "Too many requests"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("deployment diagnostics can skip live Gemini and Spotify calls to preserve free-tier quota", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    throw new Error("No external calls should be made for skipped providers");
  };
  try {
    const result = await runIntegrationSmokeTest({
      GEMINI_API_KEY: "gemini-secret",
      SPOTIFY_CLIENT_ID: "spotify-id",
      SPOTIFY_CLIENT_SECRET: "spotify-secret",
      SPOTIFY_REFRESH_TOKEN: "refresh-secret"
    }, { skipGemini: true, skipSpotify: true });
    assert.deepEqual(result.checks.gemini, { status: "skipped", reason: "deployment_quota_sparing" });
    assert.deepEqual(result.checks.spotify, { status: "skipped", reason: "deployment_quota_sparing" });
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("free search alternative diagnostics run both DuckDuckGo and Mojeek from the Worker", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const ddg = '<html><a class="result__a" href="https://www.ozon.ru/product/robot-123/">Робот-пылесос Ozon</a><a class="result__a" href="https://www.kinopoisk.ru/film/377/">Семь — Кинопоиск</a></html>';
  const mojeek = '<html><a class="ob" href="https://www.ozon.ru/product/robot-456/">Робот-пылесос Ozon</a><a class="ob" href="https://www.kinopoisk.ru/film/377/">Семь — Кинопоиск</a></html>';
  globalThis.fetch = async url => {
    const target = String(url);
    calls.push(target);
    if (target.includes("html.duckduckgo.com")) return new Response(ddg, { status: 200 });
    if (target.includes("mojeek.com/search")) return new Response(mojeek, { status: 200 });
    throw new Error("Unexpected provider URL: " + target);
  };
  try {
    const result = await runIntegrationSmokeTest({}, { forceAlternativeSearch: true, skipGemini: true, skipSpotify: true });
    const providers = result.checks.freeSearchAlternatives.providers;
    assert.equal(providers.duckduckgo.status, "usable_results");
    assert.equal(providers.mojeek.status, "usable_results");
    assert.equal(providers.duckduckgo.ozonProductResults, 1);
    assert.equal(providers.duckduckgo.kinopoiskCardFound, true);
    assert.equal(providers.mojeek.ozonProductResults, 1);
    assert.equal(providers.mojeek.kinopoiskCardFound, true);
    assert.equal(calls.length, 12);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("free search diagnostics parse Google and Yahoo HTML result links", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const google = '<html><a href="/url?q=https%3A%2F%2Fwww.ozon.ru%2Fproduct%2Frobot-123%2F&sa=U">Робот-пылесос Ozon</a><a href="/url?q=https%3A%2F%2Fwww.kinopoisk.ru%2Ffilm%2F377%2F&sa=U">Семь — Кинопоиск</a></html>';
  const yahoo = '<html><a href="https://r.search.yahoo.com/_ylt/x/RU=https%3A%2F%2Fwww.ozon.ru%2Fproduct%2Frobot-456%2F/RK=2">Робот-пылесос Ozon</a><a href="https://r.search.yahoo.com/_ylt/x/RU=https%3A%2F%2Fwww.kinopoisk.ru%2Ffilm%2F377%2F/RK=2">Семь — Кинопоиск</a></html>';
  globalThis.fetch = async url => {
    const target = String(url);
    calls.push(target);
    if (target.includes("google.com/search")) return new Response(google, { status: 200 });
    if (target.includes("search.yahoo.com/search")) return new Response(yahoo, { status: 200 });
    throw new Error("Unexpected provider URL: " + target);
  };
  try {
    const result = await runIntegrationSmokeTest({}, { forceAlternativeSearch: true, skipGemini: true, skipSpotify: true });
    const providers = result.checks.freeSearchAlternatives.providers;
    assert.equal(providers.google.status, "usable_results");
    assert.equal(providers.yahoo.status, "usable_results");
    assert.equal(providers.google.ozonProductResults, 1);
    assert.equal(providers.google.kinopoiskCardFound, true);
    assert.equal(providers.yahoo.ozonProductResults, 1);
    assert.equal(providers.yahoo.kinopoiskCardFound, true);
    assert.equal(calls.length, 12);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("free search diagnostics parse Startpage and AOL result links", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const startpage = '<html><a href="https://www.ozon.ru/product/robot-789/">Робот-пылесос Ozon</a><a href="https://www.kinopoisk.ru/film/377/">Семь — Кинопоиск</a></html>';
  const aol = '<html><a href="https://www.ozon.ru/product/robot-321/">Робот-пылесос Ozon</a><a href="https://www.kinopoisk.ru/film/377/">Семь — Кинопоиск</a></html>';
  globalThis.fetch = async url => {
    const target = String(url);
    calls.push(target);
    if (target.includes("startpage.com/sp/search")) return new Response(startpage, { status: 200 });
    if (target.includes("search.aol.com/aol/search")) return new Response(aol, { status: 200 });
    throw new Error("Unexpected provider URL: " + target);
  };
  try {
    const result = await runIntegrationSmokeTest({}, { forceAlternativeSearch: true, skipGemini: true, skipSpotify: true });
    const providers = result.checks.freeSearchAlternatives.providers;
    assert.equal(providers.startpage.status, "usable_results");
    assert.equal(providers.aol.status, "usable_results");
    assert.equal(providers.startpage.ozonProductResults, 1);
    assert.equal(providers.startpage.kinopoiskCardFound, true);
    assert.equal(providers.aol.ozonProductResults, 1);
    assert.equal(providers.aol.kinopoiskCardFound, true);
    assert.equal(calls.length, 12);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
