import test from "node:test";
import assert from "node:assert/strict";
import { isRussianLanguageTrack, normalizeDeezerTrack, enrichTrackMetadata, createMusicExclusionIndex, addEligibleRecommendationTracks, buildTrackRecommendationMessages, buildVoiceTrackSummary, normalizeSharedMusicPreferences } from "../src/spotify-handler.js";

const track = (name, artist, album = "Album") => ({
  name, artists: [{ name: artist }], album: { name: album }
});

test("music language split recognizes Russian lyrics, known Russian metal acts, and foreign tracks", () => {
  assert.equal(isRussianLanguageTrack(track("Крылья", "Stigmata", "Мой мир")), true);
  assert.equal(isRussianLanguageTrack(track("Dead Memories", "Slipknot", "All Hope Is Gone")), false);
  assert.equal(isRussianLanguageTrack(track("Amnesia", "AMATORY", "AMATORY")), true);
  assert.equal(isRussianLanguageTrack(track("Земля", "Bring Me The Horizon", "Земля")), true);
});

test("shared learning preferences distinguish liked and avoided music artists and genres", () => {
  const learned = normalizeSharedMusicPreferences([
    { category: "music", sentiment: "like", text: "Исполнитель: Gojira" },
    { category: "music", sentiment: "avoid", text: "Исполнитель: Nickelback" },
    { category: "music", sentiment: "like", text: "metalcore" },
    { category: "music", sentiment: "avoid", text: "deathcore" },
    { category: "cinema", sentiment: "like", text: "dark detective films" }
  ]);
  assert.deepEqual(learned, {
    likedArtists: ["Gojira"],
    avoidedArtists: ["Nickelback"],
    likedGenres: ["metalcore"],
    avoidedGenres: ["deathcore"]
  });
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
  const withoutLinks = normalizeDeezerTrack({
    id: 102,
    title: "No Link Track",
    artist: { id: 124, name: "Example Metal Band" },
    album: { id: 457, title: "No Link Album" }
  });
  assert.equal(withoutLinks.external_urls.deezer, "https://www.deezer.com/track/102");
  assert.equal(withoutLinks.album.external_urls.deezer, "https://www.deezer.com/album/457");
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

test("genre enrichment covers more than four distinct artists without dropping later tracks", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "musicbrainz.org" && url.pathname === "/ws/2/artist/") {
      const match = url.searchParams.get("query")?.match(/^artist:"(.+)"$/);
      const name = match?.[1] || "Unknown";
      return Response.json({ artists: [{ id: "mb-" + encodeURIComponent(name), name }] });
    }
    if (url.hostname === "musicbrainz.org" && url.pathname.startsWith("/ws/2/artist/")) {
      return Response.json({ genres: [{ name: "metalcore" }], tags: [] });
    }
    if (url.hostname === "api.deezer.com" && url.pathname === "/search/artist") {
      const name = url.searchParams.get("q") || "Unknown";
      return Response.json({ data: [{ id: "101", name }] });
    }
    if (url.hostname === "api.deezer.com" && url.pathname === "/artist/101") {
      return Response.json({ genre: { name: "Metalcore" } });
    }
    return Response.json({}, { status: 404 });
  };
  try {
    const tracks = Array.from({ length: 7 }, (_, index) => ({
      id: "yandex-" + index,
      name: "Track " + index,
      artists: [{ name: "Artist " + index }],
      album: { name: "Album " + index },
      _catalogSource: "yandex"
    }));
    const enriched = await enrichTrackMetadata("", tracks);
    assert.equal(enriched.length, 7);
    assert.ok(enriched.every(track => track.genreInfo.genres.some(genre => /metalcore/i.test(genre.name))));
    assert.ok(enriched.every(track => track.genreInfo.sources.includes("MusicBrainz")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("The Ghost Inside receives independently sourced metalcore and melodic hardcore tags when catalogs are sparse", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({}, { status: 404 });
  try {
    const [enriched] = await enrichTrackMetadata("", [{
      id: "yandex-ghost-inside",
      name: "Engine 45",
      artists: [{ name: "The Ghost Inside" }],
      album: { name: "Get What You Give", release_date: "2012-06-19" },
      _catalogSource: "yandex"
    }], {});
    assert.deepEqual(enriched.genreInfo.genres.map(genre => genre.name).sort(), ["metalcore", "melodic hardcore"].sort());
    assert.ok(enriched.genreInfo.sources.includes("Apple Music"));
    assert.ok(enriched.genreInfo.sources.includes("Epitaph Records"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Spotify profile snapshot remains usable when live Spotify data is unavailable", async () => {
  const { mergeMusicProfiles, hasUsableMusicProfile } = await import("../src/spotify-handler.js");
  const cached = {
    artists: [{ id: "a1", name: "AMATORY" }],
    tracks: [{ id: "t1", name: "Юность", artists: [{ name: "AMATORY" }] }],
    recent: [{ id: "t2", name: "Амнезия", artists: [{ name: "AMATORY" }] }],
    saved: [{ id: "t3", name: "Крылья", artists: [{ name: "Stigmata" }] }],
    libraryArtists: [{ id: "a2", name: "Trivium" }],
    genres: ["metalcore", "deathcore"],
    primaryGenres: ["metalcore"],
    broadGenres: ["metal"],
    topTracksAvailable: true
  };
  const unavailable = { artists: [], tracks: [], recent: [], saved: [], libraryArtists: [], genres: [], primaryGenres: [], broadGenres: [] };
  assert.equal(hasUsableMusicProfile(unavailable), false);
  const restored = mergeMusicProfiles(unavailable, cached);
  assert.deepEqual(restored.artists.map(item => item.name), ["AMATORY"]);
  assert.deepEqual(restored.tracks.map(item => item.name), ["Юность"]);
  assert.deepEqual(restored.recent.map(item => item.name), ["Амнезия"]);
  assert.deepEqual(restored.saved.map(item => item.name), ["Крылья"]);
  assert.deepEqual(restored.libraryArtists.map(item => item.name), ["Trivium"]);
  assert.deepEqual(restored.primaryGenres, ["metalcore"]);
  assert.equal(restored.topTracksAvailable, true);
});

test("fresh Spotify profile data is merged with the saved snapshot without losing prior tracks", async () => {
  const { mergeMusicProfiles } = await import("../src/spotify-handler.js");
  const cached = {
    artists: [{ id: "a1", name: "AMATORY" }],
    tracks: [{ id: "old", name: "Old Track" }],
    recent: [{ id: "recent-old", name: "Old Recent" }],
    saved: [],
    libraryArtists: [{ id: "a2", name: "Trivium" }],
    genres: ["metalcore"]
  };
  const live = {
    artists: [{ id: "a3", name: "Gojira" }],
    tracks: [{ id: "new", name: "New Track" }],
    recent: [{ id: "recent-new", name: "New Recent" }],
    saved: [],
    libraryArtists: [],
    genres: ["progressive metal"],
    primaryGenres: ["progressive metal"],
    broadGenres: [],
    topTracksAvailable: true
  };
  const merged = mergeMusicProfiles(live, cached);
  assert.deepEqual(merged.artists.map(item => item.name), ["Gojira", "AMATORY"]);
  assert.deepEqual(merged.tracks.map(item => item.name), ["New Track", "Old Track"]);
  assert.deepEqual(merged.recent.map(item => item.name), ["New Recent", "Old Recent"]);
  assert.deepEqual(merged.libraryArtists.map(item => item.name), ["Trivium"]);
  assert.deepEqual(merged.genres, ["progressive metal", "metalcore"]);
});


test("music recommendations exclude Yandex history and likes across Spotify catalog IDs", () => {
  const index = createMusicExclusionIndex({
    yandexProfile: {
      recent: [{ id: "yandex-11", name: "Another Life", artists: [{ name: "Motionless In White" }] }],
      saved: [{ id: "yandex-22", name: "Юность", artists: [{ name: "AMATORY" }] }]
    }
  });
  const historyTrack = { id: "spotify-track-1", name: "Another Life", artists: [{ name: "Motionless In White" }] };
  const likedTrack = { id: "spotify-track-2", name: "Юность", artists: [{ name: "AMATORY" }] };
  assert.equal(index.hasListened(historyTrack), true);
  assert.equal(index.hasListened(likedTrack), true);
  assert.equal(index.has(historyTrack), false);
  assert.equal(index.has(likedTrack), false);
  assert.equal(index.has({ id: "spotify-track-3", name: "New Song", artists: [{ name: "New Band" }] }), false);
});

test("music recommendations exclude Spotify library IDs, recent suggestions, and disliked feedback", () => {
  const index = createMusicExclusionIndex({
    spotifyProfile: {
      tracks: [{ id: "spotify-liked-id", name: "Saved Song", artists: [{ name: "Saved Artist" }] }]
    },
    listenedTrackIds: ["spotify-recent-id"],
    recommendationState: {
      recentTrackIds: ["already-suggested-id"],
      recentTrackKeys: ["already suggested|another band"],
      feedback: {
        "disliked-id": { vote: "dislike", primaryArtist: "Disliked Band" },
        "disliked-key-id": { vote: "dislike" }
      },
      trackMeta: {
        "disliked-key-id": { name: "Never Again", primaryArtist: "Different Artist" }
      }
    }
  });
  const savedTrack = { id: "spotify-liked-id", name: "Saved Song", artists: [{ name: "Saved Artist" }] };
  const listenedTrack = { id: "spotify-recent-id", name: "Recent Song", artists: [{ name: "Recent Artist" }] };
  assert.equal(index.hasListened(savedTrack), true);
  assert.equal(index.hasListened(listenedTrack), true);
  assert.equal(index.has(savedTrack), false);
  assert.equal(index.has(listenedTrack), false);
  assert.equal(index.has({ id: "already-suggested-id", name: "Old Song", artists: [{ name: "Old Artist" }] }), true);
  assert.equal(index.has({ id: "new-id", name: "Already Suggested", artists: [{ name: "Another Band" }] }), true);
  assert.equal(index.has({ id: "new-disliked-artist", name: "New Track", artists: [{ name: "Disliked Band" }] }), false);
  assert.equal(index.has({ id: "new-disliked-track", name: "Never Again", artists: [{ name: "Different Artist" }] }), true);
  assert.equal(index.has({ id: "clean-id", name: "Fresh Track", artists: [{ name: "Fresh Artist" }] }), false);
});


test("one disliked track does not blacklist its artist, but repeated dislikes do", () => {
  const single = createMusicExclusionIndex({
    recommendationState: {
      feedback: {
        "track-1": { vote: "dislike", name: "Bad Song", primaryArtist: "Example Band" }
      }
    }
  });
  assert.equal(single.has({ id: "track-1", name: "Bad Song", artists: [{ name: "Example Band" }] }), true);
  assert.equal(single.has({ id: "track-2", name: "Different Song", artists: [{ name: "Example Band" }] }), false);

  const repeated = createMusicExclusionIndex({
    recommendationState: {
      feedback: {
        "track-1": { vote: "dislike", name: "Bad Song", primaryArtist: "Example Band" },
        "track-2": { vote: "dislike", name: "Another Bad Song", primaryArtist: "Example Band" }
      }
    }
  });
  assert.equal(repeated.has({ id: "track-3", name: "New Song", artists: [{ name: "Example Band" }] }), true);
});


test("voice music summaries are short, plain-text and limited to four recommendations", () => {
  const tracks = Array.from({ length: 5 }, (_, index) => ({
    name: "Song " + (index + 1),
    artists: [{ name: "Artist " + (index + 1) }],
    album: { release_date: "2026-01-01" }
  }));
  const summary = buildVoiceTrackSummary("Персональная подборка", tracks, "По твоему профилю.", 4);
  assert.match(summary, /Artist 1 — Song 1, 2026/);
  assert.match(summary, /Artist 4 — Song 4, 2026/);
  assert.doesNotMatch(summary, /Artist 5|Song 5|https?:|<b>/);
});

test("recommendation links open the catalog that actually supplied the track", () => {
  const messages = buildTrackRecommendationMessages("Подборка", [
    {
      id: "deezer-101",
      name: "Engine 45",
      artists: [{ name: "The Ghost Inside" }],
      album: {
        name: "Get What You Give",
        external_urls: {
          spotify: "https://open.spotify.com/search/Get%20What%20You%20Give",
          deezer: "https://www.deezer.com/album/456"
        }
      },
      external_urls: {
        spotify: "https://open.spotify.com/search/Engine%2045",
        deezer: "https://www.deezer.com/track/101"
      },
      _catalogSource: "deezer"
    },
    {
      id: "yandex-202",
      name: "Another Song",
      artists: [{ name: "Another Band" }],
      album: {
        name: "Another Album",
        external_urls: { yandex: "https://music.yandex.ru/album/20" }
      },
      external_urls: { yandex: "https://music.yandex.ru/album/20/track/202" },
      _catalogSource: "yandex"
    }
  ]);
  assert.match(messages[0].text, /Открыть в Deezer/);
  assert.match(messages[0].text, /href="https:\/\/www\.deezer\.com\/track\/101"/);
  assert.match(messages[0].text, /href="https:\/\/www\.deezer\.com\/album\/456"/);
  assert.doesNotMatch(messages[0].text, /href="https:\/\/open\.spotify\.com\/search/);
  assert.match(messages[1].text, /Открыть в Яндекс Музыке/);
  assert.match(messages[1].text, /href="https:\/\/music\.yandex\.ru\/album\/20\/track\/202"/);
});

test("music recommendations show visible details and feedback buttons under each individual track message", () => {
  const messages = buildTrackRecommendationMessages("Новые рекомендации", [
    {
      id: "track-1",
      name: "Engine 45",
      artists: [{ name: "The Ghost Inside" }],
      album: { name: "Get What You Give", release_date: "2012-06-19" },
      external_urls: { spotify: "https://open.spotify.com/track/track-1" },
      genreInfo: { genres: [{ name: "Metalcore" }], sources: ["Deezer"] }
    },
    {
      id: "track-2",
      name: "Far from Heaven",
      artists: [{ name: "Fit For An Autopsy" }],
      album: { name: "Oh What the Future Holds", release_date: "2022-01-14" },
      external_urls: { spotify: "https://open.spotify.com/track/track-2" },
      genreInfo: { genres: [], sources: [] }
    }
  ], "Подобрано по твоему профилю");

  assert.equal(messages.length, 2);
  assert.match(messages[0].text, /Новые рекомендации/);
  assert.match(messages[0].text, /The Ghost Inside — Engine 45/);
  assert.match(messages[0].text, /Альбом: Get What You Give/);
  assert.match(messages[0].text, /Жанры: Metalcore/);
  assert.match(messages[0].text, /Открыть в Spotify/);
  assert.match(messages[0].text, /Поиск на YouTube/);
  assert.match(messages[0].text, /youtube\.com\/results\?search_query=/);
  assert.doesNotMatch(messages[0].text, /tg-spoiler/);
  assert.doesNotMatch(messages[1].text, /tg-spoiler/);
  assert.equal(messages[0].reply_markup.inline_keyboard.length, 1);
  assert.equal(messages[1].reply_markup.inline_keyboard.length, 1);
  assert.equal(messages[0].reply_markup.inline_keyboard[0][0].callback_data, "mf:l:track-1");
  assert.equal(messages[0].reply_markup.inline_keyboard[0][1].callback_data, "mf:d:track-1");
  assert.equal(messages[1].reply_markup.inline_keyboard[0][0].callback_data, "mf:l:track-2");
  assert.equal(messages[1].reply_markup.inline_keyboard[0][1].callback_data, "mf:d:track-2");
});

test("recommendation selector caps listened tracks at half of the actual partial result", () => {
  const listened = Array.from({ length: 8 }, (_, i) => ({
    id: "heard-" + i, name: "Heard " + i, artists: [{ name: "Heard Artist " + i }]
  }));
  const fresh = Array.from({ length: 3 }, (_, i) => ({
    id: "fresh-" + i, name: "Fresh " + i, artists: [{ name: "Fresh Artist " + i }]
  }));
  const index = createMusicExclusionIndex({ spotifyProfile: { saved: listened } });
  const picks = [];
  addEligibleRecommendationTracks({ candidates: [...listened, ...fresh], picks, exclusionIndex: index, limit: 10 });
  assert.equal(picks.length, 6);
  assert.equal(picks.filter(track => index.hasListened(track)).length, 3);
  assert.ok(picks.filter(track => index.hasListened(track)).length <= picks.length / 2);
});

test("Russian selector accepts Cyrillic tracks while rejecting foreign tracks", () => {
  const index = createMusicExclusionIndex();
  const picks = [];
  addEligibleRecommendationTracks({
    candidates: [
      { id: "ru1", name: "Крылья", artists: [{ name: "Слот" }] },
      { id: "en1", name: "Engine 45", artists: [{ name: "The Ghost Inside" }] }
    ],
    picks, exclusionIndex: index, mode: "russian", limit: 10
  });
  assert.deepEqual(picks.map(track => track.id), ["ru1"]);
});

test("Telegram music cards include album, year, verified genre sources, catalog links and feedback buttons", () => {
  const [message] = buildTrackRecommendationMessages("Русская музыка", [{
    id: "yandex-42",
    name: "Новый трек",
    artists: [{ name: "AMATORY" }],
    album: {
      name: "Альбом",
      release_date: "2025-03-10",
      external_urls: { yandex: "https://music.yandex.ru/album/7" }
    },
    external_urls: { yandex: "https://music.yandex.ru/album/7/track/42" },
    genreInfo: {
      genres: [{ name: "Alternative Metal" }],
      sources: ["Altwall"],
      sourceLinks: ["https://altwall.net/artist/amatory"]
    }
  }], "Не более половины подборки — уже прослушанные треки.");
  assert.match(message.text, /Альбом: Альбом/);
  assert.match(message.text, /Жанры: Alternative Metal/);
  assert.match(message.text, /Источники жанров: Altwall/);
  assert.match(message.text, /2025/);
  assert.match(message.text, /music\.yandex\.ru\/album\/7\/track\/42/);
  assert.match(message.text, /altwall\.net/);
  assert.match(message.text, /youtube\.com\/results/);
  assert.deepEqual(message.reply_markup.inline_keyboard[0].map(button => button.callback_data), ["mf:l:yandex-42", "mf:d:yandex-42"]);
});

test("Alice voice music summary includes artist, track, verified genre and release year", () => {
  const summary = buildVoiceTrackSummary("Подборка", [{
    name: "Новый трек",
    artists: [{ name: "AMATORY" }],
    album: { release_date: "2025-03-10" },
    genreInfo: { genres: [{ name: "Alternative Metal" }] }
  }], "", 4);
  assert.match(summary, /AMATORY — Новый трек/);
  assert.match(summary, /Alternative Metal/);
  assert.match(summary, /2025/);
});
