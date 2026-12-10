import test from "node:test";
import assert from "node:assert/strict";
import { extractSpotifyRecommendationText, classifySpotifyRecommendationResult } from "../src/spotify-handler.js";

test("Spotify recommendation smoke output flattens Telegram message batches", () => {
  const result = {
    messages: [
      { text: "1. <b>Architects — Seeing Red</b>" },
      { text: "2. <b>Gojira — Stranded</b>" }
    ],
    voiceText: "Architects and Gojira"
  };
  assert.equal(
    extractSpotifyRecommendationText(result),
    "1. <b>Architects — Seeing Red</b>\n\n2. <b>Gojira — Stranded</b>"
  );
});

test("Spotify recommendation smoke output supports string and legacy text results", () => {
  assert.equal(extractSpotifyRecommendationText("1. <b>Track</b>"), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ text: "1. <b>Track</b>" }), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ voiceText: "Track" }), "Track");
  assert.equal(extractSpotifyRecommendationText({}), "");
});


test("Spotify smoke result distinguishes exhausted pools and provider cooldown from empty failures", () => {
  const exhausted = classifySpotifyRecommendationResult({
    messages: [{ text: "Подходящие новые треки в текущем круге жанров закончились. Могу расширить поиск." }]
  });
  assert.equal(exhausted.ok, true);
  assert.equal(exhausted.status, "no_new_tracks");
  assert.equal(exhausted.trackCount, 0);

  const limited = classifySpotifyRecommendationResult({
    messages: [{ text: "Spotify временно ограничил доступ, а история сейчас недоступна." }]
  });
  assert.equal(limited.ok, true);
  assert.equal(limited.status, "provider_limited");

  const empty = classifySpotifyRecommendationResult({ messages: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.status, "empty_response");
});
