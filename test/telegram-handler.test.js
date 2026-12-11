import test from "node:test";
import assert from "node:assert/strict";
import { handleTelegramWebhook, isWatchedDynamic, getTmdbPageCandidates, mergeCinemaCandidates, getTodayNewsSnapshot } from "../src/telegram-handler.js";
import { handleSpotifyCommand, isRussianLanguageTrack } from "../src/spotify-handler.js";
import { handleAliceRequest } from "../src/alice-handler.js";
import worker from "../src/worker.js";
import { handleSpotifyLogin, handleSpotifyCallback } from "../src/spotify-oauth.js";
import { TELEGRAM_BOT_COMMANDS } from "../src/telegram-setup.js";
import { createProfileDb } from "./helpers/profile-db.js";

test("Telegram webhook rejects non-POST requests", async () => {
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "GET"
  }), {});
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { ok: false });
});

test("Telegram webhook rejects requests without a configured secret", async () => {
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { text: "/start" } })
  }), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false });
});

test("Telegram webhook requires the bot token after validating the secret", async () => {
  const secret = "test-only-secret";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": signature
    },
    body: JSON.stringify({ message: { text: "/start" } })
  }), { CRON_SECRET: secret });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
});


test("Russian music classifier separates Cyrillic and known Russian rock acts", () => {
  assert.equal(isRussianLanguageTrack({ name: "Путь", artists: [{ name: "Unknown Artist" }] }), true);
  assert.equal(isRussianLanguageTrack({ name: "The Heaviest Matter", artists: [{ name: "Gojira" }] }), false);
  assert.equal(isRussianLanguageTrack({ name: "The Void", artists: [{ name: "Louna" }] }), true);
});

test("Spotify command reports missing Cloudflare credentials without crashing", async () => {
  const result = await handleSpotifyCommand("мой музыкальный профиль", "123", {});
  assert.match(result, /Общий музыкальный профиль Spotify \+ Яндекс Музыка/);
  assert.match(result, /Spotify: не подключён/);
  assert.match(result, /Яндекс Музыка: не подключена/);
});

test("Spotify recommendation expansion modes fall back safely when no providers are configured", async () => {
  for (const phrase of ["расширь поиск", "знакомые исполнители"]) {
    const result = await handleSpotifyCommand(phrase, "123", {});
    assert.match(result, /Яндекс Музыки/);
    assert.match(result, /Spotify/);
  }
});


test("Alice webhook GET route is available without activating integrations", async () => {
  const response = await handleAliceRequest(new Request("https://example.com/api", { method: "GET" }), {});
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.service, "alice-gemini-serper");
});

test("Alice webhook handles an empty POST without external credentials", async () => {
  const response = await handleAliceRequest(new Request("https://example.com/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ request: { command: "" } })
  }), {});
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.response.end_session, false);
  assert.match(payload.response.text, /Привет/);
});

test("Worker mounts Alice and Telegram endpoints independently", async () => {
  const alice = await worker.fetch(new Request("https://example.com/api", { method: "GET" }), {});
  assert.equal(alice.status, 200);
  const telegram = await worker.fetch(new Request("https://example.com/api/telegram-webhook", { method: "POST" }), {});
  assert.equal(telegram.status, 401);
});


test("Scheduled digest endpoints stay disabled without secrets", async () => {
  const daily = await worker.fetch(new Request("https://example.com/api/daily-metal-trends", {
    method: "POST"
  }), {});
  assert.equal(daily.status, 503);

  const weekly = await worker.fetch(new Request("https://example.com/api/weekly-metal-digest", {
    method: "POST"
  }), {});
  assert.equal(weekly.status, 503);
});


test("Spotify OAuth endpoints fail closed until secrets are configured", async () => {
  const login = await handleSpotifyLogin(new Request("https://example.com/api/spotify/login"), {});
  assert.equal(login.status, 503);

  const callback = await handleSpotifyCallback(new Request("https://example.com/api/spotify/callback?code=x&state=y"), {});
  assert.equal(callback.status, 503);
});

