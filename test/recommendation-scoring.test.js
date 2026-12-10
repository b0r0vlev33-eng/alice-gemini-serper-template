import test from "node:test";
import assert from "node:assert/strict";
import { scoreCinemaCandidate, explainCinemaCandidate, isCinemaCandidateEligible } from "../src/recommendation-scoring.js";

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

test("cinema scoring prioritizes serial-killer and investigation themes", () => {
  const tailored = scoreCinemaCandidate({
    tmdbRating: 7.1, voteCount: 900, popularity: 22,
    genreIds: [53, 80, 9648],
    title: "Охотник",
    overview: "A detective investigates a serial killer and reopens a cold case."
  });
  const generic = scoreCinemaCandidate({
    tmdbRating: 7.1, voteCount: 900, popularity: 22,
    genreIds: [53, 80, 9648],
    title: "Ночной город",
    overview: "A man returns home and meets old friends."
  });
  assert.ok(tailored > generic);
});

test("cinema scoring gives horror a modest bonus without overriding supernatural penalties", () => {
  const groundedHorror = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 700, popularity: 18,
    genreIds: [27, 53], overview: "A tense psychological thriller."
  });
  const supernatural = scoreCinemaCandidate({
    tmdbRating: 7.0, voteCount: 700, popularity: 18,
    genreIds: [27, 14], overview: "A ghost haunts a house."
  });
  assert.ok(groundedHorror > supernatural);
});

test("music discovery rewards a preferred metal subgenre and a nearby artist", async () => {
  const { scoreMusicDiscoveryTrack } = await import("../src/recommendation-scoring.js");
  const track = { popularity: 42, album: { release_date: "2025-01-01" }, artists: [{ name: "Currents" }], _discoveryGenre: "metalcore" };
  const unrelated = { ...track, artists: [{ name: "Unknown Artist" }], _discoveryGenre: "pop" };
  assert.ok(scoreMusicDiscoveryTrack(track, ["Currents"], ["metalcore"]) > scoreMusicDiscoveryTrack(unrelated, ["Currents"], ["metalcore"]));
});

test("music discovery does not give a genre bonus to unrelated search lanes", async () => {
  const { scoreMusicDiscoveryTrack } = await import("../src/recommendation-scoring.js");
  const track = { popularity: 42, album: { release_date: "2025-01-01" }, artists: [{ name: "Unknown Artist" }], _discoveryGenre: "pop" };
  const sameTrack = { ...track, _discoveryGenre: "deathcore" };
  assert.ok(scoreMusicDiscoveryTrack(sameTrack, [], ["deathcore"]) > scoreMusicDiscoveryTrack(track, [], ["deathcore"]));
});


test("cinema scoring keeps grounded science-fiction thrillers eligible", () => {
  const crime = scoreCinemaCandidate({
    tmdbRating: 7.1, voteCount: 900, popularity: 22,
    genreIds: [53, 80, 9648], overview: "A detective investigates a disappearance."
  });
  const groundedSciFi = scoreCinemaCandidate({
    tmdbRating: 7.1, voteCount: 900, popularity: 22,
    genreIds: [878, 53], overview: "A detective investigates a series of crimes in a near-future city."
  });
  const fantasy = scoreCinemaCandidate({
    tmdbRating: 7.1, voteCount: 900, popularity: 22,
    genreIds: [14, 53], overview: "A detective investigates a murder caused by a demon curse."
  });
  assert.ok(groundedSciFi > fantasy);
  assert.ok(groundedSciFi > crime - 10);
});


test("cinema scoring preserves real Kinopoisk ratings for curated titles without vote counts", () => {
  const higherRated = scoreCinemaCandidate({
    type: "film", kpRating: 7.5, title: "Скандинавское расследование",
    description: "Детектив расследует старое убийство.",
    why: "Мрачный скандинавский нуар."
  });
  const lowerRated = scoreCinemaCandidate({
    type: "film", kpRating: 6.2, title: "Скандинавское расследование",
    description: "Детектив расследует старое убийство.",
    why: "Мрачный скандинавский нуар."
  });
  assert.ok(higherRated > lowerRated);
});

