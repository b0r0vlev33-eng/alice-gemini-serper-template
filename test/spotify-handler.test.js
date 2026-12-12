test("explicitly liked artists are searched even when already familiar", () => {
  const candidates = ["Spiritbox", "Currents"];
  const prioritized = prependLikedArtistCandidates(candidates, ["Ice Nine Kills", "Spiritbox"]);
  assert.deepEqual(prioritized, ["Ice Nine Kills", "Spiritbox", "Currents"]);
  assert.deepEqual(candidates, ["Spiritbox", "Currents"]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { extractSpotifyRecommendationText, classifySpotifyRecommendationResult, createMusicExclusionIndex, addEligibleRecommendationTracks, prependLikedArtistCandidates, getCuratedArtistGenreSources, isRussianLanguageTrack, buildVoiceTrackSummary, buildTrackRecommendationMessages, getMusicFeedbackSignals, normalizeSharedMusicPreferences, handleSpotifyCommand, filterMusicTracksToCandidateArtists, isHeavyMusicCatalogArtist, isSyntheticMusicTrack, shouldAllowSyntheticMusicFixtures, normalizeDeezerTrack, renderMusicProfile, getMusicFeedbackScoreBonus, enrichTrackMetadata } from "../src/spotify-handler.js";

test("synthetic music fixtures are allowed only in non-live isolated unit tests", () => {
  const env = { MIGRATION_TEST_MODE: "true" };
  const fixtures = [{ id: "deezer-test-147" }];
  assert.equal(shouldAllowSyntheticMusicFixtures(env, { testCandidateTracks: fixtures }), false);
  assert.equal(shouldAllowSyntheticMusicFixtures(env, { allowSyntheticFixtures: true }), true);
  assert.equal(shouldAllowSyntheticMusicFixtures(env, { allowSyntheticFixtures: true, live: true }), false);
  assert.equal(shouldAllowSyntheticMusicFixtures(env, { allowSyntheticFixtures: true, telegram: true }), false);
  assert.equal(shouldAllowSyntheticMusicFixtures({}, { allowSyntheticFixtures: true }), false);
});

test("music selector rejects synthetic fixture tracks unless isolated tests explicitly opt in", () => {
  const fixture = {
    id: "deezer-test-147",
    name: "You Are We",
    artists: [{ id: "test-artist-While She Sleeps", name: "While She Sleeps" }],
    album: { id: "test-album-147", name: "Isolated test catalogue", release_date: "2022-01-01" }
  };
  const real = {
    id: "3633023812",
    name: "Junk",
    artists: [{ id: "real-artist-jane-air", name: "Jane Air" }],
    album: { id: "848499312", name: "JUNK", release_date: "2016" }
  };
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [fixture, real],
    picks,
    artistCounts: new Map(),
    mode: "new",
    limit: 10
  });
  assert.deepEqual(picks.map(track => track.id), [real.id]);

  const fixturePicks = [];
  addEligibleRecommendationTracks({
    candidates: [fixture],
    picks: fixturePicks,
    artistCounts: new Map(),
    mode: "new",
    limit: 10,
    allowSyntheticFixtures: true
  });
  assert.deepEqual(fixturePicks.map(track => track.id), [fixture.id]);
});

test("Spotify recommendation smoke output flattens Telegram message batches", () => {
  const result = {
    messages: [
      { text: "1. <b>Architects — Seeing Red</b>" },
      { text: "2. <b>Gojira — Stranded</b>" }
    ],
    voiceText: "Architects and Gojira"
  };
  assert.equal(
    extractSpotifyRecommendationText(result),
    "1. <b>Architects — Seeing Red</b>\n\n2. <b>Gojira — Stranded</b>"
  );
});

test("Spotify recommendation smoke output supports string and legacy text results", () => {
  assert.equal(extractSpotifyRecommendationText("1. <b>Track</b>"), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ text: "1. <b>Track</b>" }), "1. <b>Track</b>");
  assert.equal(extractSpotifyRecommendationText({ voiceText: "Track" }), "Track");
  assert.equal(extractSpotifyRecommendationText({}), "");
});


