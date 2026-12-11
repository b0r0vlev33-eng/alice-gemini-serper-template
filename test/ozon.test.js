import test from "node:test";
import { scoreCinemaCandidate, scoreMusicDiscoveryTrack } from "../src/recommendation-scoring.js";
import assert from "node:assert/strict";
import {
  buildOzonSearchUrl,
  extractOzonQuery,
  isOzonShoppingIntent,
  parseOzonProductResults,
  searchOzonProducts
} from "../src/ozon-search.js";
import {
  handleOzonEmail,
  isOzonPickupReady,
  isOzonSender,
  parseOzonEmail,
  sendPendingOzonNotifications
} from "../src/ozon-email.js";

function makeDb() {
  const events = new Map();
  const objects = new Map();
  return {
    events,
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
        async all() {
          if (sql.includes("FROM ozon_email_events")) {
            return { results: [...events.values()].filter(item => !item.notified_at).map(item => ({ ...item })) };
          }
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT OR IGNORE INTO ozon_email_events")) {
            if (!events.has(args[0])) events.set(args[0], {
              message_id: args[0], event_type: "pickup_ready", order_ref: args[1], notified_at: null
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE ozon_email_events")) {
            const row = events.get(args[1]);
            if (row && !row.notified_at) row.notified_at = args[0];
            return { meta: { changes: row ? 1 : 0 } };
          }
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

function rawEmail({
  from = "Ozon <noreply@ozon.ru>",
  subject = "Заказ №123456 готов к получению",
  body = "Заказ №123456 ожидает получения в пункте выдачи.",
  messageId = "<ozon-123@example.ozon.ru>"
} = {}) {
  return [
    "From: " + from,
    "To: orders@example.test",
    "Subject: " + subject,
    "Message-ID: " + messageId,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    body
  ].join("\r\n");
}
function emailMessage(raw, from = "noreply@ozon.ru") {
  return {
    from,
    raw: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(raw));
        controller.close();
      }
    })
  };
}

test("Ozon sender validation accepts official subdomains and rejects lookalike domains", () => {
  assert.equal(isOzonSender("Ozon <noreply@ozon.ru>"), true);
  assert.equal(isOzonSender("alerts@mail.ozon.ru"), true);
  assert.equal(isOzonSender("noreply@ozon.ru.fake.test"), false);
  assert.equal(isOzonSender("fake@ozon-notify.ru"), false);
});

test("pickup-ready detection matches only explicit ready-for-pickup wording", () => {
  assert.equal(isOzonPickupReady("Заказ готов к получению", ""), true);
  assert.equal(isOzonPickupReady("", "Заказ поступил в пункт выдачи"), true);
  assert.equal(isOzonPickupReady("Заказ в пути", "Ожидаем поступления"), false);
  assert.equal(isOzonPickupReady("Заказ получен", ""), false);
});

test("Ozon email parser reads headers, message id, and order reference", async () => {
  const parsed = await parseOzonEmail(emailMessage(rawEmail()));
  assert.equal(parsed.from, "Ozon <noreply@ozon.ru>");
  assert.equal(parsed.subject, "Заказ №123456 готов к получению");
  assert.match(parsed.body, /ожидает получения/);
  assert.equal(parsed.id, "<ozon-123@example.ozon.ru>");
  assert.equal(parsed.orderRef, "123456");
});


test("Ozon email parser trusts the original From header when a mailbox forwards the message", async () => {
  const raw = rawEmail();
  const parsed = await parseOzonEmail({
    from: "forwarder@gmail.com",
    raw: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(raw));
        controller.close();
      }
    })
  });
  assert.equal(isOzonSender(parsed.from), true);
});

test("Ozon pickup email is queued and delivered to Telegram exactly once", async () => {
  const db = makeDb();
  const originalFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async (_url, options = {}) => {
    sends++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.chat_id, "777");
    assert.match(payload.text, /заказ готов к получению/i);
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    const env = { DB: db, TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "777" };
    const first = await handleOzonEmail(emailMessage(rawEmail()), env);
    assert.deepEqual(first, { accepted: true, notified: 1 });
    const second = await handleOzonEmail(emailMessage(rawEmail()), env);
    assert.deepEqual(second, { accepted: true, notified: 0 });
    assert.equal(sends, 1);
    assert.ok([...db.events.values()][0].notified_at);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon email is ignored when sender is not Ozon", async () => {
  const result = await handleOzonEmail(emailMessage(rawEmail({ from: "Fake <orders@fake.example>" }), "orders@fake.example"), {});
  assert.deepEqual(result, { ignored: true, reason: "sender" });
});

