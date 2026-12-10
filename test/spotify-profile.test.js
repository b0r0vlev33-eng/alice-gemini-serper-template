import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSharedMusicPreferences, isMusicProfileFresh, addEligibleRecommendationTracks, enrichTrackMetadata } from "../src/spotify-handler.js";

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

test("recommendation selector fills ten tracks with at most two per artist and keeps exclusions", () => {
  const candidates = [
    { id: "listened", name: "Previously Played", artists: [{ name: "Listened Band" }] },
    { id: "blocked", name: "Blocked Song", artists: [{ name: "Blocked Band" }] },
    { id: "familiar", name: "Known Song", artists: [{ name: "Known Band" }] },
    { id: "genre", name: "Avoided Genre Song", artists: [{ name: "Genre Band" }], _discoveryGenre: "deathcore" },
    ...Array.from({ length: 5 }, (_, index) => [0, 1].map(version => ({
      id: "fresh-" + index + "-" + version,
      name: "Fresh Song " + index + "-" + version,
      artists: [{ name: "Fresh Band " + index }]
    }))).flat()
  ];
  const picks = addEligibleRecommendationTracks({
    candidates,
    exclusionIndex: { has: track => track.id === "listened" },
    familiarArtists: new Set(["known band"]),
    sharedAvoidArtists: new Set(["blocked band"]),
    sharedAvoidGenres: ["deathcore"],
    maxTracksPerArtist: 2,
    limit: 10
  });
  assert.equal(picks.length, 10);
  const counts = new Map();
  for (const track of picks) {
    const artist = track.artists[0].name;
    counts.set(artist, (counts.get(artist) || 0) + 1);
  }
  assert.ok([...counts.values()].every(count => count <= 2));
  assert.ok(picks.every(track => track.id.startsWith("fresh-")));
});

test("track metadata enrichment preserves every selected recommendation", async () => {
  const tracks = Array.from({ length: 10 }, (_, index) => ({
    id: "deezer-" + index,
    name: "Track " + index,
    artists: [{ id: "artist-" + index, name: "Artist " + index }],
    album: { id: "album-" + index, name: "Album " + index },
    _catalogSource: "deezer"
  }));
  const enriched = await enrichTrackMetadata("", tracks);
  assert.equal(enriched.length, 10);
});
