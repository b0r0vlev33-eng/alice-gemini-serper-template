import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSharedMusicPreferences, isMusicProfileFresh } from "../src/spotify-handler.js";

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