test("Spotify smoke result distinguishes exhausted pools and provider cooldown from empty failures", () => {
  const exhausted = classifySpotifyRecommendationResult({
    messages: [{ text: "Подходящие новые треки в текущем круге жанров закончились. Могу расширить поиск." }]
  });
  assert.equal(exhausted.ok, true);
  assert.equal(exhausted.status, "no_new_tracks");
  assert.equal(exhausted.trackCount, 0);

  const limited = classifySpotifyRecommendationResult({
    messages: [{ text: "Spotify временно ограничил доступ, а история сейчас недоступна." }]
  });
  assert.equal(limited.ok, true);
  assert.equal(limited.status, "provider_limited");

  const empty = classifySpotifyRecommendationResult({ messages: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.status, "empty_response");
});


test("music exclusions combine Spotify, Yandex, recommendation history, and dislikes", () => {
  const exclusionIndex = createMusicExclusionIndex({
    spotifyProfile: {
      recent: [{ id: "sp-recent", name: "Recent Song", artists: [{ name: "Recent Artist" }] }],
      saved: [{ id: "sp-saved", name: "Saved Song", artists: [{ name: "Saved Artist" }] }]
    },
    yandexProfile: {
      recent: [{ id: "ym-recent", name: "Yandex Recent", artists: [{ name: "Yandex Artist" }] }],
      saved: [{ id: "ym-saved", name: "Yandex Saved", artists: [{ name: "Yandex Saved Artist" }] }]
    },
    recommendationState: {
      recentTrackIds: ["recommended-before"],
      recentTrackKeys: ["old song|old artist"],
      feedback: {
        "disliked-once": { vote: "dislike", name: "Disliked Song", primaryArtist: "One Dislike Artist" }
      }
    }
  });

  for (const id of ["sp-recent", "sp-saved", "ym-recent", "ym-saved"]) {
    const track = { id, name: "Candidate", artists: [{ name: "Other" }] };
    assert.equal(exclusionIndex.hasListened(track), true, id);
    assert.equal(exclusionIndex.has(track), false, id + " remains eligible under the 50% listened cap");
  }
  assert.equal(exclusionIndex.has({ id: "recommended-before", name: "Candidate", artists: [{ name: "Other" }] }), true);
  assert.equal(exclusionIndex.has({ id: "old-id", name: "Old Song", artists: [{ name: "Old Artist" }] }), true);
  assert.equal(exclusionIndex.has({ id: "disliked-once", name: "Disliked Song", artists: [{ name: "One Dislike Artist" }] }), true);
  assert.equal(exclusionIndex.has({ id: "different-song", name: "Different Song", artists: [{ name: "One Dislike Artist" }] }), false);

  const repeatedDislikeIndex = createMusicExclusionIndex({
    recommendationState: {
      feedback: {
        first: { vote: "dislike", name: "First Rejection", primaryArtist: "Avoid This Artist" },
        second: { vote: "dislike", name: "Second Rejection", primaryArtist: "Avoid This Artist" }
      }
    }
  });
  assert.equal(repeatedDislikeIndex.has({ id: "third", name: "Third Song", artists: [{ name: "Avoid This Artist" }] }), true);
});

test("music selector prioritizes distinct artists and only relaxes to two tracks when needed", () => {
  const track = (id, name, artist) => ({ id, name, artists: [{ name: artist }] });
  const candidates = [
    track("a-1", "First Song", "Artist A"),
    track("a-2", "Second Song", "Artist A"),
    track("b-1", "Third Song", "Artist B"),
    track("c-1", "Fourth Song", "Artist C"),
    track("d-1", "Fifth Song", "Artist D")
  ];
  const picks = [];
  const artistCounts = new Map();
  const rules = { picks, artistCounts, mode: "new", limit: 5, maxTracksPerArtist: 1 };

  addEligibleRecommendationTracks({ candidates, ...rules });
  assert.deepEqual(picks.map(item => item.id), ["a-1", "b-1", "c-1", "d-1"]);

  addEligibleRecommendationTracks({ candidates, ...rules, maxTracksPerArtist: 2 });
  assert.deepEqual(picks.map(item => item.id), ["a-1", "b-1", "c-1", "d-1", "a-2"]);

  addEligibleRecommendationTracks({
    candidates: [track("b-duplicate-id", "Third Song", "Artist B")],
    ...rules,
    maxTracksPerArtist: 3
  });
  assert.equal(picks.length, 5);
});

test("an explicitly liked familiar artist is eligible in new discovery mode", () => {
  const track = { id: "liked-artist-new-track", name: "A New Song", artists: [{ name: "Ice Nine Kills" }] };
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [track],
    picks,
    mode: "new",
    familiarArtists: new Set(["ice nine kills"]),
    likedArtists: new Set(["ice nine kills"]),
    limit: 4
  });
  assert.deepEqual(picks.map(item => item.id), ["liked-artist-new-track"]);
});

test("familiar artists without an explicit like remain excluded from new discovery", () => {
  const track = { id: "familiar-artist-track", name: "Known Song", artists: [{ name: "Known Artist" }] };
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [track],
    picks,
    mode: "new",
    familiarArtists: new Set(["known artist"]),
    likedArtists: new Set(),
    limit: 4
  });
  assert.equal(picks.length, 0);
});


test("Altwall genre catalog provides attributable genre metadata for Russian heavy bands", () => {
  const amatory = getCuratedArtistGenreSources("AMATORY");
  assert.deepEqual(amatory[0].genres, ["Alternative Metal", "Modern Metal"]);
  assert.equal(amatory[0].source, "Altwall");
  assert.match(amatory[0].url, /altwall\.net/);
  assert.deepEqual(getCuratedArtistGenreSources("Evil Not Alone")[0].genres, ["Alternative Metal", "Nu Metal", "Rapcore"]);
  assert.deepEqual(getCuratedArtistGenreSources("Психея")[0].genres, ["Alternative Metal", "Experimental"]);
  assert.deepEqual(getCuratedArtistGenreSources("Louna")[0].genres, ["Alternative Rock", "Nu Metal", "Post-Grunge"]);
  assert.deepEqual(getCuratedArtistGenreSources("Wildways")[0].genres, ["Mainstream Post-Hardcore", "Melodic Metalcore"]);
  assert.deepEqual(getCuratedArtistGenreSources("Сруб")[0].genres, ["Coldwave", "Folk", "Post-Black Metal", "Post-Punk"]);
});

