import test from "node:test";
import assert from "node:assert/strict";
import { describeFetchError, parseAltwallGenreIndex, selectImudbGenreBatch, parseAltwallGenreArtists, parseDarksideBandNames, parseDarksideBandEntries, parseMetalUndergroundRussianBands, parseTheMetalNetRussianBands, parseImudbRussianGenreBands, parseRostovRockGroups, parseStrahRostovBands, parseImudbRostovBands, parseMoreHateBands, getSeedMusicCatalog, normalizeMusicCatalogCity, selectAltwallGenreBatch, selectDarksideLetterBatch, selectMusicCatalogSnapshotArtists, getMusicCatalogStats, mapInBatches } from "../src/music-catalog.js";

test("catalog fetch errors are described without throwing", () => {
  const timeout = new Error("The request timed out\nwhile reading");
  timeout.name = "AbortError";
  assert.equal(describeFetchError(timeout), "AbortError:The request timed out while reading");
  assert.equal(describeFetchError({ message: "HTTP 503" }), "Error:HTTP 503");
});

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
  assert.deepEqual(artists[0], { name: "Stigmata", genres: ["Melodic Metalcore"], sources: ["Altwall"], urls: [] });
  const linked = parseAltwallGenreArtists(html, "Melodic Metalcore", "https://altwall.net/genres.php?show=50");
  assert.deepEqual(linked[0].urls, ["https://altwall.net/genres.php?show=50"]);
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


test("Rostov rock encyclopedia parser marks its groups as historical catalog entries", () => {
  const names = parseRostovRockGroups('<a href="/groups/30">Coda</a><a href="/groups/31">День и Вечер</a>');
  assert.deepEqual(names, ["Coda", "День и Вечер"]);
  const catalog = getSeedMusicCatalog();
  const historic = catalog.find(item => item.name === "Coda");
  const current = catalog.find(item => item.name === "Ядрица");
  assert.equal(historic.status, "historical");
  assert.equal(historic.city, "Ростов-на-Дону");
  assert.equal(historic.country, "Россия");
  assert.equal(current.city, "Ростов-на-Дону");
  assert.equal(normalizeMusicCatalogCity("Ростов"), normalizeMusicCatalogCity("Ростов-на-Дону"));
  assert.equal(normalizeMusicCatalogCity("Rostov-on-Don"), normalizeMusicCatalogCity("Ростов"));
  assert.ok(historic.sources.includes("RostovRock Archive"));
  assert.ok(current.genres.includes("Folk Rock"));
  assert.equal(current.status, "reported-current");
});


test("DARKSIDE catalog preserves Russian country metadata for discovery", () => {
  const entries = parseDarksideBandEntries('<a href="/bands/1">Abdication&nbsp; [ Россия ]</a><a href="/bands/2">Amatory</a>');
  assert.deepEqual(entries, [
    { name: "Abdication", country: "Россия", url: "https://www.darkside.ru/bands/1" },
    { name: "Amatory", country: "", url: "https://www.darkside.ru/bands/2" }
  ]);
});


test("DARKSIDE parser reads Russian country from the surrounding band row", () => {
  const entries = parseDarksideBandEntries('<tr><td><a href="/band/77/">Abdication</a></td><td>Россия</td></tr>');
  assert.deepEqual(entries, [{ name: "Abdication", country: "Россия", url: "https://www.darkside.ru/band/77/" }]);
});


test("Metal Underground parser imports Russian bands with city, year and reported status", () => {
  const html = '<table><tr><td><a href="/bands/details.cfm?bandid=123">Wildways</a></td><td>2009</td><td>Moscow</td><td>Active</td><td>3</td></tr></table>';
  const entries = parseMetalUndergroundRussianBands(html);
  assert.deepEqual(entries, [{
    name: "Wildways",
    genres: [],
    sources: ["Metal Underground"],
    urls: ["https://www.metalunderground.com/bands/details.cfm?bandid=123"],
    country: "Россия",
    city: "Moscow",
    formedYear: 2009,
    status: "reported-active",
    artistType: "group"
  }]);
});


