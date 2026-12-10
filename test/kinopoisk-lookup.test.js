import test from "node:test";
import assert from "node:assert/strict";
import { parseKinopoiskResult } from "../src/kinopoisk-lookup.js";

test("Kinopoisk lookup accepts a matching film card and an explicitly labelled rating", () => {
  const result = parseKinopoiskResult({
    type: "film",
    title: "Семь",
    originalTitle: "Se7en",
    year: "1995"
  }, [
    {
      title: "Семь (1995) — фильм — Кинопоиск",
      snippet: "Рейтинг Кинопоиска: 8,3. Детективный триллер.",
      link: "https://www.kinopoisk.ru/film/377/"
    }
  ]);
  assert.deepEqual(result, {
    kinopoiskId: "377",
    kinopoiskUrl: "https://www.kinopoisk.ru/film/377/",
    kpRating: 8.3
  });
});

test("Kinopoisk lookup rejects unrelated titles, wrong media types, and lookalike domains", () => {
  const item = { type: "series", title: "Настоящий детектив", year: "2014" };
  assert.equal(parseKinopoiskResult(item, [
    { title: "Очень странные дела", link: "https://www.kinopoisk.ru/series/123/" }
  ]), null);
  assert.equal(parseKinopoiskResult(item, [
    { title: "Настоящий детектив (2014)", link: "https://www.kinopoisk.ru/film/123/" }
  ]), null);
  assert.equal(parseKinopoiskResult(item, [
    { title: "Настоящий детектив (2014)", link: "https://kinopoisk.ru.example.test/series/123/" }
  ]), null);
});

test("Kinopoisk lookup rejects conflicting years and does not invent a rating", () => {
  const result = parseKinopoiskResult({
    type: "film",
    title: "Семь",
    year: "1995"
  }, [
    {
      title: "Семь (2007) — Кинопоиск",
      snippet: "Зрительская оценка 7,9.",
      link: "https://www.kinopoisk.ru/film/999/"
    }
  ]);
  assert.equal(result, null);
});

test("Kinopoisk lookup accepts a matching series card but leaves missing rating empty", () => {
  const result = parseKinopoiskResult({
    type: "series",
    title: "Mindhunter",
    originalTitle: "Mindhunter",
    year: "2017"
  }, [
    {
      title: "Mindhunter (2017) — сериал — Кинопоиск",
      snippet: "Описание сериала.",
      link: "https://www.kinopoisk.ru/series/987/"
    }
  ]);
  assert.deepEqual(result, {
    kinopoiskId: "987",
    kinopoiskUrl: "https://www.kinopoisk.ru/series/987/",
    kpRating: null
  });
});


test("Kinopoisk lookup retries with the original title when the Russian result has no rating", async () => {
  const { attachKinopoiskMetadata } = await import("../src/kinopoisk-lookup.js");
  const originalFetch = globalThis.fetch;
  const queries = [];
  const writes = [];
  const db = {
    prepare() {
      return {
        bind(...args) { this.args = args; return this; },
        async first() { return null; },
        async run() { writes.push(this.args); return { meta: { changes: 1 } }; }
      };
    }
  };
  globalThis.fetch = async (_url, options) => {
    const query = JSON.parse(options.body).q;
    queries.push(query);
    return Response.json({ organic: [{
      title: "Семь (1995) — фильм — Кинопоиск",
      snippet: query.includes("Se7en") ? "Рейтинг Кинопоиска: 8,3." : "Детективный триллер.",
      link: "https://www.kinopoisk.ru/film/377/"
    }] });
  };
  try {
    const [item] = await attachKinopoiskMetadata([{
      type: "film", title: "Семь", originalTitle: "Se7en", year: "1995", tmdbId: "123"
    }], { SERPER_API_KEY: "test-key" }, db);
    assert.equal(item.kinopoiskUrl, "https://www.kinopoisk.ru/film/377/");
    assert.equal(item.kpRating, 8.3);
    assert.equal(queries.length, 2);
    assert.ok(queries[1].includes("Se7en"));
    assert.equal(writes.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
