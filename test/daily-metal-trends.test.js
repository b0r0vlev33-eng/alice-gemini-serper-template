import test from "node:test";
import assert from "node:assert/strict";
import { filterPreviouslyOfferedTracks, selectDailyTrendTracks, parseYouTubeSongResults, chooseSongOfDay, getSongOfDayCandidates, buildDailyTrendDigest, scoreDeezerFallbackTrack } from "../src/daily-metal-trends.js";

const track = (title, artist = "Gojira") => ({
  kind: "track",
  title,
  artists: [{ name: artist }]
});

test("daily music radar suppresses tracks offered within the last 30 days", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [{
    key: "stranded|gojira",
    offeredAt: "2026-12-01T04:00:00.000Z"
  }];
  const result = filterPreviouslyOfferedTracks([
    track("Stranded"),
    track("Silvera"),
    track("Stranded", "Another Artist")
  ], offered, now);
  assert.deepEqual(result.map(item => item.title), ["Silvera", "Stranded"]);
});

test("daily music radar suppresses a track only during the 30-day cooldown", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [{
    key: "stranded|gojira",
    offeredAt: "2026-10-01T04:00:00.000Z"
  }];
  const result = filterPreviouslyOfferedTracks([track("Stranded")], offered, now);
  assert.equal(result.length, 1, "an offer older than 30 days may return to the charts");
});

test("daily music radar ignores malformed offer-history entries", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [
    { key: "stranded|gojira", offeredAt: "not-a-date" },
    { key: "silvera|gojira", offeredAt: "not-a-date" }
  ];
  const result = filterPreviouslyOfferedTracks([track("Stranded"), track("Silvera")], offered, now);
  assert.equal(result.length, 2);
});


test("daily music radar fills all eight slots by searching deeper than the first four chart positions", () => {
  const groups = [
    [track("A"), track("B"), track("C"), track("D"), track("E"), track("F"), track("G"), track("H")],
    [track("A"), track("B"), track("C"), track("D")]
  ];
  const result = selectDailyTrendTracks(groups, 8);
  assert.equal(result.length, 8);
  assert.deepEqual(result.map(item => item.title), ["A", "B", "C", "D", "E", "F", "G", "H"]);
});

test("daily music radar deduplicates overlapping charts and fills from later positions", () => {
  const groups = [
    [track("Shared 1"), track("Shared 2"), track("Shared 3"), track("Shared 4"), track("Russia 5"), track("Russia 6")],
    [track("Shared 1"), track("Shared 2"), track("Shared 3"), track("Shared 4"), track("World 5"), track("World 6")]
  ];
  const result = selectDailyTrendTracks(groups, 8);
  assert.deepEqual(result.map(item => item.title), [
    "Shared 1", "Shared 2", "Shared 3", "Shared 4", "Russia 5", "World 5", "Russia 6", "World 6"
  ]);
});

test("daily music radar excludes recent repeats before filling the digest", () => {
  const now = Date.parse("2026-12-10T07:00:00+03:00");
  const offered = [{ key: "stranded|gojira", offeredAt: "2026-12-01T04:00:00.000Z" }];
  const result = filterPreviouslyOfferedTracks([track("Stranded"), track("Silvera")], offered, now);
  assert.deepEqual(result.map(item => item.title), ["Silvera"]);
});