test("TheMetalNet parser imports Russian bands and adjacent genre tags", () => {
  const html = '<a href="https://themetalnet.com/band/band-123"><img alt="Image">Ария</a><span>Moscow, 1985</span><a href="/genre/heavy-metal">Heavy Metal</a><a href="/band/jane-air">Jane Air</a>';
  const entries = parseTheMetalNetRussianBands(html);
  assert.deepEqual(entries[0], {
    name: "Ария",
    genres: ["Heavy Metal"],
    sources: ["TheMetalNet"],
    urls: ["https://themetalnet.com/band/band-123"],
    country: "Россия",
    city: "Moscow",
    formedYear: 1985,
    artistType: "group"
  });
  assert.equal(entries[1].name, "Jane Air");
});


test("IMUDB parser imports Russian artists with genre, profile and genre-page provenance", () => {
  const html = '<a href="/artist/abc-123/dominia"><strong>Dominia</strong><span>Russian Melodic Death/Gothic Metal band</span></a><a href="/artist/def-456/absenth">Absenth Group · RU · 2001</a>';
  const entries = parseImudbRussianGenreBands(html, "Melodic Death Metal", "https://imudb.co/genre/melodic-death-metal/russia/");
  assert.deepEqual(entries[0], {
    name: "Dominia",
    genres: ["Melodic Death Metal"],
    sources: ["IMUDB"],
    urls: ["https://imudb.co/artist/abc-123/dominia", "https://imudb.co/genre/melodic-death-metal/russia/"],
    country: "Россия",
    artistType: "group"
  });
  assert.equal(entries[1].name, "Absenth");
  assert.equal(entries[1].artistType, "group");
  assert.equal(entries[1].formedYear, 2001);
});


test("IMUDB genre batch rotates all genres in small sequential-sized groups", () => {
  const genres = [
    ["melodic-death-metal", "Melodic Death Metal"],
    ["death-metal", "Death Metal"],
    ["black-metal", "Black Metal"],
    ["doom-metal", "Doom Metal"],
    ["heavy-metal", "Heavy Metal"],
    ["metalcore", "Metalcore"],
    ["atmospheric-black-metal", "Atmospheric Black Metal"],
    ["gothic-metal", "Gothic Metal"],
    ["folk-metal", "Folk Metal"],
    ["thrash-metal", "Thrash Metal"]
  ];
  const batches = Array.from({ length: 10 }, (_, day) => selectImudbGenreBatch(genres, day, 1));
  assert.ok(batches.every(batch => batch.length === 1));
  assert.equal(new Set(batches.flat().map(([slug]) => slug)).size, 10);
  assert.deepEqual(selectImudbGenreBatch(genres, 0, 1), selectImudbGenreBatch(genres, 0, 1));
});

test("IMUDB genre catalog rotates three genres per day without repeating within a batch", () => {
  const genres = [
    ["melodic-death-metal", "Melodic Death Metal"],
    ["death-metal", "Death Metal"],
    ["black-metal", "Black Metal"],
    ["doom-metal", "Doom Metal"],
    ["heavy-metal", "Heavy Metal"],
    ["metalcore", "Metalcore"],
    ["atmospheric-black-metal", "Atmospheric Black Metal"],
    ["gothic-metal", "Gothic Metal"],
    ["folk-metal", "Folk Metal"],
    ["thrash-metal", "Thrash Metal"]
  ];
  const days = Array.from({ length: 4 }, (_, day) => selectImudbGenreBatch(genres, day, 3));
  assert.deepEqual(days[0], genres.slice(0, 3));
  assert.deepEqual(days[1], genres.slice(3, 6));
  assert.deepEqual(days[2], genres.slice(6, 9));
  assert.deepEqual(days[3], [genres[9], genres[0], genres[1]]);
  assert.ok(days.every(batch => new Set(batch.map(item => item[0])).size === batch.length));
  assert.equal(new Set(days.slice(0, 3).flat().map(item => item[0])).size, 9);
});

