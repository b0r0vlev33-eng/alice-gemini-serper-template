import test from "node:test";
import assert from "node:assert/strict";
import { extractSpotifyRecommendationText } from "../src/spotify-handler.js";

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
    "1. <b>Architects — Seeing Red</b>\\n\\n2. <b>Gojira — Stranded</b>"
  );
});

test("Spotify recommendation smoke output supports string and legacy text results", () => {
  assert.equal(extractSpotifyRecommendationText("1. <b>Track</b>"), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ text: "1. <b>Track</b>" }), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ voiceText: "Track" }), "Track");
  assert.equal(extractSpotifyRecommendationText({}), "");
});