test("YouTube music discovery keeps official standalone tracks and parses artist/title", () => {
  const result = parseYouTubeSongResults([
    { title: "Spiritbox - Soft Spine (Official Music Video)", link: "https://www.youtube.com/watch?v=abc123", snippet: "New single 2026 metalcore" },
    { title: "Architects - Curse | Official Music Video", link: "https://www.youtube.com/watch?v=abc456", snippet: "New single" },
    { title: "Gojira - Stranded reaction and review", link: "https://www.youtube.com/watch?v=review1", snippet: "Reaction" },
    { title: "Full album 2026 (Official Audio)", link: "https://www.youtube.com/watch?v=album1", snippet: "Full album" },
    { title: "Stevie T - Metalcore Song (Official Music Video)", link: "https://www.youtube.com/watch?v=parody1", snippet: "Comedy parody song" },
    { title: "New metalcore music", link: "https://example.com/watch?v=bad", snippet: "Official video" }
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Soft Spine");
  assert.equal(result[0].artists[0].name, "Spiritbox");
  assert.equal(result[0].url, "https://www.youtube.com/watch?v=abc123");
  assert.equal(result[0].officialLabel, "Official Music Video");
  assert.equal(result[1].title, "Curse");
});

test("unrelated 2026 mention in a YouTube snippet does not make the matched song look like a new release", () => {
  const result = parseYouTubeSongResults([
    {
      title: "Bring Me The Horizon - Dehumanized (Official Video)",
      link: "https://www.youtube.com/watch?v=abc111",
      snippet: "Pray for Plagues (2026 Repented - Official Lyric Video)"
    },
    {
      title: "Bring Me The Horizon - Throne (Official Video)",
      link: "https://www.youtube.com/watch?v=abc222",
      snippet: "Official music video"
    }
  ]);
  assert.equal(result.length, 2);
  assert.ok(Math.abs(result[0].relevanceScore - result[1].relevanceScore) < 0.02);
});

test("song of the day excludes listened, saved, recently offered and already listed tracks", () => {
  const candidates = [
    { ...track("Already Heard"), relevanceScore: 10 },
    { ...track("Recently Offered"), relevanceScore: 9 },
    { ...track("In The Digest"), relevanceScore: 8 },
    { ...track("Fresh Pick"), relevanceScore: 7 }
  ];
  const excluded = new Set(["already heard|gojira"]);
  const offered = [{ key: "recently offered|gojira", offeredAt: "2026-12-09T04:00:00.000Z" }];
  const picked = chooseSongOfDay(
    candidates, excluded, offered, [track("In The Digest")],
    Date.parse("2026-12-10T07:00:00+03:00")
  );
  assert.equal(picked.title, "Fresh Pick");
});

test("song of the day prefers the strongest official YouTube candidate", () => {
  const picked = chooseSongOfDay([
    { ...track("Lower Score"), relevanceScore: 3 },
    { ...track("Best Match"), relevanceScore: 7 }
  ]);
  assert.equal(picked.title, "Best Match");
});

test("morning digest renders a separate song of the day with its reason and YouTube link", () => {
  const song = {
    ...track("New Track", "New Band"),
    url: "https://www.youtube.com/watch?v=abc123",
    recommendationReason: "Подходит по жанру и не найден в доступной истории."
  };
  const message = buildDailyTrendDigest([], "2026-12-09", "Утренний срез.", song);
  assert.match(message, /ПЕСНЯ ДНЯ/);
  assert.match(message, /New Band — New Track/);
  assert.match(message, /Подходит по жанру/);
  assert.ok(message.includes("youtube.com/watch?v=abc123"));
});


test("song of the day falls back to public music charts when Serper has no credits", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("google.serper.dev")) {
      return Response.json({ message: "Not enough credits" }, { status: 400 });
    }
    if (target.includes("api.music.yandex.net/landing3/chart")) {
      return Response.json({
        tracks: [
          { track: { id: "101", title: "Silvera", artists: [{ id: "g1", name: "Gojira" }] } },
          { track: { id: "102", title: "Stranded", artists: [{ id: "g1", name: "Gojira" }] } },
          { track: { id: "103", title: "Bleed", artists: [{ id: "g2", name: "Meshuggah" }] } }
        ]
      });
    }
    if (target.includes("api.music.yandex.net/artists/")) {
      return Response.json({ result: { artist: { genres: ["metal"] } } });
    }
    if (target.includes("charts.youtube.com")) {
      return Response.json({
        contents: {
          sectionListRenderer: {
            contents: [{
              musicAnalyticsSectionRenderer: {
                content: {
                  trackTypes: [{
                    trackViews: [{
                      title: "Silvera",
                      artists: [{ name: "Gojira" }],
                      encryptedVideoId: "test-video-123"
                    }]
                  }],
                  videos: []
                }
              }
            }]
          }
        }
      });
    }
    if (target.includes("api.deezer.com")) return Response.json({ data: [] });
    throw new Error("Unexpected URL: " + target);
  };
  try {
    const result = await getSongOfDayCandidates("test-serper-key");
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.serperCandidateCount, 0);
    assert.ok(result.candidates.length >= 1);
    const song = chooseSongOfDay(result.candidates);
    assert.equal(song.title, "Silvera");
    assert.match(song.url, /youtube\.com\/watch\?v=test-video-123/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Deezer fallback assigns meaningful scores and prefers fresh tracks from preferred metal artists", () => {
  const now = Date.parse("2026-12-10T00:00:00.000Z");
  const preferredFresh = scoreDeezerFallbackTrack({
    artist: { name: "Lamb of God" }, rank: 850000,
    album: { release_date: "2025-08-01" }
  }, ["Gojira", "Lamb of God"], 1, 0, now);
  const genericOld = scoreDeezerFallbackTrack({
    artist: { name: "Unknown Metal Band" }, rank: 120000,
    album: { release_date: "2010-01-01" }
  }, [], 7, 7, now);
  const preferredOld = scoreDeezerFallbackTrack({
    artist: { name: "Gojira" }, rank: 0,
    album: { release_date: "2008-01-01" }
  }, [], 0, 0, now);
  assert.ok(preferredFresh > genericOld);
  assert.ok(preferredFresh > 0);
  assert.ok(preferredOld > 0, "missing popularity and old release dates must not produce a zero score");
});