test("cinema scoring uses explanations and descriptions to identify the user's preferred themes", () => {
  const serialKiller = scoreCinemaCandidate({
    type: "film", tmdbRating: 7.1, voteCount: 600, genreIds: [80, 53],
    description: "A detective hunts a serial killer in a cold case investigation."
  });
  const generic = scoreCinemaCandidate({
    type: "film", tmdbRating: 7.1, voteCount: 600, genreIds: [80, 53],
    description: "A man returns to his hometown and meets old friends."
  });
  assert.ok(serialKiller > generic);
  assert.match(explainCinemaCandidate({
    type: "film", genreIds: [80, 53],
    description: "A detective hunts a serial killer."
  }), /серийного убийцу/);
});

test("cinema scoring favors films over series and strongly demotes fantasy, animation and supernatural plots", () => {
  const film = scoreCinemaCandidate({
    type: "film", tmdbRating: 7.1, voteCount: 800, genreIds: [80, 53],
    overview: "A grounded police investigation."
  });
  const series = scoreCinemaCandidate({
    type: "series", tmdbRating: 7.1, voteCount: 800, genreIds: [80, 53],
    overview: "A grounded police investigation."
  });
  const supernatural = scoreCinemaCandidate({
    type: "film", tmdbRating: 7.1, voteCount: 800, genreIds: [53, 14],
    overview: "A detective investigates a murder caused by a demon curse."
  });
  const animation = scoreCinemaCandidate({
    type: "film", tmdbRating: 7.1, voteCount: 800, genreIds: [16, 53],
    overview: "An animated detective story."
  });
  assert.ok(film > series);
  assert.ok(film > supernatural);
  assert.ok(film > animation);
});

test("cinema scoring boosts learned detective preferences and demotes avoided supernatural plots", () => {
  const preferences = [
    { category: "cinema", sentiment: "like", text: "мрачные детективы без мистики" },
    { category: "cinema", sentiment: "avoid", text: "фильмы с мистикой" }
  ];
  const groundedDetective = {
    type: "film", tmdbRating: 7.0, voteCount: 800, genreIds: [53, 80, 9648],
    overview: "A dark psychological thriller about a detective investigating a murder."
  };
  const genericCrime = {
    type: "film", tmdbRating: 7.0, voteCount: 800, genreIds: [80],
    overview: "A man returns home to settle an old family dispute."
  };
  const supernatural = {
    type: "film", tmdbRating: 7.0, voteCount: 800, genreIds: [14, 53],
    overview: "A detective investigates a murder involving a ghost and a demon."
  };
  assert.ok(scoreCinemaCandidate(groundedDetective, preferences) > scoreCinemaCandidate(genericCrime, preferences));
  assert.ok(scoreCinemaCandidate(groundedDetective, preferences) > scoreCinemaCandidate(supernatural, preferences));
});


test("cinema eligibility accepts ratings from 5.0 and excludes lower ratings, fantasy and supernatural plots", () => {
  assert.equal(isCinemaCandidateEligible({ type: "film", kpRating: 5.0, genreIds: [80, 53], overview: "A police detective investigates a disappearance." }), true);
  assert.equal(isCinemaCandidateEligible({ type: "film", tmdbRating: 4.9, genreIds: [80, 53], overview: "A police detective investigates a disappearance." }), false);
  assert.equal(isCinemaCandidateEligible({ type: "film", kpRating: 4.5, tmdbRating: 5.2, genreIds: [80, 53], overview: "A police detective investigates a disappearance." }), true);
  assert.equal(isCinemaCandidateEligible({ type: "film", tmdbRating: 7.0, genreIds: [14, 53], overview: "A grounded detective investigation." }), false);
  assert.equal(isCinemaCandidateEligible({ type: "film", tmdbRating: 7.0, genreIds: [80, 53], overview: "A detective investigates a murder caused by a ghost." }), false);
});
