import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSharedMusicPreferences } from "../src/spotify-handler.js";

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
