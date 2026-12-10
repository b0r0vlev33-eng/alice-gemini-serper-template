import test from "node:test";
import assert from "node:assert/strict";
import { extractFreeProviders, identifyNewFreeAvailability, buildWeeklyFreeCinemaMessage, buildWeeklyCinemaDiscoverParams, getWeeklyFreeCinemaSnapshot, handleWeeklyFreeCinema, isInViewingHistory } from "../src/weekly-free-cinema.js";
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

test("read-only weekly cinema snapshot returns only verified free/ad-supported titles rated 5+", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/3/discover/movie" || url.pathname === "/3/discover/tv") {
      const isMovie = url.pathname.endsWith("/movie");
      return Response.json({ results: [{
        id: isMovie ? 101 : 201,
        title: isMovie ? "Расследование" : undefined,
        name: isMovie ? undefined : "Криминальный отдел",
        original_title: isMovie ? "Investigation" : undefined,
        original_name: isMovie ? undefined : "Crime Unit",
        release_date: isMovie ? "2024-01-01" : undefined,
        first_air_date: isMovie ? undefined : "2023-01-01",
        vote_average: isMovie ? 5.4 : 7.1,
        vote_count: 500,
        genre_ids: [80, 53],
        overview: "Расследование преступления."
      }] });
    }
    if (/\/watch\/providers$/.test(url.pathname)) {
      return Response.json({ results: {
        DE: { link: "https://www.justwatch.com/de", free: [{ provider_id: 1, provider_name: "ARD Mediathek" }] },
        RU: { link: "https://www.justwatch.com/ru", ads: [{ provider_id: 2, provider_name: "VK Видео" }], flatrate: [{ provider_id: 3, provider_name: "Netflix" }] }
      } });
    }
    throw new Error("Unexpected URL: " + url);
  };
  try {
    const snapshot = await getWeeklyFreeCinemaSnapshot("tmdb-test", [], false, { maxCandidates: 8, maxResults: 7 });
    assert.equal(snapshot.candidatesChecked, 2);
    assert.equal(snapshot.availableCount, 2);
    assert.equal(snapshot.freeTitles, 2);
    assert.equal(snapshot.newFreeTitles, 0);
    assert.ok(snapshot.items.every(item => Number(item.vote_average) >= 5));
    assert.ok(snapshot.items.every(item => item.availability.some(region => region.code === "DE" || region.code === "RU")));
    assert.match(snapshot.message, /Бесплатно доступен/);
    assert.ok(snapshot.currentKeys.includes("movie:101:DE"));
    assert.ok(snapshot.currentKeys.includes("tv:201:RU"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("read-only weekly cinema diagnostic is test-only, protected, and never sends Telegram", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/3/discover/movie" || url.pathname === "/3/discover/tv") {
      const movie = url.pathname.endsWith("/movie");
      return Response.json({ results: [{
        id: movie ? 301 : 401, title: movie ? "Триллер" : undefined, name: movie ? undefined : "Детектив",
        release_date: movie ? "2024-01-01" : undefined, first_air_date: movie ? undefined : "2024-01-01",
        vote_average: 6.2, vote_count: 300, genre_ids: [80, 53], overview: "Расследование."
      }] });
    }
    if (/\/watch\/providers$/.test(url.pathname)) {
      return Response.json({ results: { DE: { free: [{ provider_id: 1, provider_name: "ARD Mediathek" }] } } });
    }
    throw new Error("Unexpected URL: " + url);
  };
  try {
    const unauthorized = await worker.fetch(new Request("https://worker.test/api/cinema/free-digest-test", { method: "POST" }), {
      MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", TMDB_API_KEY: "tmdb-test"
    });
    assert.equal(unauthorized.status, 401);

    const hidden = await worker.fetch(new Request("https://worker.test/api/cinema/free-digest-test", {
      method: "POST", headers: { authorization: "Bearer right" }
    }), { MIGRATION_TEST_MODE: "false", CRON_SECRET: "right", TMDB_API_KEY: "tmdb-test" });
    assert.equal(hidden.status, 404);

    const response = await worker.fetch(new Request("https://worker.test/api/cinema/free-digest-test", {
      method: "POST", headers: { authorization: "Bearer right" }
    }), { MIGRATION_TEST_MODE: "true", CRON_SECRET: "right", TMDB_API_KEY: "tmdb-test" });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.readOnly, true);
    assert.equal(body.telegramDelivery, false);
    assert.equal(body.minimumRating, 5);
    assert.equal(body.allRatingsAtLeastMinimum, true);
    assert.equal(body.freeTitles, 2);
    assert.ok(calls.length >= 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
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


test("weekly free cinema excludes titles already present in the imported viewing history", () => {
  assert.equal(isInViewingHistory({
    kind: "movie", title: "Криминальное чтиво", originalTitle: "Pulp Fiction", year: "1994"
  }), true);
  assert.equal(isInViewingHistory({
    kind: "movie", title: "Pulp Fiction", originalTitle: "Криминальное чтиво", year: "1995"
  }), false, "same title with a different year must not be excluded");
  assert.equal(isInViewingHistory({
    kind: "series", title: "Криминальное чтиво", originalTitle: "Pulp Fiction", year: "1994"
  }), false, "film history must not exclude a series");
});

test("weekly free cinema snapshot filters watched titles before availability lookups", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/3/discover/movie" || url.pathname === "/3/discover/tv") {
      const isMovie = url.pathname.endsWith("/movie");
      return Response.json({ results: isMovie ? [
        { id: 680, title: "Криминальное чтиво", original_title: "Pulp Fiction", release_date: "1994-01-01", vote_average: 8.4, vote_count: 10000, genre_ids: [80,53], overview: "Crime investigation." },
        { id: 900001, title: "Новый детектив", original_title: "New Detective", release_date: "2025-01-01", vote_average: 6.4, vote_count: 500, genre_ids: [80,53], overview: "Crime investigation." }
      ] : [
        { id: 900002, name: "Новый сериал", original_name: "New Series", first_air_date: "2024-01-01", vote_average: 8.9, vote_count: 9000, genre_ids: [80,9648], overview: "A detective investigates a crime." }
      ] });
    }
    if (url.pathname.endsWith("/watch/providers")) {
      return Response.json({ results: { DE: { free: [{ provider_id: 1, provider_name: "ARD Mediathek" }] } } });
    }
    throw new Error("Unexpected URL: " + url);
  };
  try {
    const snapshot = await getWeeklyFreeCinemaSnapshot("tmdb-test", [], false, { maxCandidates: 10, maxResults: 7 });
    assert.equal(snapshot.candidatesDiscovered, 3);
    assert.equal(snapshot.watchedExcludedCount, 1);
    assert.equal(snapshot.candidatesChecked, 2);
    assert.equal(snapshot.items[0].title, "Новый детектив");
    assert.equal(snapshot.items[1].title, "Новый сериал");
    assert.equal(snapshot.items[0].kind, "movie");
    assert.equal(snapshot.items[1].kind, "tv");
    assert.equal(calls.filter(path => path.endsWith("/watch/providers")).length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("weekly free cinema accepts ratings from 5.0 upward without an artificial 7.5 ceiling", () => {
  const film = buildWeeklyCinemaDiscoverParams("movie", "tmdb-test");
  const series = buildWeeklyCinemaDiscoverParams("tv", "tmdb-test");
  assert.equal(film.get("vote_average.gte"), "5.0");
  assert.equal(series.get("vote_average.gte"), "5.0");
  assert.equal(film.get("vote_average.lte"), null);
  assert.equal(series.get("vote_average.lte"), null);
  assert.equal(film.get("vote_count.gte"), "150");
  assert.equal(film.get("sort_by"), "popularity.desc");
  assert.equal(series.get("vote_count.gte"), "150");
});
