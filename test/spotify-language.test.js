import test from "node:test";
import assert from "node:assert/strict";
import { isRussianLanguageTrack, normalizeDeezerTrack, enrichTrackMetadata } from "../src/spotify-handler.js";

const track = (name, artist, album = "Album") => ({
  name, artists: [{ name: artist }], album: { name: album }
});

test("music language split recognizes Russian lyrics, known Russian metal acts, and foreign tracks", () => {
  assert.equal(isRussianLanguageTrack(track("Крылья", "Stigmata", "Мой мир")), true);
  assert.equal(isRussianLanguageTrack(track("Dead Memories", "Slipknot", "All Hope Is Gone")), false);
  assert.equal(isRussianLanguageTrack(track("Amnesia", "AMATORY", "AMATORY")), true);
  assert.equal(isRussianLanguageTrack(track("Земля", "Bring Me The Horizon", "Земля")), true);
});

test("Deezer fallback maps catalog IDs, popularity, and Spotify search links correctly", () => {
  const track = normalizeDeezerTrack({
    id: 101,
    title: "Another Life",
    rank: 420000,
    link: "https://www.deezer.com/track/101",
    artist: { id: 123, name: "Motionless In White" },
    album: { id: 456, title: "Disguise", link: "https://www.deezer.com/album/456" }
  });
  assert.equal(track.id, "deezer-101");
  assert.equal(track.popularity, 42);
  assert.match(track.external_urls.spotify, /^https:\/\/open\.spotify\.com\/search\//);
  assert.match(track.album.external_urls.spotify, /^https:\/\/open\.spotify\.com\/search\//);
  assert.equal(track.album.external_urls.deezer, "https://www.deezer.com/album/456");
});

test("Deezer fallback fills missing album year and artist genre from the catalog", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.endsWith("/artist/123")) {
      return new Response(JSON.stringify({
        genre: { name: "Metalcore" },
        genres: { data: [{ name: "Metalcore" }] }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/album/456")) {
      return new Response(JSON.stringify({ release_date: "2021-06-18" }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const track = normalizeDeezerTrack({
      id: 101,
      title: "Another Life",
      artist: { id: 123, name: "Motionless In White" },
      album: { id: 456, title: "Disguise" }
    });
    const [enriched] = await enrichTrackMetadata("unused", [track], {});
    assert.equal(enriched.album.release_date, "2021-06-18");
    assert.equal(enriched.genreInfo.genres[0]?.name, "Metalcore");
    assert.deepEqual(enriched.genreInfo.sources, ["Deezer"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