test("queued Ozon event is delivered after Telegram chat credentials become available", async () => {
  const db = makeDb();
  await db.prepare("INSERT OR IGNORE INTO ozon_email_events").bind("id-1", "998877").run();
  const originalFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => {
    sends++;
    return Response.json({ ok: true });
  };
  try {
    const count = await sendPendingOzonNotifications({ DB: db, TELEGRAM_BOT_TOKEN: "test-token" }, "777");
    assert.equal(count, 1);
    assert.equal(sends, 1);
    assert.ok(db.events.get("id-1").notified_at);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon product parser ranks relevant cards and filters non-product links", () => {
  const products = parseOzonProductResults("Roborock S8 Pro Ultra", [
    {
      title: "Roborock S8 Pro Ultra робот-пылесос 89999 ₽ рейтинг 4,8 1200 отзывов",
      snippet: "Станция самоочистки, влажная уборка.",
      link: "https://www.ozon.ru/product/roborock-s8-pro-ultra-123/"
    },
    {
      title: "Случайный товар",
      snippet: "Совсем другое",
      link: "https://www.ozon.ru/product/random-456/"
    },
    {
      title: "Roborock S8 Pro Ultra",
      snippet: "Дубликат карточки",
      link: "https://ozon.ru/product/roborock-s8-pro-ultra-123/?from=search"
    },
    {
      title: "Робот-пылесос Roborock S8 Pro Ultra",
      snippet: "Другая карточка",
      link: "https://example.com/product/123"
    }
  ], [
    {
      title: "Roborock S8 Pro Ultra отзывы",
      snippet: "Достоинства: мощный. Недостатки: шумит и быстро ломается.",
      link: "https://www.ozon.ru/product/roborock-s8-pro-ultra-123/"
    }
  ]);
  assert.equal(products.length, 1);
  assert.equal(products[0].price, "89 999 ₽");
  assert.equal(products[0].rating, "4.8/5");
  assert.equal(products[0].reviewCount, 1200);
  assert.equal(products[0].negativeSignals.length, 1);
  assert.equal(products[0].positiveSignals.length, 1);
});

test("Ozon search uses Serper product and review searches and returns direct product links", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    calls.push(payload.q);
    const review = payload.q.includes("отзывы");
    return Response.json({
      organic: review
        ? [{
            title: "Roborock S8 Pro Ultra отзывы",
            snippet: "Достоинства: мощный. Недостатки: шумит и быстро ломается.",
            link: "https://www.ozon.ru/product/roborock-s8-pro-ultra-123/"
          }]
        : [{
            title: "Roborock S8 Pro Ultra робот-пылесос 89999 ₽ рейтинг 4,8 1200 отзывов",
            snippet: "Станция самоочистки, влажная уборка.",
            link: "https://www.ozon.ru/product/roborock-s8-pro-ultra-123/"
          }]
    });
  };
  try {
    const result = await searchOzonProducts("Roborock S8 Pro Ultra", { SERPER_API_KEY: "test-key" });
    assert.equal(calls.length, 2);
    assert.match(result, /Подборка Ozon/);
    assert.match(result, /89/);
    assert.match(result, /Открыть карточку Ozon/);
    assert.match(result, /шумит/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon search retries a broader domain query when strict product search returns no cards", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    calls.push(payload.q);
    const isFallback = payload.q.startsWith("ozon.ru ");
    return Response.json({
      organic: isFallback ? [{
        title: "Робот-пылесос Roborock S8 Pro Ultra 89999 ₽",
        snippet: "Станция самоочистки, рейтинг 4,8",
        link: "https://www.ozon.ru/product/roborock-s8-pro-ultra-123/"
      }] : []
    });
  };
  try {
    const result = await searchOzonProducts("Roborock S8 Pro Ultra", { SERPER_API_KEY: "test-key" });
    assert.equal(calls.length, 3);
    assert.match(calls[2], /^ozon\.ru Roborock S8 Pro Ultra/);
    assert.match(result, /Подборка Ozon/);
    assert.match(result, /Открыть карточку Ozon/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon search keeps a direct Ozon link when Ozon and alternate marketplaces are unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 400 });
  try {
    const result = await searchOzonProducts("наушники до 5000", {});
    assert.match(result, /подтверждённые карточки Ozon/i);
    assert.match(result, /https:\/\/www\.ozon\.ru\/search/);
    assert.equal(buildOzonSearchUrl("x y"), "https://www.ozon.ru/search/?text=x%20y");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon search labels Wildberries cards as a separate marketplace when Ozon results are unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search")) {
      return new Response("<rss><channel></channel></rss>", {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (url.startsWith("https://search.wb.ru/exactmatch/")) {
      return Response.json({
        products: [{
          id: 12345,
          brand: "Sony",
          name: "WH-1000XM5 Black",
          sizes: [{ price: { product: 2499000, basic: 2999000 } }],
          reviewRating: 4.7,
          feedbacks: 120
        }]
      });
    }
    throw new Error("Unexpected request: " + url);
  };
  try {
    const result = await searchOzonProducts("Sony WH-1000XM5", {});
    assert.match(result, /Подтверждённых карточек Ozon сейчас нет/);
    assert.match(result, /это другой маркетплейс/);
    assert.match(result, /Wildberries/);
    assert.match(result, /24\s*990\s*₽/);
    assert.match(result, /4\.7\/5/);
    assert.match(result, /120/);
    assert.match(result, /https:\/\/www\.wildberries\.ru\/catalog\/12345/);
    assert.match(result, /Открыть поиск Ozon/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ozon intent recognizer supports the button, natural product descriptions, and explicit budgets", () => {
  assert.equal(isOzonShoppingIntent("Найти на Ozon"), true);
  assert.equal(isOzonShoppingIntent("робот-пылесос до 15000 рублей"), true);
  assert.equal(isOzonShoppingIntent("хочу купить наушники для спорта"), true);
  assert.equal(isOzonShoppingIntent("Музыка сегодня"), false);
  assert.equal(extractOzonQuery("/ozon робот-пылесос до 15000"), "робот-пылесос до 15000");
  assert.equal(extractOzonQuery("найди на озоне смартфон до 20000"), "смартфон до 20000");
});


test("music scoring prefers adjacent artists over generic genre results", () => {
  const preferred = scoreMusicDiscoveryTrack({
    popularity: 48, album: { release_date: "2025-03-01" }, artists: [{ name: "Orbit Culture" }]
  }, ["Orbit Culture", "Mastodon"]);
  const generic = scoreMusicDiscoveryTrack({
    popularity: 48, album: { release_date: "2025-03-01" }, artists: [{ name: "Unrelated Artist" }]
  }, ["Orbit Culture", "Mastodon"]);
  assert.ok(preferred > generic + 15);
});

test("music scoring avoids treating extreme popularity as the only quality signal", () => {
  const discovery = scoreMusicDiscoveryTrack({
    popularity: 48, album: { release_date: "2024-01-01" }, artists: [{ name: "Band A" }]
  });
  const megaHit = scoreMusicDiscoveryTrack({
    popularity: 99, album: { release_date: "2024-01-01" }, artists: [{ name: "Band B" }]
  });
  assert.ok(discovery > megaHit);
});

test("cinema scoring favours crime and thriller with credible ratings", () => {
  const crime = scoreCinemaCandidate({
    voteAverage: 7.3, voteCount: 1800, popularity: 35,
    genreIds: [53, 80, 9648], overview: "A detective investigates a series of murders."
  });
  const fantasy = scoreCinemaCandidate({
    voteAverage: 7.8, voteCount: 1000, popularity: 40,
    genreIds: [14, 878], overview: "A wizard uses magic to fight a demon."
  });
  assert.ok(crime > fantasy);
});

test("cinema scoring penalizes supernatural premises", () => {
  const grounded = scoreCinemaCandidate({
    voteAverage: 7.1, voteCount: 900, popularity: 20,
    genreIds: [53, 80], overview: "Police reopen an unsolved murder case."
  });
  const supernatural = scoreCinemaCandidate({
    voteAverage: 7.8, voteCount: 1200, popularity: 30,
    genreIds: [53, 27], overview: "A haunted house is controlled by a demon."
  });
  assert.ok(grounded > supernatural);
});


test("Ozon shopping intent accepts generic product-help requests and slash aliases", () => {
  for (const phrase of ["Товары", "Подбор товара", "Найди товар", "Помоги выбрать", "Что купить", "/products"]) {
    assert.equal(isOzonShoppingIntent(phrase), true, phrase);
  }
  for (const phrase of ["Товары", "Подбор товара", "Что купить"]) {
    assert.equal(extractOzonQuery(phrase), "");
  }
  assert.equal(extractOzonQuery("найди товар робот-пылесос до 20000"), "робот-пылесос до 20000");
});
