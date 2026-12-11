import test from "node:test";
import assert from "node:assert/strict";
import { createMusicExclusionIndex, addEligibleRecommendationTracks } from "../src/spotify-handler.js";

function track(id, listened = false) {
  return { id: String(id), name: listened ? "Known " + id : "Fresh " + id,
    artists: [{ id: "artist-" + id, name: "Artist " + id }] };
}

test("music recommendations may contain at most 50% listened tracks", () => {
  const listened = Array.from({ length: 10 }, (_, i) => track(i + 1, true));
  const fresh = Array.from({ length: 10 }, (_, i) => track(i + 101, false));
  const index = createMusicExclusionIndex({ spotifyProfile: { saved: listened } });
  const picks = [];
  addEligibleRecommendationTracks({ candidates: [...listened, ...fresh], picks, exclusionIndex: index, limit: 10 });
  assert.equal(picks.length, 10);
  assert.equal(picks.filter(item => index.hasListened(item)).length, 5);
});

test("music recommendations fill remaining slots with fresh tracks when listened pool is too large", () => {
  const listened = Array.from({ length: 10 }, (_, i) => track(i + 1, true));
  const fresh = Array.from({ length: 3 }, (_, i) => track(i + 101, false));
  const index = createMusicExclusionIndex({ spotifyProfile: { recent: listened } });
  const picks = [];
  addEligibleRecommendationTracks({ candidates: [...listened, ...fresh], picks, exclusionIndex: index, limit: 10 });
  assert.equal(picks.length, 8);
  assert.equal(picks.filter(item => index.hasListened(item)).length, 5);
});

test("explicit dislikes and previously recommended tracks remain excluded", () => {
  const disliked = track(1);
  const recent = track(2);
  const candidate = track(3);
  const index = createMusicExclusionIndex({
    recommendationState: {
      recentTrackIds: ["2"],
      recentTrackKeys: ["fresh 2|artist 2"],
      feedback: { "1": { vote: "dislike", name: "Fresh 1", primaryArtist: "Artist 1" } }
    }
  });
  assert.equal(index.has(disliked), true);
  assert.equal(index.has(recent), true);
  assert.equal(index.has(candidate), false);
});

test("Russian mode admits Cyrillic-language tracks", () => {
  const index = createMusicExclusionIndex();
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [
      { id: "ru1", name: "Крылья", artists: [{ name: "Слот" }] },
      { id: "en1", name: "Engine 45", artists: [{ name: "The Ghost Inside" }] }
    ],
    picks, exclusionIndex: index, mode: "russian", limit: 10
  });
  assert.deepEqual(picks.map(item => item.id), ["ru1"]);
});

test("Russian mode keeps familiar Russian artists eligible for new tracks", () => {
  const index = createMusicExclusionIndex({
    spotifyProfile: { artists: [{ id: "artist-1", name: "Amatory" }] }
  });
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [
      { id: "ru-familiar", name: "Новый трек", artists: [{ name: "Amatory" }] },
      { id: "foreign-familiar", name: "New Track", artists: [{ name: "Gojira" }] }
    ],
    picks, exclusionIndex: index, mode: "russian", familiarArtists: new Set(["amatory"]), limit: 10
  });
  assert.deepEqual(picks.map(item => item.id), ["ru-familiar"]);
});

test("Russian mode applies the same 50% listened-track ceiling", () => {
  const listened = Array.from({ length: 8 }, (_, i) => ({
    id: "ru-old-" + i, name: "Старая песня " + i, artists: [{ name: "Слушанный артист " + i }]
  }));
  const fresh = Array.from({ length: 8 }, (_, i) => ({
    id: "ru-new-" + i, name: "Новая песня " + i, artists: [{ name: "Новый артист " + i }]
  }));
  const index = createMusicExclusionIndex({ yandexProfile: { recent: listened } });
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [...listened, ...fresh], picks, exclusionIndex: index, mode: "russian", limit: 10
  });
  assert.equal(picks.length, 10);
  assert.equal(picks.filter(item => index.hasListened(item)).length, 5);
});
