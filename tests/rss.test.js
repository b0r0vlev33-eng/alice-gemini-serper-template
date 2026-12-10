import test from "node:test";
import assert from "node:assert/strict";
import { parseRssXml, RSS_FEEDS } from "../api/_rss.js";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");

test("RSS parser extracts fresh RSS items, source and decoded text", () => {
  const xml = '<?xml version="1.0"?><rss><channel><item><title><![CDATA[Новый альбом &amp; тур]]></title><link>https://example.test/news/1</link><description><![CDATA[<p>Короткое описание &amp; детали.</p>]]></description><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>';
  const items = parseRssXml(xml, "Тестовый портал", { now: NOW, maxAgeHours: 24 });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Новый альбом & тур");
  assert.equal(items[0].snippet, "Короткое описание & детали.");
  assert.equal(items[0].source, "Тестовый портал");
  assert.equal(items[0].link, "https://example.test/news/1");
});

test("RSS parser supports Atom entries and ignores stale or undated items", () => {
  const xml = '<feed><entry><title>Свежая публикация</title><link rel="alternate" href="https://example.test/fresh"/><updated>2026-12-07T11:00:00Z</updated></entry><entry><title>Старая публикация</title><link href="https://example.test/old"/><updated>2026-11-01T11:00:00Z</updated></entry><entry><title>Без даты</title><link href="https://example.test/undated"/></entry></feed>';
  const items = parseRssXml(xml, "Atom", { now: NOW, maxAgeHours: 48 });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Свежая публикация");
});

test("digest uses free RSS feeds for each required topic", () => {
  assert.ok(RSS_FEEDS.music.some(feed => /darkside\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.cinema.some(feed => /kinopoisk\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.news.some(feed => /bbci\.co\.uk/i.test(feed.url)));
  assert.ok(RSS_FEEDS.news.some(feed => /lenta\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.world.some(feed => /rss\.dw\.com/i.test(feed.url)));
  assert.ok(RSS_FEEDS.russia.some(feed => /vesti\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.russia.some(feed => /gazeta\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.russia.some(feed => /rg\.ru/i.test(feed.url)));
  assert.ok(RSS_FEEDS.rostov.some(feed => /news161\.ru\/category\/afisha-rostov\/feed/i.test(feed.url)));
});
