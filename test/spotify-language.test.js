import test from "node:test";
import assert from "node:assert/strict";
import { isRussianLanguageTrack } from "../src/spotify-handler.js";

const track = (name, artist, album = "Album") => ({
  name, artists: [{ name: artist }], album: { name: album }
});

test("music language split recognizes Russian lyrics, known Russian metal acts, and foreign tracks", () => {
  assert.equal(isRussianLanguageTrack(track("Крылья", "Stigmata", "Мой мир")), true);
  assert.equal(isRussianLanguageTrack(track("Dead Memories", "Slipknot", "All Hope Is Gone")), false);
  assert.equal(isRussianLanguageTrack(track("Amnesia", "AMATORY", "AMATORY")), true);
  assert.equal(isRussianLanguageTrack(track("Земля", "Bring Me The Horizon", "Земля")), true);
});
