import test from "node:test";
import assert from "node:assert/strict";
import { scoreCinemaCandidate, scoreMusicDiscoveryTrack } from "../src/recommendation-scoring.js";

test("music scoring prefers adjacent artists over generic genre results", () => {
  const preferred = scoreMusicDiscoveryTrack({
    popularity: 48,
    album: { release_date: "2025-03-01" },
    artists: [{ name: "Orbit Culture" }]
  }, ["Orbit Culture", "Mastodon"]);
  const generic = scoreMusicDiscoveryTrack({
    popularity: 48,
    album: { release_date: "2025-03-01" },
    artists: [{ name: "Unrelated Artist" }]
  }, ["Orbit Culture", "Mastodon"]);
  assert.ok(preferred > generic + 15);
});

test("music scoring avoids treating extreme popularity as the only quality signal", () => {
  const discovery = scoreMusicDiscoveryTrack({
    popularity: 48,
    album: { release_date: "2024-01-01" },
    artists: [{ name: "Band A" }]
  });
  const megaHit = scoreMusicDiscoveryTrack({
    popularity: 99,
    album: { release_date: "2024-01-01" },
    artists: [{ name: "Band B" }]
  });
  assert.ok(discovery > megaHit);
});

test("cinema scoring favours crime and thriller with credible ratings", () => {
  const crime = scoreCinemaCandidate({
    voteAverage: 7.3, voteCount: 1800, popularity: 35,
    genreIds: [53, 80, 9648], overview: "A detective investigates a series of murders."
  });
  const fantasy = scoreCinemaCandidate({
    voteAverage: 7.8, voteCount: 1000, popularity: 40,
    genreIds: [14, 878], overview: "A wizard uses magic to fight a demon."
  });
  assert.ok(crime > fantasy);
});

test("cinema scoring penalizes supernatural premises", () => {
  const grounded = scoreCinemaCandidate({
    voteAverage: 7.1, voteCount: 900, popularity: 20,
    genreIds: [53, 80], overview: "Police reopen an unsolved murder case."
  });
  const supernatural = scoreCinemaCandidate({
    voteAverage: 7.8, voteCount: 1200, popularity: 30,
    genreIds: [53, 27], overview: "A haunted house is controlled by a demon."
  });
  assert.ok(grounded > supernatural);
});
