import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSharedMusicPreferences, isMusicProfileFresh, addEligibleRecommendationTracks } from "../src/spotify-handler.js";

test("shared music profile separates liked artists, avoided artists and genre preferences", () => {
  const result = normalizeSharedMusicPreferences([
    { category: "music", sentiment: "like", text: "Gojira" },
    { category: "music", sentiment: "like", text: "progressive metal" },
    { category: "music", sentiment: "avoid", text: "deathcore" },
    { category: "music", sentiment: "avoid", text: "Исполнитель: Architects" },
    { category: "cinema", sentiment: "like", text: "мрачные детективы" }
  ]);
  assert.deepEqual(result, {
    likedArtists: ["Gojira"],
    avoidedArtists: ["Architects"],
    likedGenres: ["progressive metal"],
    avoidedGenres: ["deathcore"]
  });
});

test("Spotify profile cache stays fresh for six hours and expires safely", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  assert.equal(isMusicProfileFresh({ snapshotUpdatedAt: "2026-12-10T07:00:00.000Z" }, undefined, now), true);
  assert.equal(isMusicProfileFresh({ snapshotUpdatedAt: "2026-12-10T05:59:59.000Z" }, undefined, now), false);
  assert.equal(isMusicProfileFresh({ snapshotUpdatedAt: "invalid" }, undefined, now), false);
  assert.equal(isMusicProfileFresh(null, undefined, now), false);
});

test("recommendation selector fills ten distinct artists without breaking exclusions", () => {
  const candidates = [
    { id: "listened", name: "Previously Played", artists: [{ name: "Listened Band" }] },
    { id: "blocked", name: "Blocked Song", artists: [{ name: "Blocked Band" }] },
    { id: "familiar", name: "Known Song", artists: [{ name: "Known Band" }] },
    { id: "genre", name: "Avoided Genre Song", artists: [{ name: "Genre Band" }], _discoveryGenre: "deathcore" },
    ...Array.from({ length: 12 }, (_, index) => ({
      id: "fresh-" + index,
      name: "Fresh Song " + index,
      artists: [{ name: "Fresh Band " + index }]
    }))
  ];
  const picks = addEligibleRecommendationTracks({
    candidates,
    exclusionIndex: { has: track => track.id === "listened" },
    familiarArtists: new Set(["known band"]),
    sharedAvoidArtists: new Set(["blocked band"]),
    sharedAvoidGenres: ["deathcore"],
    limit: 10
  });
  assert.equal(picks.length, 10);
  assert.equal(new Set(picks.map(track => track.artists[0].name)).size, 10);
  assert.ok(picks.every(track => track.id.startsWith("fresh-")));
});