test("Russian discovery recognizes additional Russian heavy acts", () => {
  assert.equal(isRussianLanguageTrack({ name: "Song", artists: [{ name: "Evil Not Alone" }] }), true);
  assert.equal(isRussianLanguageTrack({ name: "Song", artists: [{ name: "Akado" }] }), true);
});


test("Alice voice summary includes genre labels when verified metadata is available", () => {
  const text = buildVoiceTrackSummary("Русская музыка", [{
    name: "Track", artists: [{ name: "AMATORY" }],
    genreInfo: { genres: [{ name: "Alternative Metal" }, { name: "Modern Metal" }] }
  }]);
  assert.match(text, /жанр: Alternative Metal, Modern Metal/);
});


test("music feedback changes the next recommendation candidate selection", () => {
  const liked = getMusicFeedbackSignals({
    "like-1": { vote: "like", name: "Song A", primaryArtist: "Band A", genres: ["Melodic Metalcore"] }
  });
  assert.deepEqual(liked.likedArtists, ["Band A"]);
  assert.deepEqual(liked.likedGenres, ["Melodic Metalcore"]);
  assert.deepEqual(prependLikedArtistCandidates(["Band B", "Band C"], liked.likedArtists), ["Band A", "Band B", "Band C"]);
  const candidates = [
    { id: "a1", name: "Fresh A", artists: [{ name: "Band A" }], _discoveryGenre: "Melodic Metalcore" },
    { id: "b1", name: "Fresh B", artists: [{ name: "Band B" }], _discoveryGenre: "Melodic Metalcore" },
    { id: "c1", name: "Fresh C", artists: [{ name: "Band C" }], _discoveryGenre: "Deathcore" },
    { id: "d3", name: "Fresh D", artists: [{ name: "Band D" }], _discoveryGenre: "Metalcore" }
  ];
  const likedPicks = [];
  addEligibleRecommendationTracks({ candidates, picks: likedPicks, likedArtists: new Set(liked.likedArtists.map(x => x.toLocaleLowerCase("ru"))), limit: 3 });
  assert.deepEqual(likedPicks.map(track => track.id), ["a1", "b1", "c1"]);

  const disliked = getMusicFeedbackSignals({
    "d1": { vote: "dislike", name: "Song D1", primaryArtist: "Band D", genres: ["Deathcore"] },
    "d2": { vote: "dislike", name: "Song D2", primaryArtist: "Band D", genres: ["Deathcore"] }
  });
  assert.deepEqual(disliked.avoidedArtists, ["band d"]);
  assert.deepEqual(disliked.avoidedGenres, ["deathcore"]);
  const afterDislike = [];
  addEligibleRecommendationTracks({
    candidates, picks: afterDislike,
    sharedAvoidArtists: new Set(disliked.avoidedArtists),
    sharedAvoidGenres: disliked.avoidedGenres, limit: 3
  });
  assert.deepEqual(afterDislike.map(track => track.id), ["a1", "b1"]);
});


test("learned Russian rock and folk genres remain genres, not mistaken artist names", () => {
  const learned = normalizeSharedMusicPreferences([
    { category: "music", sentiment: "like", text: "Жанр: Folk Rock" },
    { category: "music", sentiment: "like", text: "Жанр: Russian Rock" },
    { category: "music", sentiment: "avoid", text: "Жанр: Alternative Rock" }
  ]);
  assert.ok(learned.likedGenres.includes("folk rock"));
  assert.ok(learned.likedGenres.includes("russian rock"));
  assert.ok(learned.avoidedGenres.includes("alternative rock"));
  assert.deepEqual(learned.likedArtists, []);
});


test("dynamic Russian catalog artists pass Russian recommendation filtering", () => {
  const track = { id: "ru-dynamic-1", name: "Instrumental Track", artists: [{ name: "Big End Bolt" }] };
  assert.equal(isRussianLanguageTrack(track), false);
  assert.equal(isRussianLanguageTrack(track, new Set(["big end bolt"])), true);
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [track],
    picks,
    mode: "russian",
    russianArtistNames: new Set(["big end bolt"])
  });
  assert.equal(picks.length, 1);
});


test("music catalog analytics command works without a Spotify token", async () => {
  const snapshot = {
    updatedAt: "2026-12-11T03:00:00.000Z",
    artists: [{ name: "Rostov Test", country: "Россия", city: "Ростов-на-Дону", genres: ["Death Metal"], sources: ["Altwall"] }],
    genres: [{ id: "1", name: "Death Metal" }],
    diagnostics: { attempted: ["Altwall"], succeeded: ["Altwall:genres"], failed: [] }
  };
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async first() { return { key: "music-catalog/snapshot.json", value: JSON.stringify(snapshot) }; }
      };
    }
  };
  const result = await handleSpotifyCommand("/music_catalog", "catalog-test", { DB: db });
  assert.match(result, /Музыкальный каталог/);
  assert.match(result, /Жанров в дереве Altwall/);
  assert.match(result, /Ростов-на-Дону/);
  assert.match(result, /Altwall: обновлён/);
});

test("Russian recommendations allow unfamiliarity filtering to be bypassed for known Russian acts", () => {
  const track = { id: "ru-familiar-new", name: "Новый трек", artists: [{ name: "AMATORY" }] };
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [track],
    picks,
    mode: "russian",
    familiarArtists: new Set(["amatory"]),
    likedArtists: new Set(),
    limit: 10
  });
  assert.deepEqual(picks.map(item => item.id), ["ru-familiar-new"]);
});

