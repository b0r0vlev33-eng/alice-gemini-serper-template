import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

function fakeD1() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() {
          if (sql.includes("SELECT 1 AS ok")) return { ok: 1 };
          if (sql.includes("SELECT key, value")) {
            const row = rows.get(values[0]);
            return row ? { ...row } : null;
          }
          throw new Error("Unexpected D1 first() query");
        },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) {
            rows.set(values[0], {
              key: values[0],
              value: values[1],
              content_type: values[2],
              updated_at: "2026-12-09T00:00:00.000Z"
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM blob_objects")) {
            const existed = rows.delete(values[0]);
            return { meta: { changes: existed ? 1 : 0 } };
          }
          throw new Error("Unexpected D1 run() query");
        }
      };
    }
  };
}

test("integration readiness reports configured integrations without exposing secret values", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health/integrations"), {
    DB: fakeD1(),
    TELEGRAM_BOT_TOKEN: "telegram-secret",
    TELEGRAM_CHAT_ID: "123",
    GEMINI_API_KEY: "gemini-secret",
    SERPER_API_KEY: "serper-secret",
    TMDB_API_KEY: "tmdb-secret",
    SPOTIFY_CLIENT_ID: "spotify-id",
    SPOTIFY_CLIENT_SECRET: "spotify-secret",
    SPOTIFY_REDIRECT_URI: "https://worker.test/api/spotify/callback",
    SPOTIFY_REFRESH_TOKEN: "refresh-secret",
    CRON_SECRET: "cron-secret"
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.integrations, {
    telegramWebhook: true,
    telegramDigest: true,
    gemini: true,
    ozonSearch: true,
    cinema: true,
    spotifyOAuth: true,
    spotifyApi: true,
    cronSecret: true,
    migrationTestMode: false,
    scheduledDigests: true
  });
  assert.equal(body.database, "connected");
  assert.equal(JSON.stringify(body).includes("secret"), false);
});

test("integration readiness rejects non-GET methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health/integrations", { method: "POST" }), {});
  assert.equal(response.status, 405);
});

test("integration readiness does not mark scheduled digests active in migration test mode", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health/integrations"), {
    DB: fakeD1(),
    MIGRATION_TEST_MODE: "true",
    TELEGRAM_BOT_TOKEN: "telegram-token",
    TELEGRAM_CHAT_ID: "123",
    CRON_SECRET: "cron-secret"
  });
  const body = await response.json();
  assert.equal(body.integrations.telegramWebhook, true);
  assert.equal(body.integrations.telegramDigest, true);
  assert.equal(body.integrations.migrationTestMode, true);
  assert.equal(body.integrations.scheduledDigests, false);
});

test("health endpoint confirms a working D1 binding", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), { DB: fakeD1() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "personal-assistant",
    stage: "migration-foundation",
    database: "connected"
  });
});

test("health endpoint returns 503 when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).database, "unavailable");
});

test("health endpoint rejects non-GET methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", { method: "POST" }), {
    DB: fakeD1()
  });
  assert.equal(response.status, 405);
});

test("migration storage probe is hidden outside test mode", async () => {
  const db = fakeD1();
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check", {
    method: "POST"
  }), { DB: db });
  assert.equal(response.status, 404);
  assert.equal(db.rows.size, 0);
});

test("migration storage probe writes, reads, and deletes its temporary row", async () => {
  const db = fakeD1();
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check", {
    method: "POST"
  }), { DB: db, MIGRATION_TEST_MODE: "true" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    storage: "read_write",
    database: "connected"
  });
  assert.equal(db.rows.size, 0);
});

test("migration storage probe rejects non-POST methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check"), {
    DB: fakeD1(),
    MIGRATION_TEST_MODE: "true"
  });
  assert.equal(response.status, 405);
});

