import test from "node:test";
import assert from "node:assert/strict";
import { extractFreeProviders, identifyNewFreeAvailability, buildWeeklyFreeCinemaMessage, buildWeeklyCinemaDiscoverParams, handleWeeklyFreeCinema } from "../src/weekly-free-cinema.js";
import worker from "../src/worker.js";

test("free cinema availability includes only free and ad-supported providers", () => {
  const regions = extractFreeProviders({ results: {
    DE: {
      link: "https://www.justwatch.com/de/film/example",
      free: [{ provider_id: 1, provider_name: "ARD Mediathek" }],
      ads: [{ provider_id: 2, provider_name: "Pluto TV" }],
      flatrate: [{ provider_id: 3, provider_name: "Netflix" }],
      rent: [{ provider_id: 4, provider_name: "Apple TV" }]
    },
    RU: {
      link: "https://www.justwatch.com/ru/film/example",
      free: [],
      ads: [{ provider_id: 5, provider_name: "VK Видео" }],
      flatrate: [{ provider_id: 6, provider_name: "Кинопоиск" }]
    }
  }});
  assert.equal(regions.length, 2);
  assert.deepEqual(regions[0].providers.map(item => item.name), ["ARD Mediathek", "Pluto TV"]);
  assert.deepEqual(regions[1].providers.map(item => item.name), ["VK Видео"]);
  assert.equal(regions[0].url, "https://www.justwatch.com/de/film/example");
});

test("weekly report detects new free availability compared with the previous Friday", () => {
  const item = { kind: "movie", id: 42, availability: [
    { code: "DE", label: "Германия", providers: [{ name: "ARD Mediathek", access: "Бесплатно" }] },
    { code: "RU", label: "Россия", providers: [{ name: "VK Видео", access: "Бесплатно с рекламой" }] }
  ] };
  const first = identifyNewFreeAvailability([item], [], false);
  assert.equal(first.items[0].isNewFree, false);
  assert.deepEqual(first.currentKeys, ["movie:42:DE", "movie:42:RU"]);
  const second = identifyNewFreeAvailability([item], ["movie:42:DE"], true);
  assert.equal(second.items[0].isNewFree, true);
  assert.equal(second.items[0].availability[0].isNew, false);
  assert.equal(second.items[0].availability[1].isNew, true);
  assert.match(buildWeeklyFreeCinemaMessage(second.items), /Новые бесплатные поступления/);
});

test("weekly free cinema report states when no legal free title was confirmed", () => {
  const message = buildWeeklyFreeCinemaMessage([], new Date("2026-12-11T16:00:00Z"));
  assert.match(message, /Кино на выходные/);
  assert.match(message, /не подтвердил подходящие бесплатные варианты/);
  assert.match(message, /платными фильмами/);
});

test("weekly free cinema endpoint stays protected and fails closed without secrets", async () => {
  const missing = await handleWeeklyFreeCinema(new Request("https://example.com/api/weekly-free-cinema", { method: "POST" }), {});
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { ok: false, error: "CRON_SECRET is not configured" });

  const unauthorized = await handleWeeklyFreeCinema(new Request("https://example.com/api/weekly-free-cinema", {
    method: "POST", headers: { authorization: "Bearer wrong" }
  }), { CRON_SECRET: "right" });
  assert.equal(unauthorized.status, 401);

  const noTmdb = await handleWeeklyFreeCinema(new Request("https://example.com/api/weekly-free-cinema", {
    method: "POST", headers: { authorization: "Bearer right" }
  }), { CRON_SECRET: "right" });
  assert.equal(noTmdb.status, 503);
  assert.deepEqual(await noTmdb.json(), { ok: false, error: "TMDB_API_KEY is not configured" });
});

test("Worker mounts the protected weekly free cinema endpoint", async () => {
  const response = await worker.fetch(new Request("https://example.com/api/weekly-free-cinema", { method: "POST" }), {});
  assert.equal(response.status, 503);
});

test("weekly cinema Telegram message stays within limit and keeps complete HTML tags", () => {
  const items = Array.from({ length: 14 }, (_, index) => ({
    kind: "movie",
    id: index + 1,
    title: "Детективный триллер " + (index + 1),
    originalTitle: "Crime thriller " + (index + 1),
    year: "2025",
    vote_average: 7.1,
    overview: "Расследование серийного убийства. ".repeat(18),
    availability: [{
      code: "RU",
      label: "Россия",
      providers: [{ name: "Бесплатная платформа", access: "Бесплатно с рекламой" }],
      url: "https://www.justwatch.com/ru"
    }]
  }));
  const message = buildWeeklyFreeCinemaMessage(items);
  assert.ok(message.length <= 3900);
  assert.equal((message.match(/<b>/g) || []).length, (message.match(/<\/b>/g) || []).length);
  assert.equal((message.match(/<a href=/g) || []).length, (message.match(/<\/a>/g) || []).length);
});


test("weekly free cinema accepts ratings from 5.0 upward without an artificial 7.5 ceiling", () => {
  const film = buildWeeklyCinemaDiscoverParams("movie", "tmdb-test");
  const series = buildWeeklyCinemaDiscoverParams("tv", "tmdb-test");
  assert.equal(film.get("vote_average.gte"), "5.0");
  assert.equal(series.get("vote_average.gte"), "5.0");
  assert.equal(film.get("vote_average.lte"), null);
  assert.equal(series.get("vote_average.lte"), null);
  assert.equal(film.get("vote_count.gte"), "150");
  assert.equal(series.get("vote_count.gte"), "150");
});