test("recommendation selection allows no more than half of a full list to be already listened", () => {
  const listened = Array.from({ length: 10 }, (_, i) => ({
    id: "old-" + i, name: "Прослушанный трек " + i, artists: [{ name: "Артист старый " + i }]
  }));
  const fresh = Array.from({ length: 5 }, (_, i) => ({
    id: "new-" + i, name: "Новый трек " + i, artists: [{ name: "Артист новый " + i }]
  }));
  const exclusionIndex = createMusicExclusionIndex({ yandexProfile: { recent: listened } });
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [...listened, ...fresh],
    picks,
    exclusionIndex,
    limit: 10
  });
  assert.equal(picks.length, 10);
  assert.equal(picks.filter(item => exclusionIndex.hasListened(item)).length, 5);
});

test("Russian recommendations allow known Russian artists without requiring a separate like", () => {
  const track = { id: "ru-familiar-new", name: "Новый трек", artists: [{ name: "AMATORY" }] };
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [track],
    picks,
    mode: "russian",
    familiarArtists: new Set(["amatory"]),
    likedArtists: new Set(),
    limit: 10
  });
  assert.deepEqual(picks.map(item => item.id), ["ru-familiar-new"]);
});

test("fast Deezer genre fallback rejects unrelated artists outside the trusted metal candidate pool", () => {
  const candidates = [
    { id: "metal-1", name: "Attila", artists: [{ name: "Attila" }] },
    { id: "metal-2", name: "Ex Libris", artists: [{ name: "Ex Libris" }] },
    { id: "rap-1", name: "zabiłem motyla", artists: [{ name: "Chivas" }] },
    { id: "other-1", name: "Metalcore Christmas", artists: [{ name: "SteSy" }] }
  ];
  const filtered = filterMusicTracksToCandidateArtists(candidates, ["ATtIla", "Ex Libris"]);
  assert.deepEqual(filtered.map(track => track.id), ["metal-1", "metal-2"]);
  assert.deepEqual(filterMusicTracksToCandidateArtists(candidates, []), []);
});

test("Russian catalogue admits metal-scene artists but rejects generic Russian rock", () => {
  assert.equal(isHeavyMusicCatalogArtist({ genres: ["Alternative Metal"], sources: ["Altwall"] }), true);
  assert.equal(isHeavyMusicCatalogArtist({ genres: [], sources: ["More Hate Productions"] }), true);
  assert.equal(isHeavyMusicCatalogArtist({ genres: ["Russian Rock"], sources: ["Altwall"] }), false);
  assert.equal(isHeavyMusicCatalogArtist({ genres: ["Pop Rock"], sources: ["General music directory"] }), false);
});

test("music profile combines Spotify and Yandex artists, tracks, counts and connection status", () => {
  const output = renderMusicProfile({
    spotifyConnected: true,
    spotifyDataAvailable: true,
    artists: [{ name: "Gojira" }],
    tracks: [{ id: "sp-1", name: "Flying Whales", artists: [{ name: "Gojira" }] }],
    recent: [{ id: "sp-r1" }, { id: "sp-r2" }],
    saved: [{ id: "sp-s1" }],
    primaryGenres: ["progressive metal"],
    yandexMusic: {
      connected: true,
      artists: [{ name: "AMATORY" }],
      recent: [{ id: "ym-1", name: "Космо" , artists: [{ name: "AMATORY" }] }],
      saved: [{ id: "ym-2", name: "Черно-белые дни", artists: [{ name: "AMATORY" }] }]
    }
  });
  assert.match(output, /Spotify \+ Яндекс Музыка/);
  assert.match(output, /Spotify: подключён/);
  assert.match(output, /Яндекс Музыка: подключена/);
  assert.match(output, /Gojira/);
  assert.match(output, /AMATORY/);
  assert.match(output, /Spotify — история: 2; любимые треки: 1/);
  assert.match(output, /Яндекс Музыка — история: 1; лайки: 1/);
  assert.match(output, /progressive metal/);
});

test("music profile reports a temporarily unavailable Spotify catalog without hiding cached profile", () => {
  const output = renderMusicProfile({
    spotifyConnected: true,
    spotifyDataAvailable: false,
    artists: [{ name: "Gojira" }],
    yandexMusic: { connected: false, recent: [], saved: [] }
  });
  assert.match(output, /подключён, но каталог временно не отдал свежие данные/);
  assert.match(output, /Яндекс Музыка: не подключена/);
  assert.match(output, /Gojira/);
});

test("explicit music likes are normalized and strongly boost matching artists", () => {
  const learned = normalizeSharedMusicPreferences([{
    category: "music",
    sentiment: "like",
    text: "Исполнитель: While She Sleeps"
  }]);
  assert.deepEqual(learned.likedArtists, ["While She Sleeps"]);
  const likedTrack = { artists: [{ name: "While She Sleeps" }] };
  const unrelatedTrack = { artists: [{ name: "Polaris" }] };
  assert.equal(getMusicFeedbackScoreBonus(likedTrack, learned.likedArtists), 35);
  assert.equal(getMusicFeedbackScoreBonus(unrelatedTrack, learned.likedArtists), 0);
});