test("Deezer fallback chooses the higher-scored duplicate across artist searches", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = String(url);
    if (target.includes("google.serper.dev")) return Response.json({ message: "Not enough credits" }, { status: 400 });
    if (target.includes("api.music.yandex.net/landing3/chart")) return Response.json({ tracks: [] });
    if (target.includes("charts.youtube.com")) return Response.json({ contents: { sectionListRenderer: { contents: [] } } });
    if (target.includes("api.deezer.com/chart/")) return Response.json({ data: [] });
    if (target.includes("api.deezer.com/search/track")) {
      const isGojira = decodeURIComponent(new URL(target).searchParams.get("q") || "").includes("Gojira");
      return Response.json({ data: [{
        title: "Shared Track",
        artist: { name: "Gojira" },
        rank: isGojira ? 700000 : 1000,
        album: { release_date: isGojira ? "2025-01-01" : "2010-01-01" },
        link: "https://www.deezer.com/track/777"
      }] });
    }
    throw new Error("Unexpected URL: " + target);
  };
  try {
    const result = await getSongOfDayCandidates("test-serper-key");
    assert.equal(result.candidates.length, 1);
    assert.ok(result.candidates[0].relevanceScore > 0);
    assert.ok(result.candidates[0].relevanceScore > 20);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("song of the day falls back to Deezer artist search and YouTube when charts are empty", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("google.serper.dev")) {
      return Response.json({ message: "Not enough credits" }, { status: 400 });
    }
    if (target.includes("api.music.yandex.net/landing3/chart")) {
      return Response.json({ tracks: [] });
    }
    if (target.includes("charts.youtube.com")) {
      return Response.json({ contents: { sectionListRenderer: { contents: [] } } });
    }
    if (target.includes("api.deezer.com/chart/")) return Response.json({ data: [] });
    if (target.includes("api.deezer.com/search/track")) {
      return Response.json({
        data: [{
          title: "Stranded",
          artist: { name: "Gojira" },
          link: "https://www.deezer.com/track/123"
        }]
      });
    }
    throw new Error("Unexpected URL: " + target);
  };
  try {
    const result = await getSongOfDayCandidates("test-serper-key");
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.serperCandidateCount, 0);
    assert.equal(result.fallbackSource, "Deezer artist search → YouTube");
    const song = chooseSongOfDay(result.candidates);
    assert.equal(song.title, "Stranded");
    assert.match(song.url, /youtube\.com\/results\?search_query=/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("morning digest labels a YouTube search link as search, not direct playback", () => {
  const song = {
    ...track("Into Oblivion", "Lamb Of God"),
    url: "https://www.youtube.com/results?search_query=Lamb%20Of%20God%20Into%20Oblivion",
    source: "Deezer · поиск по тяжёлой сцене",
    recommendationReason: "Запасной выбор из каталога Deezer. Ссылка открывает поиск композиции на YouTube."
  };
  const message = buildDailyTrendDigest([], "2026-12-10", "", song);
  assert.match(message, /Найти на YouTube/);
  assert.doesNotMatch(message, /Слушать на YouTube/);
});

test("morning digest labels a direct official YouTube video as an open link", () => {
  const song = {
    ...track("Soft Spine", "Spiritbox"),
    url: "https://www.youtube.com/watch?v=abc123",
    source: "YouTube · официальные музыкальные видео"
  };
  const message = buildDailyTrendDigest([], "2026-12-10", "", song);
  assert.match(message, /Открыть на YouTube/);
  assert.doesNotMatch(message, /Найти на YouTube/);
});