test("Telegram Spotify connect command links to the Cloudflare OAuth route", async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (_url, options = {}) => {
    sentPayload = JSON.parse(options.body || "{}");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "telegram-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://test-worker.example/api/telegram-webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": signature
      },
      body: JSON.stringify({
        message: { chat: { id: 123, type: "private" }, text: "/spotify_connect" }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.match(sentPayload.text, /https:\/\/test-worker\.example\/api\/spotify\/login/);
    assert.match(sentPayload.text, /SPOTIFY_REFRESH_TOKEN/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Spotify OAuth state round-trip succeeds with a mocked token exchange", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    assert.equal(options.method, "POST");
    return Response.json({ refresh_token: "mock-refresh-token" });
  };
  try {
    const env = {
      SPOTIFY_CLIENT_ID: "mock-client-id",
      SPOTIFY_CLIENT_SECRET: "mock-client-secret",
      SPOTIFY_REDIRECT_URI: "https://worker.example/api/spotify/callback"
    };
    const login = await handleSpotifyLogin(new Request("https://worker.example/api/spotify/login"), env);
    assert.equal(login.status, 302);
    const location = new URL(login.headers.get("location"));
    assert.equal(location.origin, "https://accounts.spotify.com");
    assert.equal(location.pathname, "/authorize");
    const state = location.searchParams.get("state");
    assert.ok(state);
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const callback = await handleSpotifyCallback(new Request(
      "https://worker.example/api/spotify/callback?code=mock-code&state=" + encodeURIComponent(state),
      { headers: { cookie } }
    ), env);
    assert.equal(callback.status, 200);
    const html = await callback.text();
    assert.match(html, /mock-refresh-token/);
    assert.match(html, /SPOTIFY_REFRESH_TOKEN/);
    assert.equal(callback.headers.get("cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("news digest backfills missing Rostov headlines from other feeds and still targets ten items", async () => {
  const originalFetch = globalThis.fetch;
  const now = new Date();
  const makeFeed = (prefix, count, description = "Свежая публикация.") => `<?xml version="1.0"?><rss version="2.0"><channel>${Array.from({ length: count }, (_, index) =>
    `<item><title>${prefix} новость номер ${index + 1}</title><link>https://news.example/${prefix}-${index + 1}</link><description>${description}</description><pubDate>${new Date(now.getTime() - index * 60000).toUTCString()}</pubDate></item>`
  ).join("")}</channel></rss>`;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("161.ru") || url.includes("news161.ru")) {
      return new Response(`<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`, {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (url.includes("lenta.ru")) return new Response(makeFeed("Российская", 2, "Актёр родился в Ростове, позже провёл интервью о своей карьере в кино."), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("rg.ru")) return new Response(makeFeed("Федеральная о нейросети", 1, "В Ростовской области в школах обсуждают применение нейросетей, материал посвящён общероссийской образовательной повестке."), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("ria.ru")) return new Response(makeFeed("Федеральная", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("vesti.ru")) return new Response(makeFeed("Региональная", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("gazeta.ru")) return new Response(makeFeed("Общероссийская", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("bbci.co.uk")) return new Response(makeFeed("Мировая", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("rss.dw.com")) return new Response(makeFeed("Международная", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    if (url.includes("news.google.com")) return new Response(makeFeed("Глобальная", 2), { status: 200, headers: { "content-type": "application/rss+xml" } });
    return new Response(`<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`, {
      status: 200, headers: { "content-type": "application/rss+xml" }
    });
  };
  try {
    const snapshot = await getTodayNewsSnapshot();
    assert.equal(snapshot.groups.rostov, 0);
    assert.equal(snapshot.groups.russia, 7);
    assert.equal(snapshot.groups.world, 3);
    assert.equal(snapshot.items.length, 10);
    assert.ok(snapshot.items.every(item => !item.recentFallback));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram /news returns current-day headlines across world, Russia and Rostov feeds", async () => {
  const originalFetch = globalThis.fetch;
  let sentMessage = "";
  let sentPayload;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("api.telegram.org")) {
      const payload = JSON.parse(options.body || "{}");
      sentPayload = payload;
      sentMessage = payload.text || "";
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Тестовая новость дня</title><link>https://news.example/story</link><description>Краткое описание новости.</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
    return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };

  try {
    const secret = "news-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": signature
      },
      body: JSON.stringify({
        message: { chat: { id: 123, type: "private" }, text: "/news" }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-bot-token" });

    assert.equal(response.status, 200);
    assert.match(sentMessage, /Новости сегодня/);
    assert.match(sentMessage, /<b>Тестовая новость дня<\/b>/);
    assert.match(sentMessage, /Краткое описание новости\.\nИсточник: /);
    assert.match(sentMessage, /<a href="https:\/\/news\.example\/story">Читать источник<\/a>/);
    assert.doesNotMatch(sentMessage, /<blockquote|Подробнее|expandable/);
    assert.match(sentMessage, /Краткое описание новости\./);
    assert.match(sentMessage, /Читать источник/);
    assert.match(sentMessage, /news\.example\/story/);
    assert.equal(sentPayload.reply_markup?.inline_keyboard, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("Telegram /news groups Rostov first, then national and world news, with no collapsed summaries", async () => {
  const originalFetch = globalThis.fetch;
  let sentMessage = "";
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.includes("api.telegram.org")) {
      const payload = JSON.parse(options.body || "{}");
      sentMessage = payload.text || "";
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    const entries = url.includes("161.ru") || url.includes("news161.ru")
      ? [
          ["В Ростове открыли новый городской парк", "В Ростове-на-Дону открылся городской парк."],
          ["В Таганроге обновили набережную", "В Таганроге завершили благоустройство набережной."]
        ]
      : url.includes("lenta.ru") || url.includes("ria.ru")
        ? [
            ["Правительство объявило о федеральной программе поддержки", "Правительство России утвердило новую программу."],
            ["Центральный банк изменил ключевую ставку", "Центральный банк сообщил о решении."]
          ]
        : url.includes("bbc.co.uk") || url.includes("bbci.co.uk")
          ? [
              ["Международные переговоры продолжатся на следующей неделе", "Участники международных переговоров подтвердили продолжение диалога."],
              ["В Европе представили новый климатический доклад", "Доклад опубликован международной группой исследователей."]
            ]
          : [];
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>${entries.map(([title, description], i) => `<item><title>${title}</title><link>https://news.example/${encodeURIComponent(title)}</link><description>${description}</description><pubDate>${new Date(Date.now() - i * 60000).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;
    return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };
  try {
    const secret = "news-group-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 789, type: "private" }, text: "/news" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.ok(sentMessage.indexOf("Ростов и Ростовская область") < sentMessage.indexOf("Россия"));
    assert.ok(sentMessage.indexOf("Россия") < sentMessage.indexOf("Мир"));
    assert.match(sentMessage, /В Ростове открыли новый городской парк/);
    assert.match(sentMessage, /Правительство объявило о федеральной программе поддержки/);
    assert.match(sentMessage, /Международные переговоры продолжатся на следующей неделе/);
    assert.doesNotMatch(sentMessage, /<blockquote|Подробнее|expandable/);
    assert.ok((sentMessage.match(/\n\d+\. <b>/g) || []).length <= 10);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram Ростов news prioritizes local stories and separates major national additions", async () => {
  const originalFetch = globalThis.fetch;
  let sentMessage = "";
  let sentPayload;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("api.telegram.org")) {
      sentPayload = JSON.parse(options.body || "{}");
      sentMessage = sentPayload.text || "";
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    const url = String(input);
    const entries = url.includes("161.ru/rss")
      ? [
          ["В Ростове ночью убрали снег с центральных улиц", "Коммунальные службы Ростова работали всю ночь."],
          ["Городские службы завершили работы", "В Ростове-на-Дону завершили ремонт дороги после аварии."],
          ["В Кремле рассказали о федеральных мерах поддержки", "Правительство объявило о новых выплатах."]
        ]
      : [
          ["Уральская пенсионерка обманула мошенников", "История из Екатеринбурга."]
        ];
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>${entries.map(([title, description], i) => `<item><title>${title}</title><link>https://news.example/${encodeURIComponent(title)}</link><description>${description}</description><pubDate>${new Date(Date.now() - i * 60000).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;
    return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };
  try {
    const secret = "rostov-news-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 456, type: "private" }, text: "Новости Ростова" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.match(sentMessage, /Новости Ростова-на-Дону/);
    assert.match(sentMessage, /<b>Ростов и Ростовская область<\/b>/);
    assert.match(sentMessage, /<b>В Ростове ночью убрали снег с центральных улиц<\/b>/);
    assert.match(sentMessage, /<b>Городские службы завершили работы<\/b>/);
    assert.match(sentMessage, /<b>Важные новости России<\/b>/);
    assert.match(sentMessage, /Коммунальные службы Ростова работали всю ночь\./);
    assert.match(sentMessage, /Источник:/);
    assert.doesNotMatch(sentMessage, /<blockquote|Подробнее|expandable/);
    assert.match(sentMessage, /Читать источник/);
    assert.equal(sentPayload.reply_markup?.inline_keyboard, undefined);
    assert.doesNotMatch(sentMessage, /Уральская пенсионерка/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Film recommendations are not consumed when Telegram delivery fails", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored ? { key, value: stored, content_type: "application/json" } : null;
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async () => Response.json({ ok: false, description: "test delivery failure" });
  try {
    const secret = "film-failure-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 987, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: false });
    assert.equal(rows.has("recommendations/chat-987.json"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Film recommendation history is committed only after successful Telegram delivery", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored ? { key, value: stored, content_type: "application/json" } : null;
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async () => Response.json({ ok: true, result: { message_id: 1 } });
  try {
    const secret = "film-success-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 988, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const saved = JSON.parse(rows.get("recommendations/chat-988.json"));
    assert.ok(saved.recentIds.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


// Guard the persisted queue/cursor so catalogue discovery can continue past page 12.
test("Film recommendations progressively load and persist TMDB pages", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const requestedPages = [];
  const requestedSorts = [];
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored ? { key, value: stored, content_type: "application/json" } : null;
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("api.themoviedb.org/3/discover/movie")) {
      const page = Number(new URL(target).searchParams.get("page"));
      requestedPages.push(page);
      requestedSorts.push(new URL(target).searchParams.get("sort_by"));
      return Response.json({
        page, total_pages: 500,
        results: Array.from({ length: 20 }, (_, i) => ({
          id: page * 100 + i + 1,
          title: "Тестовый криминальный фильм " + page + "-" + i,
          original_title: "Test Crime Film " + page + "-" + i,
          release_date: "2020-01-01",
          vote_average: 7.1,
          vote_count: 500,
          popularity: 30,
          genre_ids: [80, 53],
          overview: "Тестовое описание"
        }))
      });
    }
    if (target.includes("api.telegram.org")) return Response.json({ ok: true, result: { message_id: 1 } });
    throw new Error("Unexpected request");
  };
  try {
    const secret = "film-pagination-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 989, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", TMDB_API_KEY: "tmdb-test-key", DB: db });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.ok(requestedPages.includes(1));
    const saved = JSON.parse(rows.get("recommendations/chat-989.json"));
    assert.equal(saved.tmdbNextPageFilm, 2);
    assert.ok(Array.isArray(saved.tmdbQueueFilm));
    assert.ok(saved.tmdbQueueFilm.length > 0);
    assert.equal(saved.tmdbTotalPagesFilm, 500);

    rows.set("recommendations/chat-990.json", JSON.stringify({
      recentIds: [], recentTitleKeys: [], watchedKeys: [], dislikedKeys: [], recommendationMeta: {},
      tmdbQueueFilm: [], tmdbQueueSeries: [], tmdbNextPageFilm: 2, tmdbNextPageSeries: 1,
      tmdbTotalPagesFilm: 500, tmdbTotalPagesSeries: 500
    }));
    const secondResponse = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 990, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", TMDB_API_KEY: "tmdb-test-key", DB: db });
    assert.equal(secondResponse.status, 200);
    assert.deepEqual(await secondResponse.json(), { ok: true });
    assert.ok(requestedPages.includes(2));
    const continued = JSON.parse(rows.get("recommendations/chat-990.json"));
    assert.equal(continued.tmdbNextPageFilm, 3);
    assert.ok(continued.tmdbQueueFilm.length > 0);

    rows.set("recommendations/chat-991.json", JSON.stringify({
      recentIds: [], recentTitleKeys: [], watchedKeys: [], dislikedKeys: [], recommendationMeta: {},
      tmdbQueueFilm: [], tmdbQueueSeries: [], tmdbNextPageFilm: 501, tmdbNextPageSeries: 1,
      tmdbTotalPagesFilm: 500, tmdbTotalPagesSeries: 500
    }));
    const thirdResponse = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 991, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", TMDB_API_KEY: "tmdb-test-key", DB: db });
    assert.equal(thirdResponse.status, 200);
    assert.deepEqual(await thirdResponse.json(), { ok: true });
    assert.ok(requestedSorts.includes("popularity.desc"));
    const expanded = JSON.parse(rows.get("recommendations/chat-991.json"));
    assert.equal(expanded.tmdbLaneIndexFilm, 2);
    assert.equal(expanded.tmdbLaneCursorFilm.popular.page, 2);
    assert.ok(expanded.tmdbQueueFilm.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Film history excludes the same title and year without hiding a different remake", () => {
  const watched = new Set(["the ninth gate|1999", "the ninth gate|1999"]);
  assert.equal(isWatchedDynamic({ title: "Девятые врата", originalTitle: "The Ninth Gate", year: "1999" }, watched), true);
  assert.equal(isWatchedDynamic({ title: "The Ninth Gate", originalTitle: "The Ninth Gate", year: "2025" }, watched), false);
  assert.equal(isWatchedDynamic({ title: "Другое название", originalTitle: "The Ninth Gate", year: "1999" }, watched), true);
});


test("Spotify recommendations retain feedback buttons and commit history only after delivery", async () => {
  const originalFetch = globalThis.fetch;
  const makeDb = () => {
    const rows = new Map();
    return {
      rows,
      prepare() {
        let key = "";
        let value = "";
        return {
          bind(...args) { key = args[0]; value = args[1]; return this; },
          async first() {
            const stored = rows.get(key);
            return stored ? { key, value: stored, content_type: "application/json" } : null;
          },
          async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
        };
      }
    };
  };

  for (const deliveryOk of [false, true]) {
    const db = makeDb();
    const telegramPayloads = [];
    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(String(input));
      if (url.hostname === "accounts.spotify.com") return Response.json({ access_token: "mock-access-token" });
      if (url.hostname === "api.telegram.org") {
        telegramPayloads.push(JSON.parse(options.body || "{}"));
        return Response.json(deliveryOk
          ? { ok: true, result: { message_id: 1 } }
          : { ok: false, description: "mock delivery failure" });
      }
      if (url.hostname === "api.spotify.com") {
        if (url.pathname === "/v1/me/top/artists") {
          return Response.json({ items: [{ id: "artistgojira", name: "Gojira", genres: ["progressive metal"] }] });
        }
        if (url.pathname === "/v1/me/top/tracks" || url.pathname === "/v1/me/player/recently-played") {
          return Response.json({ items: [] });
        }
        if (url.pathname === "/v1/me/tracks" || url.pathname === "/v1/me/albums") {
          return Response.json({ items: [], next: null });
        }
        if (/^\/v1\/artists\//.test(url.pathname)) return Response.json({ genres: [] });
        if (url.pathname === "/v1/search") {
          const query = url.searchParams.get("q") || "";
          const artistMatch = query.match(/^artist:"(.+)"$/);
          if (artistMatch) {
            const artistName = artistMatch[1];
            const slug = artistName.toLowerCase().replace(/[^a-z0-9]/g, "");
            const artistId = "artist" + slug;
            return Response.json({
              tracks: { items: [{
                id: "track" + slug,
                uri: "spotify:track:track" + slug,
                name: artistName + " test track",
                artists: [{ id: artistId, name: artistName }],
                album: { name: "Test album", release_date: "2026-01-01" },
                external_urls: { spotify: "https://open.spotify.com/track/track" + slug }
              }] }
            });
          }
          return Response.json({
            tracks: { items: Array.from({ length: 8 }, (_, index) => ({
              id: "discovery-track-" + index,
              uri: "spotify:track:discovery-track-" + index,
              name: "Discovery test track " + index,
              artists: [{ id: "discovery-artist-" + index, name: "Discovery Artist " + index }],
              album: { name: "Discovery album", release_date: "2026-01-01" },
              external_urls: { spotify: "https://open.spotify.com/track/discovery-track-" + index }
            })) }
          });
        }
      }
      return Response.json({ artists: [], data: [] });
    };

    try {
      const secret = "spotify-delivery-test-secret";
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
      const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
        body: JSON.stringify({
          message: { chat: { id: 321, type: "private" }, text: "персональные рекомендации" }
        })
      }), {
        CRON_SECRET: secret,
        TELEGRAM_BOT_TOKEN: "test-token",
        SPOTIFY_CLIENT_ID: "test-client",
        SPOTIFY_CLIENT_SECRET: "test-secret",
        SPOTIFY_REFRESH_TOKEN: "test-refresh",
        DB: db
      });

      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, deliveryOk);
      assert.equal(telegramPayloads.length, deliveryOk ? 10 : 1);
      for (const payload of telegramPayloads) {
        assert.equal(payload.reply_markup.inline_keyboard.length, 1);
        assert.equal(payload.reply_markup.inline_keyboard[0].length, 2);
        assert.doesNotMatch(payload.text, /tg-spoiler/);
      }
      const saved = db.rows.get("music-recommendations/chat-321.json");
      if (deliveryOk) {
        assert.ok(saved);
        assert.ok(JSON.parse(saved).recentTrackIds.length > 0);
        assert.ok(Object.keys(JSON.parse(saved).trackMeta).length > 0);
      } else {
        assert.equal(saved, undefined);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});


test("Music feedback accepts Deezer fallback track IDs", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  rows.set("music-recommendations/chat-321.json", JSON.stringify({
    recentTrackIds: ["deezer-123"],
    recentTrackKeys: ["another life|motionless in white"],
    feedback: {},
    trackMeta: {
      "deezer-123": {
        name: "Another Life",
        artists: "Motionless In White",
        primaryArtist: "Motionless In White",
        genres: ["Metalcore"],
        genreSources: ["Altwall"]
      }
    }
  }));
  const db = {
    prepare() {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          const value = rows.get(args[0]);
          return value ? { key: args[0], value, content_type: "application/json" } : null;
        },
        async run() { rows.set(args[0], args[1]); return { meta: { changes: 1 } }; }
      };
    }
  };
  let callbackAnswer = "";
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(options.body || "{}");
    if (String(url).includes("answerCallbackQuery")) callbackAnswer = payload.text || "";
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "music-deezer-feedback-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "music-callback-1",
          data: "mf:l:deezer-123",
          message: { chat: { id: 321, type: "private" } }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
    assert.equal(response.status, 200);
    assert.match(callbackAnswer, /Учту/);
    const saved = JSON.parse(rows.get("music-recommendations/chat-321.json"));
    assert.equal(saved.feedback["deezer-123"].vote, "like");
    assert.equal(saved.feedback["deezer-123"].primaryArtist, "Motionless In White");
    assert.deepEqual(saved.feedback["deezer-123"].genres, ["Metalcore"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Telegram /help gives a short, grouped guide and removes the bulky reply keyboard", async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (_url, options = {}) => {
    sentPayload = JSON.parse(options.body || "{}");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "help-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 123, type: "private" }, text: "/help" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.match(sentPayload.text, /Главное меню/);
    const buttons = sentPayload.reply_markup.inline_keyboard.flat().map(button => button.text);
    assert.ok(buttons.includes("🎬 Кино"));
    assert.ok(buttons.includes("🎸 Музыка"));
    assert.ok(buttons.includes("🛒 Покупки"));
    assert.ok(buttons.includes("📰 Новости"));
    assert.equal(sentPayload.reply_markup.keyboard, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram 'Ещё фильмы' returns the next unseen batch instead of repeating the first batch", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (!sql.includes("SELECT key, value")) return null;
          const value = rows.get(args[0]);
          return value === undefined ? null : { key: args[0], value, content_type: "application/json" };
        },
        async all() { return { results: [] }; },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) rows.set(args[0], args[1]);
          else if (sql.includes("DELETE FROM blob_objects")) rows.delete(args[0]);
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  const sent = [];
  globalThis.fetch = async (_url, options = {}) => {
    sent.push(JSON.parse(options.body || "{}"));
    return Response.json({ ok: true, result: { message_id: sent.length } });
  };
  try {
    const secret = "more-films-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    for (const phrase of ["/film", "Ещё фильмы"]) {
      const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
        body: JSON.stringify({ message: { chat: { id: 987, type: "private" }, text: phrase } })
      }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
      assert.equal(response.status, 200);
    }
    assert.ok(sent.length > 5, "both recommendation batches should be sent as individual messages");
    const firstTitle = sent[0].text.match(/1\. <b>(.*?)<\/b> \(\d{4}\)/)?.[1];
    const secondBatchTitle = sent[5].text.match(/1\. <b>(.*?)<\/b> \(\d{4}\)/)?.[1];
    assert.ok(firstTitle);
    assert.ok(secondBatchTitle);
    assert.notEqual(firstTitle, secondBatchTitle);
    assert.ok(sent.every(payload => payload.reply_markup?.inline_keyboard?.[0]?.length === 2));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("One-tap cinema feedback marks a title watched and excludes it from later batches", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map([[
    "recommendations/chat-987.json",
    JSON.stringify({
      recentIds: [],
      watchedKeys: [],
      dislikedKeys: [],
      recommendationMeta: { "839823": { title: "Трудный день", year: 2014 } }
    })
  ]]);
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (!sql.includes("SELECT key, value")) return null;
          const value = rows.get(args[0]);
          return value === undefined ? null : { key: args[0], value, content_type: "application/json" };
        },
        async all() { return { results: [] }; },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) rows.set(args[0], args[1]);
          else if (sql.includes("DELETE FROM blob_objects")) rows.delete(args[0]);
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  const sent = [];
  let callbackAnswer = "";
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(options.body || "{}");
    if (String(url).includes("answerCallbackQuery")) callbackAnswer = payload.text || "";
    else sent.push(payload);
    return Response.json({ ok: true, result: { message_id: sent.length + 1 } });
  };
  try {
    const secret = "cinema-feedback-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const callbackResponse = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "callback-1",
          data: "cf:w:839823",
          message: { chat: { id: 987, type: "private" } }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
    assert.equal(callbackResponse.status, 200);
    assert.match(callbackAnswer, /Отметил просмотренным/);
    const savedState = JSON.parse(rows.get("recommendations/chat-987.json"));
    assert.ok(savedState.watchedKeys.includes("трудный день|2014"));

    const filmResponse = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 987, type: "private" }, text: "/film" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });
    assert.equal(filmResponse.status, 200);
    assert.equal(sent.length, 5);
    assert.ok(sent.every(payload => payload.reply_markup.inline_keyboard.length >= 1));
    assert.ok(sent.every(payload => payload.reply_markup.inline_keyboard[0].length === 2));
    assert.ok(sent.every(payload => payload.reply_markup.inline_keyboard[0][0].text === "Уже смотрел"));
    assert.ok(sent.every(payload => payload.reply_markup.inline_keyboard[0][1].text === "Не интересно"));
    assert.ok(sent.every(payload => /<b>/.test(payload.text)));
    assert.doesNotMatch(sent.map(payload => payload.text).join("\\n"), /Трудный день/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Ensure the multi-lane catalogue cursor remains covered by the CI suite.


test("Telegram routes /yandex_sync to the music handler instead of the unsupported-intent fallback", async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (_url, options = {}) => {
    sentPayload = JSON.parse(options.body || "{}");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "yandex-sync-route-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 123, type: "private" }, text: "/yandex_sync" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: { prepare() { return { bind() { return this; }, async first() { return null; } }; } } });
    assert.equal(response.status, 200);
    assert.doesNotMatch(sentPayload.text, /Не совсем понял запрос/);
    assert.match(sentPayload.text, /Яндекс Музыка|синхрониз/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Telegram webhook retries one transient send failure instead of returning 500", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "test-only-secret";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) throw new TypeError("simulated network failure");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { text: "/start", chat: { id: 123, type: "private" } } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    assert.equal(attempts, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("TMDB discovery supports underseen and keyword-targeted cinema lanes", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const requestedUrls = [];
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored ? { key, value: stored, content_type: "application/json" } : null;
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/search/keyword")) {
      return Response.json({ results: [{ id: 12345, name: "Serial Killer" }] });
    }
    if (target.includes("/discover/movie")) {
      requestedUrls.push(target);
      const isUnderseen = new URL(target).searchParams.get("sort_by") === "popularity.desc";
      return Response.json({
        page: 1, total_pages: 1,
        results: [{
          id: isUnderseen ? 777 : 778,
          title: isUnderseen ? "Тихое расследование" : "Охота",
          original_title: isUnderseen ? "Quiet Investigation" : "The Hunt",
          release_date: "2021-01-01",
          vote_average: 6.7,
          vote_count: isUnderseen ? 60 : 500,
          popularity: 12,
          genre_ids: [80, 53],
          overview: isUnderseen ? "A detective reopens a cold case." : "A serial killer investigation."
        }]
      });
    }
    throw new Error("Unexpected request: " + target);
  };
  try {
    const env = { TMDB_API_KEY: "tmdb-test-key" };
    const underseen = await getTmdbPageCandidates("film", 1, env, db, "underseen");
    assert.equal(underseen.items.length, 1);
    assert.equal(underseen.items[0].tmdbId, "777");
    const underseenUrl = new URL(requestedUrls[0]);
    assert.equal(underseenUrl.searchParams.get("vote_count.gte"), "40");
    assert.equal(underseenUrl.searchParams.get("sort_by"), "popularity.desc");

    const serialKiller = await getTmdbPageCandidates("film", 1, env, db, "serialKiller");
    assert.equal(serialKiller.items.length, 1);
    assert.equal(serialKiller.items[0].tmdbId, "778");
    const serialUrl = new URL(requestedUrls[1]);
    assert.equal(serialUrl.searchParams.get("with_keywords"), "12345");
    assert.ok(rows.has("cinema/tmdb-keyword/serial-killer.json"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Cinema catalog deduplicates localized and original titles while preserving Kinopoisk cards", () => {
  const merged = mergeCinemaCandidates([[
    {
      kinopoiskId: "123", title: "Пленницы", originalTitle: "Prisoners",
      year: "2013", type: "film", kpRating: 7.8,
      description: "Тяжёлый детектив о похищении."
    }
  ], [
    {
      recommendationId: "tmdb:film:12345", tmdbId: "12345",
      tmdbUrl: "https://www.themoviedb.org/movie/12345",
      title: "Prisoners", originalTitle: "Prisoners",
      year: "2013", type: "film", tmdbRating: 8.1,
      voteCount: 9000, genreIds: [80, 53], overview: "A kidnapping investigation."
    }
  ]]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].kinopoiskId, "123");
  assert.equal(merged[0].kpRating, 7.8);
  assert.equal(merged[0].tmdbId, "12345");
  assert.equal(merged[0].voteCount, 9000);
});


test("Film recommendation batch has an inline More button and callback sends the next unseen batch", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (!sql.includes("SELECT key, value")) return null;
          const value = rows.get(args[0]);
          return value === undefined ? null : { key: args[0], value, content_type: "application/json" };
        },
        async all() { return { results: [] }; },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) rows.set(args[0], args[1]);
          else if (sql.includes("DELETE FROM blob_objects")) rows.delete(args[0]);
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  const sent = [];
  const callbackAnswers = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(options.body || "{}");
    if (String(url).includes("answerCallbackQuery")) callbackAnswers.push(payload.text || "");
    else sent.push(payload);
    return Response.json({ ok: true, result: { message_id: sent.length + 1 } });
  };
  try {
    const secret = "film-inline-more-button-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const post = (body) => handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify(body)
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });

    const first = await post({ message: { chat: { id: 986, type: "private" }, text: "/film" } });
    assert.equal(first.status, 200);
    const firstBatch = sent.slice();
    assert.ok(firstBatch.length >= 1);
    const moreButton = firstBatch[firstBatch.length - 1].reply_markup.inline_keyboard.flat()
      .find(button => button.text === "Ещё фильмы");
    assert.ok(moreButton, "the last film card must contain an inline More button");
    assert.equal(moreButton.callback_data, "cf:m:f");

    const extractCardTitle = payload => {
      const match = payload.text.match(/\d+\. <b>/);
      if (!match) return "";
      const start = match.index + match[0].length;
      return payload.text.slice(start, payload.text.indexOf("</b>", start));
    };
    const firstTitles = firstBatch.map(extractCardTitle).filter(Boolean);
    const second = await post({
      callback_query: {
        id: "more-films-callback",
        data: moreButton.callback_data,
        message: { chat: { id: 986, type: "private" } }
      }
    });
    assert.equal(second.status, 200);
    const secondBatch = sent.slice(firstBatch.length);
    assert.ok(secondBatch.length >= 1, "callback must send another recommendation batch");
    const secondTitles = secondBatch.map(extractCardTitle).filter(Boolean);
    assert.ok(secondTitles.length >= 1);
    assert.ok(secondTitles.every(title => !firstTitles.includes(title)), "next batch must not repeat the first batch");
    assert.ok(callbackAnswers.some(answer => /следующую подборку/i.test(answer)));
    assert.ok(secondBatch[secondBatch.length - 1].reply_markup.inline_keyboard.flat()
      .some(button => button.text === "Ещё фильмы"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram command list exposes only main sections, not a long flat command list", () => {
  assert.deepEqual(TELEGRAM_BOT_COMMANDS.map(item => item.command), [
    "start", "menu", "help", "news", "music", "cinema", "shop"
  ]);
  assert.ok(TELEGRAM_BOT_COMMANDS.every(item => item.description.length <= 32));
});

test("Telegram /menu shows six clean top-level sections without mixing in individual actions", async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (url, options = {}) => {
    sentPayload = JSON.parse(options.body || "{}");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "hierarchical-menu-home-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({ message: { chat: { id: 456, type: "private" }, text: "/menu" } })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    assert.match(sentPayload.text, /Главное меню/);
    const buttons = sentPayload.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map(button => button.text), [
      "📰 Новости", "🎸 Музыка", "🎬 Кино", "🛒 Покупки", "👤 Мой профиль", "⚙️ Настройки и помощь"
    ]);
    assert.deepEqual(sentPayload.reply_markup.inline_keyboard[0][0], { text: "📰 Новости", callback_data: "mm:news" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram menu section callback edits the current message to show detailed commands", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body || "{}") });
    return Response.json({ ok: true, result: { message_id: 7 } });
  };
  try {
    const secret = "hierarchical-menu-section-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "menu-music-section",
          data: "mm:music",
          message: { message_id: 77, chat: { id: 456, type: "private" } }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    const edit = calls.find(call => call.url.includes("/editMessageText"));
    assert.ok(edit);
    assert.equal(edit.payload.message_id, 77);
    assert.match(edit.payload.text, /Музыка/);
    const buttons = edit.payload.reply_markup.inline_keyboard.flat().map(button => button.text);
    assert.ok(buttons.includes("Музыкальные новости"));
    assert.ok(buttons.includes("Рекомендации"));
    assert.ok(buttons.includes("Синхр. Яндекс Музыки"));
    assert.ok(buttons.includes("↩️ Все разделы"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram profile and settings sections open their own detailed submenus", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body || "{}") });
    return Response.json({ ok: true, result: true });
  };
  try {
    const secret = "hierarchical-profile-settings-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    for (const [section, expected] of [
      ["profile", ["Посмотреть мой профиль", "Связать Telegram и Алису", "Забыть мои предпочтения", "↩️ Все разделы"]],
      ["settings", ["Полный дайджест", "Показать главное меню"]]
    ]) {
      calls.length = 0;
      const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
        body: JSON.stringify({
          callback_query: {
            id: "menu-" + section,
            data: "mm:" + section,
            message: { message_id: 79, chat: { id: 456, type: "private" } }
          }
        })
      }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
      assert.equal(response.status, 200);
      const edit = calls.find(call => call.url.includes("/editMessageText"));
      assert.ok(edit, section + " section should edit the existing menu message");
      assert.deepEqual(edit.payload.reply_markup.inline_keyboard.flat().map(button => button.text), expected);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram section callback falls back to a new inline menu message if editing the old message fails", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const method = String(url).split("/").pop();
    const payload = JSON.parse(options.body || "{}");
    calls.push({ method, payload });
    if (method === "editMessageText") {
      return Response.json({ ok: false, description: "message to edit not found" }, { status: 400 });
    }
    return Response.json({ ok: true, result: { message_id: calls.length } });
  };
  try {
    const secret = "menu-fallback-test-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "menu-fallback",
          data: "mm:music",
          message: { message_id: 999, chat: { id: 456, type: "private" } }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.delivery, "new_message");
    const sent = calls.find(call => call.method === "sendMessage");
    assert.ok(sent);
    assert.match(sent.payload.text, /Музыка/);
    assert.ok(sent.payload.reply_markup.inline_keyboard.flat().some(button => button.text === "Рекомендации"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram detailed menu action runs the selected command without typing slash syntax", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body || "{}") });
    return Response.json({ ok: true, result: { message_id: calls.length } });
  };
  try {
    const secret = "hierarchical-menu-action-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "menu-music-profile",
          data: "mm:run:music_profile",
          message: { message_id: 78, chat: { id: 456, type: "private" } }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token" });
    assert.equal(response.status, 200);
    const sent = calls.find(call => call.url.includes("/sendMessage"));
    assert.ok(sent);
    assert.match(sent.payload.text, /Общий музыкальный профиль Spotify \+ Яндекс Музыка/);
    assert.match(sent.payload.text, /Яндекс Музыка: не подключена/);
    assert.equal(sent.payload.chat_id, 456);
    assert.equal(sent.payload.reply_markup, undefined, "do not add a persistent bottom keyboard to inline menu replies");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Telegram menu-only endpoint updates command scopes without changing the webhook", async () => {
  const originalFetch = globalThis.fetch;
  const methods = [];
  globalThis.fetch = async (url, options = {}) => {
    methods.push(String(url).split("/").pop());
    const payload = JSON.parse(options.body || "{}");
    if (methods.at(-1) === "setMyCommands") {
      assert.deepEqual(payload.commands.map(item => item.command), [
        "start", "menu", "help", "news", "music", "cinema", "shop"
      ]);
    }
    if (methods.at(-1) === "setChatMenuButton") {
      assert.deepEqual(payload.menu_button, { type: "commands" });
    }
    return Response.json({ ok: true, result: true });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/telegram-menu", {
      method: "POST",
      headers: { authorization: "Bearer 123:test-token" }
    }), { TELEGRAM_BOT_TOKEN: "bot123:test-token" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, commandCount: 7, menuButton: "commands" });
    assert.deepEqual(methods, ["setMyCommands", "setChatMenuButton"]);
    assert.equal(methods.includes("setWebhook"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram menu-only endpoint rejects unauthorized changes", async () => {
  const response = await worker.fetch(new Request("https://worker.example/api/telegram-menu", {
    method: "POST"
  }), { CRON_SECRET: "menu-test-secret", TELEGRAM_BOT_TOKEN: "bot123:test-token" });
  assert.equal(response.status, 401);
});

test("Telegram profile commands save explicit preferences and issue a one-time Alice link code", async () => {
  const originalFetch = globalThis.fetch;
  const db = createProfileDb();
  const sent = [];
  globalThis.fetch = async (_url, options = {}) => {
    sent.push(JSON.parse(options.body || "{}"));
    return Response.json({ ok: true, result: { message_id: sent.length } });
  };
  try {
    const secret = "shared-profile-telegram-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const sendCommand = async text => handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        message: { chat: { id: 456, type: "private" }, from: { id: 456 }, text }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db });

    const remember = await sendCommand("/remember люблю мрачные детективы без мистики");
    assert.equal(remember.status, 200);
    assert.match(sent.at(-1).text, /Запомнил/);
    const directRemember = await sendCommand("Люблю Gojira");
    assert.equal(directRemember.status, 200);
    assert.match(sent.at(-1).text, /Запомнил/);
    const profile = await sendCommand("/profile");
    assert.equal(profile.status, 200);
    assert.match(sent.at(-1).text, /мрачные детективы без мистики/);
    assert.match(sent.at(-1).text, /Gojira/);
    const link = await sendCommand("/link_alice");
    assert.equal(link.status, 200);
    assert.match(sent.at(-1).text, /Связь Telegram и Алисы/);
    assert.match(sent.at(-1).text, /[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/);
    assert.equal(db.codes.size, 1);
    assert.ok(db.events.some(event => event.event_type === "preference_updated"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Telegram owner-only self-test reports bot API, production webhook, D1 and music menu routing", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const payload = JSON.parse(options.body || "{}");
    calls.push({ method: url.pathname.split("/").pop(), payload });
    if (url.pathname.endsWith("/getMe")) {
      return Response.json({ ok: true, result: { id: 777, username: "MyMetalAssistantBot" } });
    }
    if (url.pathname.endsWith("/getWebhookInfo")) {
      return Response.json({
        ok: true,
        result: {
          url: "https://personal-assistant.b0r0vlev33.workers.dev/api/telegram-webhook",
          pending_update_count: 0
        }
      });
    }
    if (url.pathname.endsWith("/sendMessage")) {
      return Response.json({ ok: true, result: { message_id: 55 } });
    }
    return Response.json({ ok: false, description: "unexpected method" }, { status: 404 });
  };
  const db = { prepare() { return { async first() { return { ok: 1 }; } }; } };
  try {
    const secret = "telegram-selftest-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        message: { chat: { id: 123, type: "private" }, from: { id: 123 }, text: "/selftest" }
      })
    }), {
      CRON_SECRET: secret,
      TELEGRAM_BOT_TOKEN: "test-token",
      TELEGRAM_CHAT_ID: "123",
      DB: db
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, selfTest: "sent" });
    assert.deepEqual(calls.map(call => call.method), ["getMe", "getWebhookInfo", "sendMessage"]);
    assert.match(calls[2].payload.text, /6 из 6/);
    assert.match(calls[2].payload.text, /Production webhook/);
    assert.match(calls[2].payload.text, /Menu sections/);
    assert.match(calls[2].payload.text, /Menu buttons/);
    assert.match(calls[2].payload.text, /40 кнопок/);
    assert.match(calls[2].payload.text, /Command handlers/);
    assert.match(calls[2].payload.text, /профиль, предпочтения и история не изменялись/);
    assert.equal(calls[2].payload.reply_markup.inline_keyboard[0][0].callback_data, "st:ping");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram self-test command is denied to chats other than the configured owner", async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    sentPayload = JSON.parse(options.body || "{}");
    assert.ok(url.pathname.endsWith("/sendMessage"));
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const secret = "telegram-selftest-denied-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        message: { chat: { id: 456, type: "private" }, from: { id: 456 }, text: "/selftest" }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "123" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, selfTest: "forbidden" });
    assert.match(sentPayload.text, /только владельцу/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram self-test button callback is owner-only and confirms callback delivery", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const payload = JSON.parse(options.body || "{}");
    calls.push({ method: url.pathname.split("/").pop(), payload });
    return Response.json({ ok: true, result: { message_id: 2 } });
  };
  try {
    const secret = "telegram-selftest-callback-secret";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
      body: JSON.stringify({
        callback_query: {
          id: "selftest-callback",
          data: "st:ping",
          from: { id: 123 },
          message: { chat: { id: 123, type: "private" }, message_id: 50 }
        }
      })
    }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "123" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, selfTestCallback: true });
    assert.deepEqual(calls.map(call => call.method), ["answerCallbackQuery", "sendMessage"]);
    assert.match(calls[1].payload.text, /callback/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Authenticated production Telegram self-test sends a report to the existing owner chat", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = url.pathname.split("/").pop();
    calls.push({ method, payload: options.body ? JSON.parse(options.body) : null });
    if (method === "getMe") return Response.json({ ok: true, result: { id: 777, username: "MyMetalAssistantBot" } });
    if (method === "getWebhookInfo") return Response.json({
      ok: true,
      result: { url: "https://personal-assistant.b0r0vlev33.workers.dev/api/telegram-webhook", pending_update_count: 0 }
    });
    if (method === "sendMessage") return Response.json({ ok: true, result: { message_id: 91 } });
    return Response.json({ ok: false, description: "unexpected method" }, { status: 404 });
  };
  const db = { prepare() { return { async first() { return { ok: 1 }; } }; } };
  try {
    const response = await worker.fetch(new Request("https://personal-assistant.b0r0vlev33.workers.dev/api/telegram-selftest", {
      method: "POST",
      headers: { authorization: "Bearer production-bot-token" }
    }), {
      TELEGRAM_BOT_TOKEN: "production-bot-token",
      TELEGRAM_CHAT_ID: "123",
      DB: db
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, sent: true });
    assert.deepEqual(calls.map(call => call.method), ["getMe", "getWebhookInfo", "sendMessage"]);
    assert.match(calls[2].payload.text, /6 из 6/);
    assert.equal(calls[2].payload.chat_id, "123");
    assert.equal(calls[2].payload.reply_markup.inline_keyboard[0][0].callback_data, "st:ping");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Production Telegram self-test endpoint rejects requests without the existing bot token", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({ ok: true }); };
  try {
    const response = await worker.fetch(new Request("https://personal-assistant.b0r0vlev33.workers.dev/api/telegram-selftest", {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" }
    }), { TELEGRAM_BOT_TOKEN: "production-bot-token" });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false, error: "Unauthorized" });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("All 26 inline menu actions, including all eleven music commands, reach their handlers and send responses in isolation", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let messageId = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const payload = options.body ? JSON.parse(options.body) : {};
    if (url.hostname === "api.telegram.org") {
      const method = url.pathname.split("/").pop();
      calls.push({ method, payload });
      return Response.json({ ok: true, result: { message_id: ++messageId } });
    }
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Тестовая публикация для изолированной проверки</title><link>https://news.example/test</link><description>Тестовый материал.</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
    return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };

  const actions = [
    "news", "top", "rostov", "rock", "music_today", "cinema_today",
    "music_recommend", "music_profile", "music_catalog", "music_ru", "music_foreign",
    "similar", "familiar", "expand", "yandex_sync", "spotify_connect",
    "film", "series", "recommend", "products", "compare", "coupons",
    "digest", "profile", "link_alice", "forget"
  ];
  const expectedContent = {
    news: /Новости сегодня/i,
    top: /Топ-10 новостей/i,
    rostov: /Новости Ростова|не нашёл подтверждённых новостей/i,
    rock: /Рок-афиша Ростова/i,
    music_today: /Тяжёлая музыка/i,
    cinema_today: /Кино/i,
    music_recommend: /Spotify|музык|подбор|трек/i,
    music_profile: /Spotify|музык|профил/i,
    music_catalog: /каталог|исполнител|жанр|статистик/i,
    music_ru: /Spotify|музык|подбор|трек/i,
    music_foreign: /Spotify|музык|подбор|трек/i,
    similar: /исполнител|трек|Spotify/i,
    familiar: /Spotify|музык|подбор|трек/i,
    expand: /Spotify|музык|подбор|трек/i,
    yandex_sync: /Яндекс Музык|Spotify|подключ/i,
    spotify_connect: /Подключение Spotify/i,
    film: /Подборка|Фильм|Кино/i,
    series: /Подборка|Сериал|Кино/i,
    recommend: /Подборка|Фильм|Сериал|Кино/i,
    products: /Ozon|товар/i,
    compare: /сравнить|товар|Ozon/i,
    coupons: /промокод|купон/i,
    digest: /Дайджест дня/i,
    profile: /профиль/i,
    link_alice: /Связь Telegram и Алисы/i,
    forget: /Удалить все сохранённые предпочтения/i
  };

  try {
    for (const action of actions) {
      const db = createProfileDb();
      const secret = "isolated-menu-action-secret";
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
      const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const before = calls.length;
      const pending = [];
      const response = await handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": signature
        },
        body: JSON.stringify({
          callback_query: {
            id: "menu-action-" + action,
            data: "mm:run:" + action,
            from: { id: 123 },
            message: { message_id: 50, chat: { id: 123, type: "private" } }
          }
        })
      }), {
        CRON_SECRET: secret,
        TELEGRAM_BOT_TOKEN: "isolated-test-token",
        TELEGRAM_CHAT_ID: "123",
        PUBLIC_BASE_URL: "https://worker.example",
        DB: db
      }, { waitUntil(promise) { pending.push(promise); } });

      assert.equal(response.status, 200, action + " callback should be accepted");
      const payload = await response.json();
      assert.equal(payload.menuAction, action);
      assert.equal(payload.queued, true);
      await Promise.all(pending);

      const actionCalls = calls.slice(before);
      assert.ok(actionCalls.some(call => call.method === "answerCallbackQuery"), action + " should acknowledge its button");
      const responseMessage = actionCalls.filter(call => call.method === "sendMessage").at(-1)?.payload || {};
      assert.ok(typeof responseMessage.text === "string" && responseMessage.text.trim().length >= 20, action + " should return useful text, not an empty acknowledgement");
      assert.match(responseMessage.text, expectedContent[action], action + " should return content matching its menu label");
      if (action === "forget") {
        assert.equal(responseMessage.reply_markup.inline_keyboard[0][0].callback_data, "pf:forget:confirm");
        assert.equal(responseMessage.reply_markup.inline_keyboard[0][1].callback_data, "pf:forget:cancel");
      }
      assert.equal(
        actionCalls.some(call => /Не удалось выполнить команду/.test(String(call.payload.text || ""))),
        false,
        action + " should not fall into the generic command-failure response"
      );
    }
    const musicActions = actions.filter(action => [
      "music_today", "music_recommend", "music_profile", "music_catalog", "music_ru",
      "music_foreign", "similar", "familiar", "expand", "yandex_sync", "spotify_connect"
    ].includes(action));
    assert.equal(musicActions.length, 11, "all eleven music menu commands must be exercised");
    assert.equal(actions.length, 26);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("TMDB cinema discovery accepts ratings from 5.0 and rejects lower-rated or supernatural titles", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const requested = [];
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored ? { key, value: stored, content_type: "application/json" } : null;
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async url => {
    const target = String(url);
    if (!target.includes("/discover/movie")) throw new Error("Unexpected request: " + target);
    requested.push(target);
    return Response.json({
      page: 1, total_pages: 1,
      results: [
        { id: 501, title: "Ровно пять", original_title: "Exactly Five", release_date: "2020-01-01", vote_average: 5.0, vote_count: 500, popularity: 12, genre_ids: [80, 53], overview: "A detective investigates a disappearance." },
        { id: 502, title: "Ниже порога", original_title: "Below Five", release_date: "2020-01-01", vote_average: 4.9, vote_count: 500, popularity: 12, genre_ids: [80, 53], overview: "A detective investigates a disappearance." },
        { id: 503, title: "Призрачное дело", original_title: "Ghost Case", release_date: "2020-01-01", vote_average: 7.2, vote_count: 500, popularity: 12, genre_ids: [80, 53], overview: "A detective investigates a murder involving a ghost." }
      ]
    });
  };
  try {
    const result = await getTmdbPageCandidates("film", 1, { TMDB_API_KEY: "tmdb-test-key" }, db, "crime");
    assert.equal(new URL(requested[0]).searchParams.get("vote_average.gte"), "5.0");
    assert.deepEqual(result.items.map(item => item.tmdbId), ["501"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Telegram menu asks for confirmation before deleting saved preferences", async () => {
  const originalFetch = globalThis.fetch;
  const db = createProfileDb();
  const sent = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const payload = JSON.parse(options.body || "{}");
    if (url.pathname.endsWith("/answerCallbackQuery")) return Response.json({ ok: true, result: true });
    sent.push(payload);
    return Response.json({ ok: true, result: { message_id: sent.length } });
  };
  const secret = "menu-forget-confirmation-secret";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const request = (update, context = null) => handleTelegramWebhook(new Request("https://worker.example/api/telegram-webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": signature },
    body: JSON.stringify(update)
  }), { CRON_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-token", DB: db }, context);
  const callback = data => ({
    callback_query: {
      id: "forget-" + data,
      data,
      from: { id: 456 },
      message: { message_id: 90, chat: { id: 456, type: "private" } }
    }
  });

  try {
    await request({ message: { chat: { id: 456, type: "private" }, from: { id: 456 }, text: "/remember люблю мрачные детективы без мистики" } });
    assert.ok(db.events.some(event => event.event_type === "preference_updated"));

    const pending = [];
    const menuResponse = await request(callback("mm:run:forget"), { waitUntil(promise) { pending.push(promise); } });
    assert.equal(menuResponse.status, 200);
    await Promise.all(pending);
    const confirmation = sent.at(-1);
    assert.match(confirmation.text, /Удалить все сохранённые предпочтения/);
    assert.equal(confirmation.reply_markup.inline_keyboard[0][0].callback_data, "pf:forget:confirm");
    assert.equal(confirmation.reply_markup.inline_keyboard[0][1].callback_data, "pf:forget:cancel");
    assert.equal(db.events.some(event => event.event_type === "preferences_removed"), false);

    const cancel = await request(callback("pf:forget:cancel"));
    assert.deepEqual(await cancel.json(), { ok: true, preferencesDeleted: false, cancelled: true });
    assert.equal(db.events.some(event => event.event_type === "preferences_removed"), false);

    const pendingAgain = [];
    await request(callback("mm:run:forget"), { waitUntil(promise) { pendingAgain.push(promise); } });
    await Promise.all(pendingAgain);
    const confirm = await request(callback("pf:forget:confirm"));
    assert.deepEqual(await confirm.json(), { ok: true, preferencesDeleted: true });
    assert.ok(db.events.some(event => event.event_type === "preferences_removed"));
    assert.match(sent.at(-1).text, /Удалил 1/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