test("synthetic isolated-catalogue tracks are identified and excluded from user-facing candidate pools", () => {
  const fixtures = [
    { id: "deezer-test-119", name: "Doomsday", artists: [{ id: "test-artist-Architects", name: "Architects" }], album: { id: "test-album-119", name: "Isolated test catalogue" } },
    { id: "test-track-1", name: "Placeholder", artists: [{ name: "Band" }] },
    { id: "deezer-136195268", name: "Круги на воде", artists: [{ id: "deezer-artist-123", name: "СЛОТ" }], album: { id: "deezer-album-14562658", name: "Круги на воде" } }
  ];
  assert.equal(isSyntheticMusicTrack(fixtures[0]), true);
  assert.equal(isSyntheticMusicTrack(fixtures[1]), true);
  assert.equal(isSyntheticMusicTrack(fixtures[2]), false);
});


test("Deezer metadata enrichment fills missing Russian track year and genre and persists provider metadata in D1", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map();
  const calls = [];
  const userAgents = [];
  const recordingAttempts = new Map();
  let deezerAlbum202Attempts = 0;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT key, value")) {
                const value = store.get(args[0]);
                return value ? { key: args[0], value } : null;
              }
              return null;
            },
            async run() {
              if (sql.includes("INSERT INTO blob_objects")) store.set(args[0], args[1]);
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
  globalThis.fetch = async (url, init = {}) => {
    const value = String(url);
    calls.push(value);
    if (value.includes('musicbrainz.org/ws/2/')) userAgents.push(init.headers?.["User-Agent"] || "");
    if (value.includes("/artist/101")) return new Response(JSON.stringify({ id: 101, genre_id: 152 }), { status: 200 });
    if (value.includes("/genre/152")) return new Response(JSON.stringify({ id: 152, name: "Metal" }), { status: 200 });
    if (value.includes("/album/202")) {
      deezerAlbum202Attempts++;
      if (deezerAlbum202Attempts === 1) return new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } });
      return new Response(JSON.stringify({ id: 202, release_date: "2018-04-01" }), { status: 200 });
    }
    if (value.includes("/album/204")) return new Response(JSON.stringify({ id: 204, release_date: "" }), { status: 200 });
    if (value.includes("/album/205")) return new Response(JSON.stringify({ id: 205, release_date: "2021-01-01" }), { status: 200 });
    if (value.includes("/track/303")) return new Response(JSON.stringify({ id: 303, release_date: "2018-04-01" }), { status: 200 });
    if (value.includes("/track/304") || value.includes("/track/308") || value.includes("/track/309") || value.includes("/track/311")) return new Response(JSON.stringify({ id: value.includes("/track/304") ? 304 : value.includes("/track/308") ? 308 : value.includes("/track/309") ? 309 : 311, release_date: "" }), { status: 200 });
    if (value.includes("/track/310")) return new Response(JSON.stringify({ id: 310, release_date: "", isrc: "USABC1900001" }), { status: 200 });
    if (value.includes("/track/312")) return new Response(JSON.stringify({ id: 312, release_date: "" }), { status: 200 });
    if (value.includes("/track/313")) return new Response(JSON.stringify({ id: 313, release_date: "" }), { status: 200 });
    if (value.includes("/recording/")) {
      const query = new URL(value).searchParams.get("query") || "";
      if (query === "isrc:USABC1900001") {
        return new Response(JSON.stringify({ recordings: [{
          title: "Трек с ISRC",
          "first-release-date": "2020-03-10",
          "artist-credit": [{ name: "Tracktor Bowling", artist: { name: "Tracktor Bowling" } }]
        }] }), { status: 200 });
      }
      if (query.includes("Spotify track without release date")) {
        return new Response(JSON.stringify({ recordings: [{
          title: "Spotify track without release date",
          "first-release-date": "2021-07-14",
          "artist-credit": [{ name: "Test Artist", artist: { name: "Test Artist" } }]
        }] }), { status: 200 });
      }
      if (query.includes("Трек с MusicBrainz recording")) {
        const attempts = (recordingAttempts.get(query) || 0) + 1;
        recordingAttempts.set(query, attempts);
        if (attempts === 1) return new Response("rate limited", { status: 503, headers: { "Retry-After": "0" } });
        return new Response(JSON.stringify({ recordings: [{ title: "Трек с MusicBrainz recording", "first-release-date": "2019-02-01" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ recordings: [] }), { status: 200 });
    }
    if (value.includes("itunes.apple.com/search")) {
      const params = new URL(value).searchParams;
      const term = params.get("term") || "";
      if (params.get("entity") === "album" && term.includes("Louna") && term.includes("The Best Of")) {
        return new Response(JSON.stringify({ results: [
          { artistName: "Louna", collectionName: "The Best Of", releaseDate: "2015-01-01T00:00:00Z" }
        ] }), { status: 200 });
      }
      if (params.get("entity") === "album" && term.includes("Tracktor Bowling") && term.includes("Cherta")) {
        return new Response(JSON.stringify({ results: [
          { artistName: "Tracktor Bowling", collectionName: "Черта", releaseDate: "2005-06-01T00:00:00Z" }
        ] }), { status: 200 });
      }
      if (params.get("entity") === "song" && term.includes("iTunes track fallback")) {
        return new Response(JSON.stringify({ results: [
          { artistName: "No Album Date Artist", trackName: "iTunes track fallback", releaseDate: "2024-02-01T00:00:00Z" }
        ] }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (value.includes("/release-group/")) return new Response(JSON.stringify({ "release-groups": [{ title: "Septima", "first-release-date": "2016-01-01" }] }), { status: 200 });
    if (value.includes("www.bing.com/search")) {
      const query = new URL(value).searchParams.get("q") || "";
      if (query.includes("Штурмуя небеса")) {
        return new Response('<rss><channel><item><title>Штурмуя небеса — Louna — Apple Music — 2012</title><link>https://music.apple.com/us/song/shturmuy-nebesa</link><description>Track Штурмуя небеса by Louna from Время X, released in 2012.</description></item></channel></rss>', { status: 200 });
      }
      if (query.includes("Single without album")) {
        return new Response('<rss><channel><item><title>Single without album — No Album Artist — Apple Music — 2022</title><link>https://music.apple.com/us/song/single-without-album</link><description>Single without album by No Album Artist released in 2022.</description></item></channel></rss>', { status: 200 });
      }
      if (query.includes("Tvangeste")) return new Response("<rss><channel></channel></rss>", { status: 200 });
      if (query.includes("Tracktor Bowling") && query.includes("Cherta")) {
        return new Response('<rss><channel><item><title>Tracktor Bowling — Черта — Apple Music — 2025</title><link>https://music.apple.com/us/album/cherta</link><description>Альбом «Черта» группы Tracktor Bowling вышел в 2005 году.</description></item></channel></rss>', { status: 200 });
      }
      return new Response('<rss><channel><item><title>Louna — The Best Of — 2015</title><link>https://altwall.net/groups.php?show=louna</link><description>Album The Best Of by Louna, released in 2015.</description><pubDate>Thu, 01 Jan 2015 00:00:00 GMT</pubDate></item></channel></rss>', { status: 200 });
    }
    if (value.includes("google.serper.dev/search")) {
      return new Response(JSON.stringify({ organic: [{
        title: "Firestorm — Album by Tvangeste — 2003",
        link: "https://music.apple.com/album/firestorm",
        snippet: "Album Firestorm by Tvangeste released in 2003."
      }] }), { status: 200 });
    }
    if (value.includes("musicbrainz.org")) return new Response(JSON.stringify({ artists: [] }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  };
  const tracks = [{
    id: "deezer-303",
    name: "Трек с датой альбома",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { id: "deezer-album-202", name: "Альбом", release_date: "" },
    _catalogSource: "deezer",
    _deezerArtistId: "101",
    _deezerAlbumId: "202",
    _deezerTrackId: "303"
  }, {
    id: "deezer-304",
    name: "Трек с MusicBrainz recording",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { id: "deezer-album-204", name: "Круги на воде", release_date: "" },
    _catalogSource: "deezer",
    _deezerArtistId: "101",
    _deezerAlbumId: "204",
    _deezerTrackId: "304"
  }, {
    id: "deezer-305", name: "Трек Louna",
    artists: [{ id: "deezer-artist-102", name: "Louna" }],
    album: { name: "Альбом не указан" }, _catalogSource: "deezer", _deezerArtistId: "102"
  }, {
    id: "deezer-306", name: "Трек Wildways",
    artists: [{ id: "deezer-artist-103", name: "Wildways" }],
    album: { name: "Альбом не указан" }, _catalogSource: "deezer", _deezerArtistId: "103"
  }, {
    id: "deezer-307", name: "Трек Сруб",
    artists: [{ id: "deezer-artist-104", name: "Сруб" }],
    album: { name: "Альбом не указан" }, _catalogSource: "deezer", _deezerArtistId: "104"
  }, {
    id: "deezer-308", name: "Трек без записи",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { name: "Septima" }, _catalogSource: "deezer", _deezerArtistId: "101", _deezerTrackId: "308"
  }, {
    id: "deezer-309", name: "Штурмуя небеса",
    artists: [{ id: "deezer-artist-102", name: "Louna" }],
    album: { name: "The Best Of" }, _catalogSource: "deezer", _deezerArtistId: "102", _deezerTrackId: "309"
  }, {
    id: "deezer-310", name: "Трек с ISRC",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { name: "Альбом не указан" }, _catalogSource: "deezer",
    _deezerArtistId: "101", _deezerTrackId: "310", _deezerIsrc: "USABC1900001"
  }, {
    id: "deezer-311", name: "Birth of the Hero",
    artists: [{ id: "deezer-artist-105", name: "Tvangeste" }],
    album: { name: "Firestorm" }, _catalogSource: "deezer", _deezerArtistId: "105", _deezerTrackId: "311"
  }, {
    id: "deezer-312", name: "Неизвестный трек",
    artists: [{ id: "deezer-artist-102", name: "Louna" }],
    album: { name: "The Best Of" }, _catalogSource: "deezer", _deezerArtistId: "102", _deezerTrackId: "312"
  }, {
    id: "deezer-313", name: "Kholodney",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { name: "Cherta", release_date: "0000-00-00" }, _catalogSource: "deezer", _deezerArtistId: "101", _deezerTrackId: "313"
  }, {
    id: "spotify-test-track",
    name: "Spotify track without release date",
    artists: [{ id: "spotify-test-artist", name: "Test Artist" }],
    album: { name: "Test Album", release_date: "" },
    external_ids: {}
  }, {
    id: "yandex-track-no-album",
    name: "Single without album",
    artists: [{ id: "yandex-artist-no-album", name: "No Album Artist" }],
    album: { name: "Альбом не указан", release_date: "" },
    _catalogSource: "yandex"
  }, {
    id: "yandex-second-to-sun-leviathan",
    name: "Marsch Der Wölfe",
    artists: [{ id: "yandex-second-to-sun", name: "Second to Sun" }],
    album: { name: "Leviathan", release_date: "" },
    _catalogSource: "yandex"
  }, {
    id: "yandex-arcanum-pax-instrumental",
    name: "Wake up (Instrumental Version)",
    artists: [{ id: "yandex-arcanum", name: "Arcanum Sanctum" }],
    album: { name: "Pax (Instrumental Version)", release_date: "" },
    _catalogSource: "yandex"
  }, {
    id: "yandex-itunes-year-fallback",
    name: "iTunes track fallback",
    artists: [{ id: "yandex-itunes-artist", name: "No Album Date Artist" }],
    album: { name: "No Album Date", release_date: "" },
    _catalogSource: "yandex"
  }, {
    id: "yandex-falling-in-reverse",
    name: "Coming Home",
    artists: [{ id: "yandex-fir-artist", name: "Falling in Reverse" }],
    album: { name: "Coming Home", release_date: "2017-01-01" },
    _catalogSource: "yandex"
  }, {
    id: "yandex-srub-elezhivika",
    name: "Умирая радуй",
    artists: [{ id: "yandex-srub-artist", name: "Сруб" }],
    album: { name: "Ележивика", release_date: "" },
    _catalogSource: "yandex"
  }, {
    id: "deezer-314", name: "Deezer track without internal source marker",
    artists: [{ id: "deezer-artist-101", name: "Tracktor Bowling" }],
    album: { id: "deezer-album-205", name: "Unmarked album", release_date: "" },
    external_urls: { deezer: "https://www.deezer.com/track/314" },
    _deezerArtistId: "101", _deezerAlbumId: "205", _deezerTrackId: "314"
  }];
  try {
    const first = await enrichTrackMetadata("", tracks, { DB: db, SERPER_API_KEY: "test-key" });
    assert.equal(first[0].album.release_date, "2018-04-01", "Deezer album dates should recover after a transient 429");
    assert.equal(deezerAlbum202Attempts, 2, "Deezer album metadata should retry a transient rate limit");
    assert.equal(first[1].album.release_date, "2019-02-01");
    assert.equal(first[5].album.release_date, "2016-01-01");
    assert.equal(first[6].album.release_date, "2012");
    assert.equal(first[7].album.release_date, "2020-03-10");
    assert.equal(first[8].album.release_date, "2003");
    assert.equal(first[9].album.release_date, "2015-01-01T00:00:00Z");
    assert.equal(first[10].album.release_date, "2005-06-01T00:00:00Z");
    assert.equal(first[11].album.release_date, "2021-07-14", "Spotify tracks should receive release-year enrichment too");
    assert.equal(first[12].album.release_date, "2022", "tracks without album titles should still receive trusted release-year lookup");
    assert.equal(first[13].album.release_date, "2020-09-27", "Second to Sun Leviathan year should use the band's official Bandcamp release date");
    assert.equal(first[13].album.release_source, "Bandcamp");
    assert.equal(first[14].album.release_date, "2026-11-06", "Arcanum Sanctum instrumental EP year should use the official Bandcamp release date");
    assert.equal(first[14].album.release_source, "Bandcamp");
    assert.equal(first[15].album.release_date, "2024-02-01T00:00:00Z", "track-level Apple Music lookup should fill a missing album year");
    assert.ok(first[16].genreInfo.genres.some(genre => genre.name === "Post-Hardcore"), "Falling in Reverse should receive attributed MusicBrainz genres: " + JSON.stringify(first[16]));
    assert.ok(first[16].genreInfo.sources.includes("MusicBrainz"));
    assert.equal(first[17].album.release_date, "2025-08-29", "Сруб Ележивика year should use the MusicBrainz release event");
    assert.equal(first[18].album.release_date, "2021-01-01", "Deezer IDs and links should trigger provider enrichment even when the internal source marker was lost");
    assert.equal(first[17].album.release_source, "MusicBrainz");
    const curatedCard = buildTrackRecommendationMessages("Проверка", [first[14]])[0];
    assert.match(curatedCard.text, /Источник года: <a href="https:\/\/arcanumsanctum\.bandcamp\.com\/album\/pax-instrumental-version">Bandcamp<\/a>/);
    assert.match(curatedCard.text, /^<b>Проверка<\/b>/);
    assert.match(curatedCard.text, /<tg-spoiler>Альбом: Pax \(Instrumental Version\)/);
    assert.match(curatedCard.text, /<\/tg-spoiler>$/);
    const normalizedIsrcTrack = normalizeDeezerTrack({ id: 311, title: "ISRC normalization", isrc: "usabc1900001", artist: { id: 101, name: "Tracktor Bowling" }, album: { id: 202, title: "Album" } });
    assert.equal(normalizedIsrcTrack._deezerIsrc, "USABC1900001");
    assert.ok(first[0].genreInfo.genres.some(genre => genre.name === "Metal"));
    assert.ok(first[0].genreInfo.genres.some(genre => genre.name === "Nu Metal"));
    assert.ok(first[0].genreInfo.sources.includes("Deezer"));
    assert.ok(first[0].genreInfo.sources.includes("Altwall"));
    assert.ok(first[2].genreInfo.genres.some(genre => genre.name === "Post-Grunge"));
    assert.ok(first[3].genreInfo.genres.some(genre => genre.name === "Melodic Metalcore"));
    assert.ok(first[4].genreInfo.genres.some(genre => genre.name === "Post-Black Metal"));
    assert.ok(store.has("music-metadata/artist-name/v3/tracktor%20bowling"));
    assert.ok(store.has("music-metadata/deezer-artist/101"));
    assert.ok(store.has("music-metadata/deezer-album/v15/202"));
    assert.ok(store.has("music-metadata/deezer-track/v15/304"));
    assert.ok(store.has("music-metadata/deezer-track/v15/310"));
    assert.ok(store.has("music-metadata/deezer-track/v15/313"));
    assert.ok(store.has("music-metadata/release-year-v21/tracktor%20bowling%7C%D1%82%D1%80%D0%B5%D0%BA%20%D1%81%20musicbrainz%20recording%7C%D0%BA%D1%80%D1%83%D0%B3%D0%B8%20%D0%BD%D0%B0%20%D0%B2%D0%BE%D0%B4%D0%B5"));
    assert.ok(store.has("music-metadata/release-year-v21/tracktor%20bowling%7C%D1%82%D1%80%D0%B5%D0%BA%20%D0%B1%D0%B5%D0%B7%20%D0%B7%D0%B0%D0%BF%D0%B8%D1%81%D0%B8%7Cseptima"));
    assert.ok(store.has("music-metadata/release-year-v21/louna%7C%D1%88%D1%82%D1%83%D1%80%D0%BC%D1%83%D1%8F%20%D0%BD%D0%B5%D0%B1%D0%B5%D1%81%D0%B0%7Cthe%20best%20of"));
    assert.ok(store.has("music-metadata/release-year-v21/tvangeste%7Cbirth%20of%20the%20hero%7Cfirestorm"));
    assert.ok(store.has("music-metadata/release-year-v21/louna%7C%D0%BD%D0%B5%D0%B8%D0%B7%D0%B2%D0%B5%D1%81%D1%82%D0%BD%D1%8B%D0%B9%20%D1%82%D1%80%D0%B5%D0%BA%7Cthe%20best%20of"));
    assert.ok(store.has("music-metadata/release-year-v21/tracktor%20bowling%7Ckholodney%7Ccherta"));
    assert.ok(store.has("music-metadata/release-year-v21/no%20album%20artist%7Csingle%20without%20album%7C%D0%B0%D0%BB%D1%8C%D0%B1%D0%BE%D0%BC%20%D0%BD%D0%B5%20%D1%83%D0%BA%D0%B0%D0%B7%D0%B0%D0%BD"));
    const isrcCacheKey = "music-metadata/release-year-v21/" + encodeURIComponent("tracktor bowling|трек с isrc|альбом не указан");
    assert.ok(store.has(isrcCacheKey));
    assert.equal([...recordingAttempts.values()][0], 2);
    assert.ok(userAgents.length >= 2 && userAgents.every(value => value.includes("github.com/b0r0vlev33-eng/alice-gemini-serper-template")));
    assert.equal(calls.filter(url => url.includes("/track/303")).length, 0);
    assert.equal(calls.filter(url => url.includes("/track/304")).length, 1);
    assert.equal(calls.filter(url => url.includes("/track/313")).length, 1);
    const providerCalls = calls.filter(url => /api\.deezer\.com\/(artist\/101|genre\/152|album\/202|album\/204|track\/304|track\/309|track\/310|track\/311|track\/312)/.test(url)).length;
    const musicBrainzCalls = calls.filter(url => url.includes("musicbrainz.org/ws/2/")).length;
    const webSearchCalls = calls.filter(url => url.includes("www.bing.com/search") || url.includes("google.serper.dev/search")).length;
    const appleSearchCalls = calls.filter(url => url.includes("itunes.apple.com/search")).length;
    await enrichTrackMetadata("", tracks, { DB: db, SERPER_API_KEY: "test-key" });
    const providerCallsAfterSecondPass = calls.filter(url => /api\.deezer\.com\/(artist\/101|genre\/152|album\/202|album\/204|track\/304|track\/309|track\/310|track\/311|track\/312)/.test(url)).length;
    const musicBrainzCallsAfterSecondPass = calls.filter(url => url.includes("musicbrainz.org/ws/2/")).length;
    const webSearchCallsAfterSecondPass = calls.filter(url => url.includes("www.bing.com/search") || url.includes("google.serper.dev/search")).length;
    const appleSearchCallsAfterSecondPass = calls.filter(url => url.includes("itunes.apple.com/search")).length;
    assert.equal(providerCallsAfterSecondPass, providerCalls);
    assert.equal(musicBrainzCallsAfterSecondPass, musicBrainzCalls);
    assert.equal(webSearchCallsAfterSecondPass, webSearchCalls);
    assert.equal(appleSearchCallsAfterSecondPass, appleSearchCalls);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
