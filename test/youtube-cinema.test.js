import test from "node:test";
import assert from "node:assert/strict";
import { parseYoutubeReviewResults, parseYoutubeCuratedResults } from "../src/youtube-cinema.js";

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
      title: "Best films list",
      snippet: "A list.",
      link: "https://example.com/list"
    }
  ]);
  assert.equal(results.length, 2);
  assert.match(results[1].url, /^https:\/\/www\.youtube\.com\/playlist/);
});