test("Altwall expanded genre catalog rotates in bounded batches without losing coverage", () => {
  const genres = Array.from({ length: 60 }, (_, index) => ({ id: String(index), name: "Genre " + index }));
  const selectedGenres = genres.map((item, index) => ({ ...item, name: [
    "Alternative Metal", "Nu Metal", "Metalcore", "Post-Hardcore", "Deathcore",
    "Melodic Metalcore", "Black Metal", "Death Metal", "Progressive Metal",
    "Hard Rock", "Punk Rock", "Grunge", "Screamo", "Mathcore",
    "Gothic Rock", "Industrial Rock", "Stoner Rock", "Rapcore", "Shoegaze",
    "Darkwave", "Folk Rock", "Post-Rock", "Grindcore", "Technical Deathcore",
    "Powerviolence", "Beatdown Hardcore", "Noisecore", "Horror Punk",
    "Ska Punk", "Pop Punk", "Crust", "Goregrind", "Deathgrind", "Post-Punk",
    "Noise Rock", "Deathrock", "New Wave", "Progressive Rock", "Art Rock",
    "Visual Kei", "Psychedelic Rock", "EBM", "Neofolk", "Dark Ambient",
    "Melodic Hardcore", "Crossover", "Moshcore", "Trancecore", "Rap Rock",
    "Britpop", "Indie Rock", "Emocore", "Emo Violence", "Nintendocore",
    "Chaotic Hardcore", "Moshable Metalcore", "Thrashcore (Fastcore)",
    "Math Rock", "Post-Grunge", "Grunge"
  ][index] || "Not Selected " + index }));
  const day0 = selectAltwallGenreBatch(selectedGenres, 0, 24);
  const day1 = selectAltwallGenreBatch(selectedGenres, 1, 24);
  const day2 = selectAltwallGenreBatch(selectedGenres, 2, 24);
  assert.equal(day0.length, 24);
  assert.equal(day1.length, 24);
  assert.equal(day2.length, 24);
  assert.equal(new Set([...day0, ...day1, ...day2].map(item => item.id)).size, 60);
});


test("music catalog analytics reports cumulative artists, genres and latest source health", async () => {
  const snapshot = {
    updatedAt: "2026-12-11T03:00:00.000Z",
    artists: [
      { name: "Test Rostov Band", country: "Россия", city: "Ростов-на-Дону", genres: ["Death Metal"], sources: ["DARKSIDE", "Altwall"] },
      { name: "Test Moscow Band", country: "Россия", city: "Москва", genres: ["Death Metal", "Black Metal"], sources: ["IMUDB"] },
      { name: "Legacy Provenance Band", genres: ["Heavy Metal"], sources: ["TheMetalNet", "MusicBrainz"] }
    ],
    genres: [{ id: "1", name: "Death Metal" }, { id: "2", name: "Black Metal" }],
    diagnostics: {
      attempted: ["Altwall", "DARKSIDE"],
      succeeded: ["Altwall:genres", "Altwall:artists"],
      failed: ["DARKSIDE:AbortError"]
    }
  };
  const db = { prepare() { return { bind() { return this; }, async first() { return { value: JSON.stringify(snapshot) }; } }; } };
  const stats = await getMusicCatalogStats(db);
  assert.ok(stats.artistCount >= 2);
  assert.equal(stats.genreCount, 2);
  assert.ok(stats.rostovArtistCount >= 1);
  assert.equal(stats.sourceHealth.find(item => item.source === "Altwall").refreshed, true);
  assert.equal(stats.sourceHealth.find(item => item.source === "DARKSIDE").refreshed, false);
  assert.equal(stats.sourceCounts.find(item => item.source === "MusicBrainz"), undefined);
});


test("Strah Rostov scene parser imports named bands, local genres and formation years", () => {
  const html = '<a href="/artist/angel-khranitel/">Ангел-Хранитель 2014 · Heavy 94.4</a><a href="/artist/first-martyr/">First Martyr 2004 · Black 88.1</a><a href="/artist/infuzoria-tufelka/">Infuzoria Tufelka 2010 · Death 86.1</a>';
  const bands = parseStrahRostovBands(html);
  assert.equal(bands.length, 3);
  assert.equal(bands[0].name, "Ангел-Хранитель");
  assert.deepEqual(bands[0].genres, ["Heavy Metal"]);
  assert.equal(bands[0].formedYear, 2014);
  assert.equal(bands[1].genres[0], "Black Metal");
  assert.equal(bands[2].genres[0], "Death Metal");
  assert.equal(bands[0].city, "Ростов-на-Дону");
});

