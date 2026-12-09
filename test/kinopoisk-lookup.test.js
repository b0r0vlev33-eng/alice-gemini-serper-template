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