test("Alice webhook readiness endpoint is mounted", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

test("unknown routes do not pretend the migration is complete", async () => {
  const response = await worker.fetch(new Request("https://worker.test/not-a-route"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "Migration is not complete");
});

test("production music catalog refresh is hidden in test mode and requires the existing bot token", async () => {
  const url = "https://worker.test/api/music/catalog-refresh";
  const hidden = await worker.fetch(new Request(url, { method: "POST" }), {
    MIGRATION_TEST_MODE: "true",
    TELEGRAM_BOT_TOKEN: "bot-secret"
  });
  assert.equal(hidden.status, 404);

  const unauthorized = await worker.fetch(new Request(url, { method: "POST" }), {
    MIGRATION_TEST_MODE: "false",
    TELEGRAM_BOT_TOKEN: "bot-secret"
  });
  assert.equal(unauthorized.status, 401);

  const wrongToken = await worker.fetch(new Request(url, {
    method: "POST",
    headers: { authorization: "Bearer wrong-token" }
  }), { MIGRATION_TEST_MODE: "false", TELEGRAM_BOT_TOKEN: "bot-secret" });
  assert.equal(wrongToken.status, 401);

  const wrongMethod = await worker.fetch(new Request(url, {
    method: "GET",
    headers: { authorization: "Bearer bot-secret" }
  }), { MIGRATION_TEST_MODE: "false", TELEGRAM_BOT_TOKEN: "bot-secret" });
  assert.equal(wrongMethod.status, 405);
});

test("catalog and notification schedules are skipped in migration test mode", async () => {
  let waitUntilCalled = false;
  for (const cron of ["0 4 * * *", "0 16 * * 5"]) {
    await worker.scheduled(
      { cron },
      { MIGRATION_TEST_MODE: "true" },
      { waitUntil() { waitUntilCalled = true; } }
    );
  }
  assert.equal(waitUntilCalled, false);
});

test("Spotify OAuth remains unavailable until its credentials are configured", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/spotify/login"), {});
  assert.equal(response.status, 503);
});

test("provider smoke-test route accepts CRON_SECRET or the existing Telegram token for read-only diagnostics", async () => {
  const unauthorized = await worker.fetch(new Request("https://worker.test/api/integration-smoke-test", {
    method: "POST"
  }), { CRON_SECRET: "right" });
  assert.equal(unauthorized.status, 401);

  const wrongMethod = await worker.fetch(new Request("https://worker.test/api/integration-smoke-test"), {
    CRON_SECRET: "right"
  });
  assert.equal(wrongMethod.status, 405);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = String(url);
    if (target.includes("getMe")) return Response.json({ ok: true, result: { username: "test_bot" } });
    if (target.includes("getWebhookInfo")) return Response.json({
      ok: true,
      result: { url: "https://personal-assistant.b0r0vlev33.workers.dev/api/telegram-webhook" }
    });
    throw new Error("Unexpected provider request in isolated diagnostic test");
  };
  try {
    const token = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef123456";
    const authorized = await worker.fetch(new Request("https://worker.test/api/integration-smoke-test", {
      method: "POST",
      headers: { authorization: "Bearer " + token }
    }), { TELEGRAM_BOT_TOKEN: token });
    assert.equal(authorized.status, 200);
    const result = await authorized.json();
    assert.equal(result.readOnly, true);
    assert.equal(result.checks.telegram.status, "ok");
    assert.equal(result.checks.gemini.status, "not_configured");
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("marketplace comparison smoke route is isolated and protected", async () => {
  const hidden = await worker.fetch(new Request("https://worker.test/_internal/marketplace-compare-check", {
    method: "POST",
    headers: { authorization: "Bearer right", "content-type": "application/json" },
    body: JSON.stringify({ query: "Sony WH-1000XM5" })
  }), { CRON_SECRET: "right", SERPER_API_KEY: "serper", DB: fakeD1() });
  assert.equal(hidden.status, 404);

  const unauthorized = await worker.fetch(new Request("https://worker.test/_internal/marketplace-compare-check", {
    method: "POST"
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: fakeD1() });
  assert.equal(unauthorized.status, 401);

  const wrongMethod = await worker.fetch(new Request("https://worker.test/_internal/marketplace-compare-check"), {
    MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: fakeD1()
  });
  assert.equal(wrongMethod.status, 405);
});

test("marketplace comparison smoke route performs real-shaped searches without exposing credentials", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    assert.equal(String(url), "https://google.serper.dev/search");
    assert.equal(options.headers["X-API-KEY"], "serper-secret");
    const query = JSON.parse(options.body).q;
    if (query.includes("site:ozon.ru/product")) {
      return Response.json({ organic: [{
        title: "Sony WH-1000XM5 Wireless Headphones",
        link: "https://www.ozon.ru/product/sony-wh-1000xm5-123",
        snippet: "Цена 29990 руб. По Ozon Карте 27990 руб."
      }] });
    }
    return Response.json({ organic: [{
      title: "Sony WH-1000XM5 Wireless Headphones",
      link: "https://market.yandex.ru/product--sony-wh-1000xm5/123",
      snippet: "Цена 28990 руб. При оплате Яндекс Пэй 26990 руб."
    }] });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.test/_internal/marketplace-compare-check", {
      method: "POST",
      headers: { authorization: "Bearer right", "content-type": "application/json" },
      body: JSON.stringify({ query: "Sony WH-1000XM5" })
    }), {
      MIGRATION_TEST_MODE: "true",
      CRON_SECRET: "right",
      SERPER_API_KEY: "serper-secret",
      DB: fakeD1()
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.configured, true);
    assert.equal(body.ozonCardFound, true);
    assert.equal(typeof body.wildberriesCardFound, "boolean");
    assert.equal(body.yandexCardFound, true);
    assert.match(body.comparison, /Яндекс Маркет/);
    assert.equal(JSON.stringify(body).includes("serper-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("cinema recommendation smoke endpoint is isolated and protected", async () => {
  const hidden = await worker.fetch(new Request("https://worker.test/api/cinema/recommendation-test", {
    method: "POST", headers: { authorization: "Bearer right" }
  }), { CRON_SECRET: "right" });
  assert.equal(hidden.status, 404);

  const unauthorized = await worker.fetch(new Request("https://worker.test/api/cinema/recommendation-test", {
    method: "POST"
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right" });
  assert.equal(unauthorized.status, 401);

  const wrongMethod = await worker.fetch(new Request("https://worker.test/api/cinema/recommendation-test"), {
    MIGRATION_TEST_MODE: "true", CRON_SECRET: "right"
  });
  assert.equal(wrongMethod.status, 405);

  const missingConfig = await worker.fetch(new Request("https://worker.test/api/cinema/recommendation-test", {
    method: "POST", headers: { authorization: "Bearer right" }
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: fakeD1() });
  assert.equal(missingConfig.status, 503);
});

test("cinema recommendation smoke endpoint returns live-shaped candidates without Telegram delivery", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /api\.themoviedb\.org\/3\/discover\/movie/);
    return Response.json({
      page: 1, total_pages: 1,
      results: Array.from({ length: 5 }, (_, index) => ({
        id: 8800 + index,
        title: "Тестовый детектив " + index,
        original_title: "Test Detective " + index,
        release_date: "2021-01-01",
        vote_average: 7.1,
        vote_count: 600,
        popularity: 22 + index,
        genre_ids: [80, 53],
        overview: "A detective investigates a serial killer and a cold case."
      }))
    });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.test/api/cinema/recommendation-test", {
      method: "POST",
      headers: { authorization: "Bearer right", "content-type": "application/json" },
      body: JSON.stringify({ kind: "film" })
    }), {
      MIGRATION_TEST_MODE: "true",
      CRON_SECRET: "right",
      TMDB_API_KEY: "tmdb-secret",
      DB: fakeD1()
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.testOnly, true);
    assert.equal(body.telegramDelivery, false);
    assert.equal(body.recommendationStateCommitted, false);
    assert.equal(body.dynamicCount, 5);
    assert.equal(body.candidates.length, 5);
    assert.ok(body.candidates.some(candidate => candidate.why.length > 0));
    assert.equal(JSON.stringify(body).includes("tmdb-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Kinopoisk profile diagnostic is isolated, protected, and read-only", async () => {
  const db = fakeD1();
  const unauthorized = await worker.fetch(new Request("https://worker.test/api/kinopoisk/profile-diagnostic", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: "6549773" })
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: db });
  assert.equal(unauthorized.status, 401);

  const productionHidden = await worker.fetch(new Request("https://worker.test/api/kinopoisk/profile-diagnostic", {
    method: "POST", headers: { authorization: "Bearer right", "content-type": "application/json" },
    body: JSON.stringify({ userId: "6549773" })
  }), { MIGRATION_TEST_MODE: "false", CRON_SECRET: "right", DB: db });
  assert.equal(productionHidden.status, 404);

  const invalid = await worker.fetch(new Request("https://worker.test/api/kinopoisk/profile-diagnostic", {
    method: "POST", headers: { authorization: "Bearer right", "content-type": "application/json" },
    body: JSON.stringify({ userId: "not-an-id" })
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: db });
  const result = await invalid.json();
  assert.equal(invalid.status, 200);
  assert.equal(result.readOnly, true);
  assert.equal(result.status, "invalid_user_id");
  assert.equal(db.rows.size, 0);
});


test("live news digest diagnostic is protected, warms isolated D1, and groups current-day feeds", async () => {
  const db = fakeD1();
  const unauthorized = await worker.fetch(new Request("https://worker.test/api/news/digest-test", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}"
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: db });
  assert.equal(unauthorized.status, 401);

  const hidden = await worker.fetch(new Request("https://worker.test/api/news/digest-test", {
    method: "POST", headers: { authorization: "Bearer right", "content-type": "application/json" }, body: "{}"
  }), { MIGRATION_TEST_MODE: "false", CRON_SECRET: "right", DB: db });
  assert.equal(hidden.status, 404);

  const originalFetch = globalThis.fetch;
  const entries = [
    ["В Ростове открыли новый городской парк", "В Ростове-на-Дону открылся городской парк."],
    ["Правительство объявило о федеральной программе поддержки", "Правительство России утвердило новую программу."],
    ["Международные переговоры продолжатся на следующей неделе", "Участники международных переговоров подтвердили продолжение диалога."]
  ];
  const buildXml = selected => `<?xml version="1.0"?><rss version="2.0"><channel>${selected.map(([title, description]) =>
    `<item><title>${title}</title><link>https://news.example/${encodeURIComponent(title)}</link><description>${description}</description><pubDate>${new Date().toUTCString()}</pubDate></item>`
  ).join("")}</channel></rss>`;
  globalThis.fetch = async input => {
    const target = String(input);
    const parsed = new URL(target);
    const query = (parsed.searchParams.get("q") || "").toLocaleLowerCase("ru");
    const selected = target.includes("161.ru") || query.includes("ростов")
      ? entries.slice(0, 1)
      : target.includes("lenta.ru") || target.includes("ria.ru") || target.includes("vesti.ru") ||
        target.includes("gazeta.ru") || target.includes("rg.ru") || query.includes("россия")
        ? entries.slice(1, 2)
        : entries.slice(2, 3);
    return new Response(buildXml(selected), {
      status: 200, headers: { "content-type": "application/rss+xml" }
    });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.test/api/news/digest-test", {
      method: "POST", headers: { authorization: "Bearer right", "content-type": "application/json" }, body: "{}"
    }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: db });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.testOnly, true);
    assert.equal(body.cacheWarmed, true);
    assert.equal(body.telegramDelivery, false);
    assert.ok(body.groups.rostov >= 1);
    assert.ok(body.groups.russia >= 1);
    assert.ok(body.groups.world >= 1);
    assert.ok(body.currentDayCount >= 3);
    assert.ok(body.items[0].group.includes("Ростов"));
    assert.equal(db.rows.size, 1);
    assert.ok([...db.rows.values()].some(row => String(row.key || row.path || "").includes("news/today-snapshot.json")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("direct marketplace catalog diagnostic is protected and isolated", async () => {
  const db = fakeD1();
  const unauthorized = await worker.fetch(new Request("https://worker.test/api/marketplace/direct-search-test", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketplace: "ozon", query: "Sony WH-1000XM5" })
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: db });
  assert.equal(unauthorized.status, 401);
  const hidden = await worker.fetch(new Request("https://worker.test/api/marketplace/direct-search-test", {
    method: "POST", headers: { authorization: "Bearer right", "content-type": "application/json" },
    body: JSON.stringify({ marketplace: "ozon", query: "Sony WH-1000XM5" })
  }), { MIGRATION_TEST_MODE: "false", CRON_SECRET: "right", DB: db });
  assert.equal(hidden.status, 404);
  assert.equal(db.rows.size, 0);
});


test("news digest spreads items across live RSS sources when multiple feeds are available", async () => {
  const originalFetch = globalThis.fetch;
  const feeds = {
    rostovPrimary: [
      "В Ростове открыли городской парк номер один",
      "В Ростове обновили набережную номер два",
      "В Таганроге запустили новый маршрут номер три"
    ],
    rostovSecondary: [
      "В Ростове отремонтировали школу номер четыре",
      "В Батайске построили спортивную площадку номер пять"
    ],
    russiaPrimary: [
      "Правительство России утвердило федеральную программу номер один",
      "Госдума приняла новый закон номер два",
      "Центральный банк изменил ключевую ставку номер три"
    ],
    russiaSecondary: [
      "Правительство расширило поддержку регионов номер четыре",
      "Госдума обсудила новый проект номер пять"
    ],
    worldPrimary: [
      "Международные переговоры по климату продолжатся номер один",
      "В Европе представили новый доклад номер два",
      "ООН обсудила гуманитарную программу номер три"
    ],
    worldSecondary: [
      "В Германии приняли новый закон номер четыре",
      "В Японии представили экономический прогноз номер пять"
    ]
  };
  const makeXml = titles => `<?xml version="1.0"?><rss version="2.0"><channel>${titles.map((title, index) =>
    `<item><title>${title}</title><link>https://news.example/${encodeURIComponent(title)}</link><description>${title}</description><pubDate>${new Date(Date.now() - index * 60000).toUTCString()}</pubDate></item>`
  ).join("")}</channel></rss>`;
  globalThis.fetch = async input => {
    const url = String(input);
    let titles = [];
    if (url.includes("161.ru/rss/type")) titles = feeds.rostovPrimary;
    else if (url.includes("news161.ru")) titles = feeds.rostovSecondary;
    else if (url.includes("lenta.ru")) titles = feeds.russiaPrimary;
    else if (url.includes("ria.ru")) titles = feeds.russiaSecondary;
    else if (url.includes("bbci.co.uk")) titles = feeds.worldPrimary;
    else if (url.includes("rss.dw.com")) titles = feeds.worldSecondary;
    return new Response(makeXml(titles), { status: 200, headers: { "content-type": "application/rss+xml" } });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.test/api/news/digest-test", {
      method: "POST",
      headers: { authorization: "Bearer right", "content-type": "application/json" },
      body: "{}"
    }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", DB: fakeD1() });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.availableSourceCounts.rostov >= 2);
    assert.ok(body.availableSourceCounts.russia >= 2);
    assert.ok(body.availableSourceCounts.world >= 2);
    assert.ok(body.selectedSourceCounts.rostov >= 2);
    assert.ok(body.selectedSourceCounts.russia >= 2);
    assert.ok(body.selectedSourceCounts.world >= 2);
    for (const group of ["Ростов и Ростовская область", "Россия", "Мир"]) {
      const counts = new Map();
      for (const item of body.items.filter(entry => entry.group === group)) {
        counts.set(item.source, (counts.get(item.source) || 0) + 1);
      }
      assert.ok([...counts.values()].every(count => count <= 2), group + " should cap each source at two items when alternatives exist");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon product search diagnostic is restricted to authenticated isolated test mode", async () => {
  const env = { DB: fakeD1(), MIGRATION_TEST_MODE: "true", CRON_SECRET: "test-secret" };
  const unauthorized = await worker.fetch(new Request("https://worker.test/api/ozon/search-test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "Sony WH-1000XM5" })
  }), env);
  assert.equal(unauthorized.status, 401);

  const missingQuery = await worker.fetch(new Request("https://worker.test/api/ozon/search-test", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({ query: "   " })
  }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "test-secret" });
  assert.equal(missingQuery.status, 400);

  const malformedJson = await worker.fetch(new Request("https://worker.test/api/ozon/search-test", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: "{"
  }), env);
  assert.equal(malformedJson.status, 400);

  const wrongMethod = await worker.fetch(new Request("https://worker.test/api/ozon/search-test", {
    method: "GET",
    headers: { authorization: "Bearer test-secret" }
  }), env);
  assert.equal(wrongMethod.status, 405);

  const productionMode = await worker.fetch(new Request("https://worker.test/api/ozon/search-test", {
    method: "POST",
    headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
    body: JSON.stringify({ query: "Sony WH-1000XM5" })
  }), { ...env, MIGRATION_TEST_MODE: "false" });
  assert.equal(productionMode.status, 404);
});
