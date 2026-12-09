import test from "node:test";
import assert from "node:assert/strict";
import { parseTelegramCouponPosts, syncPublicCouponSources } from "../src/public-coupon-sources.js";

const NOW = new Date("2026-12-09T12:00:00.000Z").getTime();

function post(channel, id, body) {
  return '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="' +
    channel + "/" + id + '"><time datetime="2026-12-09T12:00:00.000Z">12:00</time><div class="tgme_widget_message_text js-message_text" dir="auto">' +
    body + "</div></div></div>";
}

// These fixtures mirror public Telegram post markup and verify source attribution.
// They also cover stale codes and exhausted official promo codes.
// Keep the isolated Cloudflare validation queue independent from any stalled legacy run.
test("public coupon parser extracts Ozon and Yandex codes with source links and expiry", () => {
  const html = [
    post("poblat", 123, "Скидка 20% на наборы. Промокод на скидку 20%: <code>D47BFBCFDC70</code>. Акция доступна для всех пользователей Ozon до 13 декабря."),
    post("yndx_market", 456, "Упс, промокод OLDYMARKET на 500 рублей уже полностью использовали."),
    post("promokodi_yandex_market", 457, "Скидка 20% по промокоду: <code>YMARKET20</code> — скидка на Яндекс Маркете до 13 декабря."),
    post("poblat", 124, "Розыгрыш промокодов! Победителю достанется билет. Промокод: PRIZE123."),
    post("poblat", 125, "С промокодом один заказ дешевле на Ozon."),
    '<div class="tgme_widget_message" data-post="poblat/120"><time datetime="2026-11-20T12:00:00.000Z"></time><div class="tgme_widget_message_text">Промокод: STALE123 скидка 20% на Ozon.</div></div>'
  ].join("");
  const coupons = parseTelegramCouponPosts(html, "poblat", "По Блату", NOW);
  assert.equal(coupons.length, 1);
  assert.equal(coupons[0].code, "D47BFBCFDC70");
  assert.equal(coupons[0].merchant, "Ozon");
  assert.equal(coupons[0].sourceKind, "community");
  assert.equal(coupons[0].sourceUrl, "https://t.me/poblat/123");
  assert.equal(coupons[0].expiresAt, new Date("2026-12-13T23:59:59.999").getTime());
  assert.equal(coupons[0].expiryInferred, false);

  const official = parseTelegramCouponPosts(html, "yndx_market", "Яндекс Маркет", NOW);
  assert.equal(official.length, 0);
  const communityYandex = parseTelegramCouponPosts(html, "promokodi_yandex_market", "Промокоды Яндекс Маркет", NOW);
  assert.equal(communityYandex.length, 1);
  assert.equal(communityYandex[0].code, "YMARKET20");
  assert.equal(communityYandex[0].merchant, "Яндекс Маркет");
  assert.equal(communityYandex[0].sourceKind, "community");
});

test("public coupon sync reads four public previews and persists deduplicated codes", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map();
  const db = {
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
  rows.set("market-coupons/public-sources.json", JSON.stringify({
    items: [
      { code: "ОДИН", merchant: "Ozon", expiresAt: NOW + 86400000, sourcePostedAt: NOW, sourceUrl: "https://t.me/poblat/1" },
      { code: "OLD123", merchant: "Ozon", expiresAt: NOW + 86400000, sourcePostedAt: NOW - 8 * 86400000, sourceUrl: "https://t.me/poblat/2" }
    ]
  }));
  globalThis.fetch = async url => {
    const target = String(url);
    if (target.endsWith("/poblat")) return new Response(post("poblat", 123, "Промокод на скидку 20%: D47BFBCFDC70 для всех на Ozon до 13 декабря."));
    if (target.endsWith("/ozonru")) return new Response(post("ozonru", 124, "Промокод: OZON20. Скидка для всех покупателей Ozon."));
    if (target.endsWith("/yndx_market")) return new Response(post("yndx_market", 125, "Упс, промокод OLDYMARKET уже полностью использовали."));
    if (target.endsWith("/promokodi_yandex_market")) return new Response(post("promokodi_yandex_market", 126, "Скидка 20% по промокоду: YMARKET20 для Яндекс Маркета."));
    throw new Error("Unexpected source URL");
  };
  try {
    const result = await syncPublicCouponSources(db, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.scannedSources, 4);
    assert.equal(result.couponsFound, 3);
    assert.equal(result.couponsSaved, 3);
    assert.equal(result.sampleCoupons.length, 3);
    const saved = JSON.parse(rows.get("market-coupons/public-sources.json"));
    assert.deepEqual(saved.items.map(item => item.code).sort(), ["D47BFBCFDC70", "OZON20", "YMARKET20"]);
    assert.equal(saved.items.some(item => item.code === "ОДИН" || item.code === "OLD123"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Trigger validation with the new bounded Cloudflare auth workflow.
