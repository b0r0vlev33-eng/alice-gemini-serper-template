import test from "node:test";
import assert from "node:assert/strict";
import { parseYoutubeReviewResults, parseYoutubeCuratedResults, attachYoutubeCinemaContext } from "../src/youtube-cinema.js";

test("YouTube film reviews require a matching title, review signal, and real video URL", () => {
  const item = { title: "Пленницы", originalTitle: "Prisoners" };
  const results = parseYoutubeReviewResults(item, [
    {
      title: "Prisoners (2013) Movie Review — a masterpiece",
      snippet: "A powerful and excellent crime thriller review.",
      link: "https://www.youtube.com/watch?v=abcdefghijk"
    },
    {
      title: "Prisoners full movie",
      snippet: "Watch the full film online.",
      link: "https://www.youtube.com/watch?v=12345678901"
    },
    {
      title: "Best crime movies",
      snippet: "Top ten crime movies.",
      link: "https://example.com/watch?v=12345678901"
    },
    {
      title: "The Prisoner review",
      snippet: "A review of a different title.",
      link: "https://youtu.be/zyxwvutsrqp"
    }
  ]);
  assert.equal(results.length, 1);
  assert.equal(results[0].url, "https://www.youtube.com/watch?v=abcdefghijk");
  assert.equal(results[0].tone, "positive");
});

test("YouTube review parser detects explicit critical signals without treating views as sentiment", () => {
  const results = parseYoutubeReviewResults(
    { title: "The Hunt", originalTitle: "Jagten" },
    [{
      title: "The Hunt 2012 — review and analysis",
      snippet: "A disappointing, slow and overrated film.",
      link: "https://www.youtube.com/watch?v=abcdefghijk"
    }]
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].tone, "negative");
});

test("YouTube curated lists accept public video and playlist links only", () => {
  const results = parseYoutubeCuratedResults([
    {
      title: "10 лучших криминальных триллеров",
      snippet: "Подборка фильмов для любителей детективов.",
      link: "https://www.youtube.com/watch?v=abcdefghijk"
    },
    {
      title: "Best Nordic noir films",
      snippet: "A curated top 10 list.",
      link: "https://www.youtube.com/playlist?list=PL123456789"
    },
    {
      title: "Suspect HD 2013 (Thriller). Best Film",
      snippet: "Best Crime Thriller Movies.",
      link: "https://www.youtube.com/watch?v=zyxwvutsrqp"
    },
    {
      title: "ЛУЧШИЙ ПСИХОЛОГИЧЕСКИЙ ТРИЛЛЕР 2026",
      snippet: "Только на нашем канале самый фантастический фильм.",
      link: "https://www.youtube.com/watch?v=abcdefghijk"
    },
    {
      title: "Best films list",
      snippet: "A list.",
      link: "https://example.com/list"
    }
  ]);
  assert.equal(results.length, 2);
  assert.match(results[1].url, /^https:\/\/www\.youtube\.com\/playlist/);
});


test("Cached YouTube curated results are revalidated and refreshed when invalid", async () => {
  const originalFetch = globalThis.fetch;
  let searchCalls = 0;
  globalThis.fetch = async () => {
    searchCalls += 1;
    return Response.json({ organic: [] });
  };
  const expiresAt = Date.now() + 60_000;
  const rows = new Map([
    ["cinema/youtube-reviews/film/123.json", JSON.stringify({ expiresAt, reviews: [] })],
    ["cinema/youtube-curated/film.json", JSON.stringify({
      expiresAt,
      items: [{
        title: "Suspect HD 2013 (Thriller). Best Film",
        snippet: "Best Crime Thriller Movies",
        url: "https://www.youtube.com/watch?v=abcdefghijk"
      }]
    })]
  ]);
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored === undefined ? null : { key, value: stored, content_type: "application/json" };
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  try {
    const result = await attachYoutubeCinemaContext([{
      tmdbId: "123", type: "film", title: "Пленницы", originalTitle: "Prisoners", year: 2013
    }], "film", { SERPER_API_KEY: "test-key" }, db);
    assert.equal(result.enabled, true);
    assert.equal(result.curated.length, 1);
    assert.match(result.curated[0].title, /Скандинавский нуар/);
    assert.equal(searchCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("YouTube film recommendations retain a verified Russian Nordic-noir list when live search has no list result", async () => {
  const originalFetch = globalThis.fetch;
  const rows = new Map([
    ["cinema/youtube-reviews/film/123.json", JSON.stringify({ expiresAt: Date.now() + 60_000, reviews: [] })]
  ]);
  let searchCalls = 0;
  globalThis.fetch = async () => {
    searchCalls += 1;
    return Response.json({ organic: [] });
  };
  const db = {
    prepare(sql) {
      let key = "";
      let value = "";
      return {
        bind(...args) { key = args[0]; value = args[1]; return this; },
        async first() {
          const stored = rows.get(key);
          return stored === undefined ? null : { key, value: stored, content_type: "application/json" };
        },
        async run() { rows.set(key, value); return { meta: { changes: 1 } }; }
      };
    }
  };
  try {
    const result = await attachYoutubeCinemaContext([{
      tmdbId: "123", type: "film", title: "Преследователь", originalTitle: "The Chaser", year: 2008
    }], "film", { SERPER_API_KEY: "test-key" }, db);
    assert.equal(result.curated.length, 1);
    assert.match(result.curated[0].title, /Скандинавский нуар/);
    assert.equal(result.curated[0].url, "https://www.youtube.com/watch?v=YszSA07HS3c");
    assert.equal(searchCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