test("IMUDB Rostov place parser keeps group profiles and excludes individual musicians", () => {
  const html = '<a href="/artist/abc/motorama"><strong>Motorama</strong><span>Russian band</span></a><a href="/artist/def/kasta">Каста Group · RU · 1999</a><a href="/artist/ghi/solo">Solo Artist Person · RU</a><a href="/artist/jkl/funeral-speech">Funeral Speech Brutal Death Metal</a>';
  const bands = parseImudbRostovBands(html);
  assert.deepEqual(bands.map(item => item.name), ["Motorama", "Каста", "Funeral Speech"]);
  assert.deepEqual(bands[2].genres, ["Brutal Death Metal"]);
  assert.equal(bands[1].formedYear, 1999);
  assert.ok(bands.every(item => item.city === "Ростов-на-Дону" && item.country === "Россия"));
});


test("DARKSIDE alphabet refresh rotates two distinct letters per day and covers the full index", () => {
  const days = Array.from({ length: 13 }, (_, day) => selectDarksideLetterBatch(day, 2));
  assert.ok(days.every(batch => batch.length === 2 && new Set(batch).size === 2));
  assert.equal(new Set(days.flat()).size, 26);
  assert.deepEqual(selectDarksideLetterBatch(0, 2), ["A", "B"]);
});

test("DARKSIDE band parser retains direct profile links and Russian country labels", () => {
  const entries = parseDarksideBandEntries('<tr><td><a href="/band/77/">Abdication</a></td><td>Россия</td></tr>');
  assert.equal(entries[0].url, "https://www.darkside.ru/band/77/");
  assert.equal(entries[0].country, "Россия");
});


test("music catalog snapshot retains new Russian and Rostov groups when the global cap is reached", () => {
  const previous = [
    { name: "Old foreign act", country: "USA", genres: [], sources: ["DARKSIDE"] },
    { name: "Old Russian act", country: "Россия", genres: ["Death Metal"], sources: ["Altwall"] }
  ];
  const current = [
    { name: "New foreign act", country: "USA", genres: ["Black Metal"], sources: ["Altwall"] },
    { name: "New Russian act", country: "Россия", genres: ["Death Metal"], sources: ["Altwall"] },
    { name: "New Rostov act", country: "Россия", city: "Ростов", genres: [], sources: ["Strah"] }
  ];
  const retained = selectMusicCatalogSnapshotArtists([...previous, ...current], current, 3);
  assert.deepEqual(retained.map(item => item.name), [
    "New Rostov act", "New Russian act", "Old Russian act"
  ]);
});

test("catalog network batches cap concurrent source requests", async () => {
  let active = 0;
  let peak = 0;
  const values = Array.from({ length: 11 }, (_, index) => index);
  const mapped = await mapInBatches(values, 3, async value => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(mapped, values.map(value => value * 2));
  assert.equal(peak, 3);
});

test("catalog fetch diagnostics preserve safe error details", () => {
  assert.equal(describeFetchError(new Error("HTTP 403")), "Error:HTTP 403");
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "AbortError";
  assert.equal(describeFetchError(timeout), "AbortError:The operation was aborted due to timeout");
});

test("More Hate roster parser extracts unique group names and links", () => {
  const html = '<a href="bands.php">BANDS</a><a href="bands.php?id=5">L.I.G.O.</a><a href="bands.php?id=216">ABORTED FETUS</a><a href="bands.php?id=217">L.I.G.O.</a>';
  const bands = parseMoreHateBands(html);
  assert.deepEqual(bands.map(item => item.name), ["L.I.G.O.", "ABORTED FETUS"]);
  assert.deepEqual(bands[0].genres, []);
  assert.deepEqual(bands[0].sources, ["More Hate Productions"]);
  assert.deepEqual(bands[0].urls, ["https://www.morehate.com/bands.php?id=5", "https://www.morehate.com/bands.php?id=217"]);
  assert.equal(bands[0].artistType, "group");
});
