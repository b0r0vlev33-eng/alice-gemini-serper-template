import test from "node:test";
import assert from "node:assert/strict";
import { parseAltwallGenreIndex, parseAltwallGenreArtists, parseDarksideBandNames, getSeedMusicCatalog } from "../src/music-catalog.js";

test("Altwall genre index parser extracts genre ids and labels", () => {
  const html = '<a href="/genres.php?show=50">Melodic Metalcore</a><a href="/genres.php?show=51">Melodic Death Metal</a>';
  assert.deepEqual(parseAltwallGenreIndex(html), [
    { id: "50", name: "Melodic Metalcore" },
    { id: "51", name: "Melodic Death Metal" }
  ]);
});

test("Altwall genre parser attributes discovered artists to the selected genre", () => {
  const html = '<a href="/groups.php?show=stigmata">Stigmata</a><a href="/groups.php?show=rashamba">Rashamba</a>';
  const artists = parseAltwallGenreArtists(html, "Melodic Metalcore");
  assert.equal(artists.length, 2);
  assert.deepEqual(artists[0], { name: "Stigmata", genres: ["Melodic Metalcore"], sources: ["Altwall"] });
});

test("DARKSIDE parser extracts band names without inventing genre metadata", () => {
  const html = '<a href="/bands/123">Amatory</a><a href="/bands/456">A Forest</a>';
  assert.deepEqual(parseDarksideBandNames(html), ["Amatory", "A Forest"]);
});

test("seed catalog is source-attributed and includes Russian metal acts", () => {
  const catalog = getSeedMusicCatalog();
  const amatory = catalog.find(item => item.name === "AMATORY");
  const sumatra = catalog.find(item => item.name === "Sumatra");
  assert.ok(amatory.genres.includes("Alternative Metal"));
  assert.ok(sumatra.genres.includes("Melodic Death Metal"));
  assert.ok(amatory.sources.includes("Altwall"));
});
