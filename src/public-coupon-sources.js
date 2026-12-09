import { getJson, putJson } from "./d1-store.js";

const PUBLIC_COUPON_KEY = "market-coupons/public-sources.json";
const SOURCES = [
  { username: "poblat", name: "По Блату", kind: "community" },
  { username: "ozonru", name: "Ozon", kind: "official" },
  { username: "yndx_market", name: "Яндекс Маркет", kind: "official" },
  { username: "promokodi_yandex_market", name: "Промокоды Яндекс Маркет", kind: "community" }
];
const MONTHS = {
  января: 0, февраля: 1, марта: 2, апреля: 3, мая: 4, июня: 5,
  июля: 6, августа: 7, сентября: 8, октября: 9, ноября: 10, декабря: 11
};

function isValidPromoCode(value) {
  const code = String(value || "").trim();
  return /\\d/.test(code) || /^[A-Z][A-Z0-9_-]{3,23}$/.test(code);
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|div|li|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function merchantForContext(text) {
  const hasOzon = /(?:^|[^а-я])озон(?:$|[^а-я])|\bozon\b/i.test(text) && !/ozon\s*travel/i.test(text);
  const hasYandex = /яндекс\s*маркет|market\.yandex/i.test(text);
  if (hasOzon && !hasYandex) return "Ozon";
  if (hasYandex && !hasOzon) return "Яндекс Маркет";
  return "";
}

function expiryFromText(text, now, postedAt = now) {
  const relative = text.match(/только сегодня|до конца дня/i);
  if (relative) {
    const end = new Date(postedAt);
    end.setHours(23, 59, 59, 999);
    return { expiresAt: end.getTime(), inferred: false };
  }
  const duration = text.match(/действует\s+(один|два|три|четыре|пять|\d+)\s+дн(?:я|ей)?/i);
  if (duration) {
    const words = { один: 1, два: 2, три: 3, четыре: 4, пять: 5 };
    const days = Number(duration[1]) || words[duration[1].toLocaleLowerCase("ru")] || 1;
    return { expiresAt: postedAt + days * 24 * 60 * 60 * 1000, inferred: false };
  }
  const date = text.match(/(?:действует\s+)?(?:только\s+)?(?:до|по)\s+(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+(20\d{2}))?/i);
  if (date) {
    const year = Number(date[3] || new Date(now).getFullYear());
    const month = MONTHS[date[2].toLocaleLowerCase("ru")];
    return { expiresAt: new Date(year, month, Number(date[1]), 23, 59, 59, 999).getTime(), inferred: false };
  }
  const explicit = text.match(/(?:до|действует\s+до|истекает\s+до)\s*(\d{1,2})[./-](\d{1,2})[./-](20\d{2})/i);
  if (explicit) {
    return { expiresAt: new Date(Number(explicit[3]), Number(explicit[2]) - 1, Number(explicit[1]), 23, 59, 59, 999).getTime(), inferred: false };
  }
  return { expiresAt: postedAt + 7 * 24 * 60 * 60 * 1000, inferred: true };
}

function extractCodes(text) {
  const found = [];
  const pattern = /(?:промокод(?:ом|у)?|промо[ -]?код|код(?:ом)?)(?:\s+(?:на|для)\s+(?:доп\.?\s*)?скидк[уыи]?(?:\s+\d{1,2}\s*%)?)?\s*[:№#-]?\s*[\x60"'«]?([A-ZА-Я0-9][A-ZА-Я0-9_-]{3,23})|(?:активируй(?:те)?|вводи(?:те)?)\s+(?:промокод|код)\s*[:№#-]?\s*[\x60"'«]?([A-ZА-Я0-9][A-ZА-Я0-9_-]{3,23})/giu;
  for (const match of text.matchAll(pattern)) {
    const rawCode = String(match[1] || match[2] || "").replace(/[.,;:!?»"'”]+$/, "");
    const code = rawCode.toUpperCase();
    const looksLikeCode = /\d/.test(rawCode) || /^[A-Z][A-Z0-9_-]{3,23}$/.test(rawCode);
    if (looksLikeCode && !/^(ПРОМОКОД|СКИДКА|АКЦИЯ|КУПОН|БЕСПЛАТНО|WELCOME)$/i.test(code)) {
      found.push({ code, index: match.index || 0 });
    }
  }
  for (const match of text.matchAll(/[\x60']([A-ZА-Я0-9][A-ZА-Я0-9_-]{4,23})[\x60']/gu)) {
    const code = String(match[1] || match[2] || "").replace(/[.,;:!?»"'”]+$/, "").toUpperCase();
    const index = match.index || 0;
    const context = text.slice(Math.max(0, index - 180), Math.min(text.length, index + code.length + 180));
    const looksLikeCode = /\d/.test(code) || /^[A-Z][A-Z0-9_-]{3,23}$/.test(code);
    if (looksLikeCode && /(промокод|купон|код|скидк|акци)/i.test(context) && !found.some(item => item.code === code)) {
      found.push({ code, index });
    }
  }
  return found;
}

export function parseTelegramCouponPosts(html, username, sourceName, now = Date.now()) {
  const source = String(username || "").replace(/^@/, "").toLowerCase();
  const posts = [...String(html || "").matchAll(/data-post=["']([a-z0-9_]+)\/(\d+)["']/gi)];
  const output = [];
  for (let i = 0; i < posts.length; i += 1) {
    const channel = String(posts[i][1]).toLowerCase();
    if (channel !== source) continue;
    const messageId = posts[i][2];
    const end = posts[i + 1]?.index ?? String(html || "").length;
    const block = String(html || "").slice(posts[i].index, end);
    const timeTag = block.match(/<time[^>]*datetime="([^"]+)"/i);
    const parsedPostedAt = timeTag ? Date.parse(timeTag[1]) : now;
    const postedAt = Number.isFinite(parsedPostedAt) ? parsedPostedAt : now;
    if (postedAt > now + 60 * 60 * 1000 || postedAt < now - 14 * 24 * 60 * 60 * 1000) continue;
    const body = block.match(/<div class=["'][^"']*tgme_widget_message_text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (!body) continue;
    const text = decodeHtml(body[1]);
    if (!/(промокод|купон|код\s+(?:на|для)|скидк[аиу]|акци[яи])/i.test(text)) continue;
    if (/(розыгрыш|победител|лотерея|билет\s+участник|участвовать\s+в\s+конкурс|уже\s+полностью\s+использовали|промокод[^.]{0,80}уже\s+использован|код[^.]{0,80}исчерпан|акция\s+завершена)/i.test(text)) continue;
    for (const candidate of extractCodes(text)) {
      const context = text.slice(Math.max(0, candidate.index - 260), Math.min(text.length, candidate.index + candidate.code.length + 360));
      const merchant = merchantForContext(context) || merchantForContext(text) || (source === "promokodi_yandex_market" ? "Яндекс Маркет" : "");
      if (!merchant) continue;
      const expiry = expiryFromText(text, now, postedAt);
      if (expiry.expiresAt < now) continue;
      output.push({
        code: candidate.code,
        merchant,
        description: text.slice(0, 500),
        expiresAt: expiry.expiresAt,
        expiryInferred: expiry.inferred,
        savedAt: now,
        sourcePostedAt: postedAt,
        source: sourceName || ("@" + source),
        sourceUrl: "https://t.me/" + source + "/" + messageId,
        sourceKind: source === "ozonru" || source === "yndx_market" ? "official" : "community"
      });
    }
  }
  return [...new Map(output.map(item => [item.merchant + ":" + item.code, item])).values()];
}

async function fetchChannel(source) {
  const response = await fetch("https://t.me/s/" + source.username, {
    headers: {
      Accept: "text/html",
      "User-Agent": "Mozilla/5.0 (compatible; PersonalAssistant/1.0)"
    },
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) throw new Error("Telegram preview HTTP " + response.status);
  return response.text();
}

export async function syncPublicCouponSources(db, now = Date.now()) {
  if (!db) return { ok: false, error: "D1 is not configured", scannedSources: 0, couponsSaved: 0 };
  const existing = await getJson(db, PUBLIC_COUPON_KEY, { items: [] });
  const retained = (Array.isArray(existing?.items) ? existing.items : [])
    .filter(item =>
      Number(item.expiresAt || 0) >= now &&
      Number(item.sourcePostedAt || 0) >= now - 7 * 24 * 60 * 60 * 1000 &&
      isValidPromoCode(item.code)
    );
  const byKey = new Map(retained.map(item => [String(item.merchant) + ":" + String(item.code).toUpperCase(), item]));
  const results = await Promise.all(SOURCES.map(async source => {
    try {
      const html = await fetchChannel(source);
      const coupons = parseTelegramCouponPosts(html, source.username, source.name, now);
      for (const coupon of coupons) byKey.set(coupon.merchant + ":" + coupon.code, coupon);
      return { source: source.username, status: "ok", couponsFound: coupons.length };
    } catch (error) {
      console.warn("Public coupon source unavailable:", source.username, error?.name || "Error");
      return { source: source.username, status: "unavailable", couponsFound: 0, error: String(error?.message || "fetch failed").slice(0, 120) };
    }
  }));
  const items = [...byKey.values()]
    .sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0))
    .slice(0, 250);
  await putJson(db, PUBLIC_COUPON_KEY, { items, updatedAt: now });
  return {
    ok: results.some(item => item.status === "ok"),
    scannedSources: results.filter(item => item.status === "ok").length,
    couponsFound: results.reduce((sum, item) => sum + item.couponsFound, 0),
    couponsSaved: items.length,
    sources: results,
    sampleCoupons: items.slice(0, 10).map(item => ({
      code: item.code,
      merchant: item.merchant,
      source: item.source,
      sourceUrl: item.sourceUrl,
      expiresAt: item.expiresAt
    }))
  };
}
