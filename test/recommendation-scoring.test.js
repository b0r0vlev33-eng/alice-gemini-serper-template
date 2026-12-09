import test from "node:test";
import assert from "node:assert/strict";
import { scoreCinemaCandidate } from "../src/recommendation-scoring.js";

test("cinema scoring reads TMDB rating fields and favors the preferred 6.5–7.5 band", () => {
  const preferred = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 1200, popularity: 30,
    genreIds: [53, 80, 9648], overview: "A police detective investigates a murder."
  });
  const aboveRange = scoreCinemaCandidate({
    tmdbRating: 8.2, voteCount: 1200, popularity: 30,
    genreIds: [53, 80, 9648], overview: "A police detective investigates a murder."
  });
  assert.ok(preferred > aboveRange);
});

test("cinema scoring remains compatible with normalized rating fields", () => {
  const normalized = scoreCinemaCandidate({
    voteAverage: 7.0, voteCount: 500, popularity: 12,
    genreIds: [80, 9648], overview: "A detective investigates a crime."
  });
  const tmdb = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 500, popularity: 12,
    genreIds: [80, 9648], overview: "A detective investigates a crime."
  });
  assert.equal(normalized, tmdb);
});

test("cinema scoring penalizes supernatural content and rewards crime genres", () => {
  const crime = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 1000, popularity: 20,
    genreIds: [80, 9648], overview: "Detectives investigate a murder."
  });
  const supernatural = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 1000, popularity: 20,
    genreIds: [14], overview: "A haunted house and a demon curse."
  });
  assert.ok(crime > supernatural);
});
