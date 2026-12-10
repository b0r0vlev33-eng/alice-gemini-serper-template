import test from "node:test";
import assert from "node:assert/strict";
import {
  handleYandexConnect,
  handleYandexPoll,
  getYandexAccessToken,
  normalizeYandexMusicData,
  normalizeYandexSearchResults,
  syncYandexMusicProfile
} from "../src/yandex-music.js";

class MemoryD1 {
  constructor() { this.rows = new Map(); this.reads = 0; }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        db.reads++;
        if (sql.includes("SELECT key, value")) {
          const row = db.rows.get(String(values[0]));
          return row ? { key: values[0], value: row, content_type: "application/json", updated_at: null } : null;
        }
        return null;
      },
      async run() {
        if (sql.includes("INSERT INTO blob_objects")) db.rows.set(String(values[0]), String(values[1]));
        if (sql.includes("DELETE FROM blob_objects")) db.rows.delete(String(values[0]));
        return { meta: { changes: 1 } };
      }
    };
  }
}
const env = () => ({ DB: new MemoryD1(), CRON_SECRET: "test-cron-secret-with-sufficient-entropy" });

test("Yandex Music normalizer extracts listening history, liked tracks and artists", () => {
  const profile = normalizeYandexMusicData({
    historyTabs: [{ items: [{ tracks: [
      { data: { fullModel: { id: 11, title: "History Song", artists: [{ id: 1, name: "History Band" }] } } }
    ] }] }]
  }, {
    library: { tracks: [
      { id: 22, title: "Liked Song", artists: [{ id: 2, name: "Liked Band" }] }
    ] }
  });
  assert.equal(profile.recent.length, 1);
  assert.equal(profile.recent[0].name, "History Song");
  assert.equal(profile.saved.length, 1);
  assert.equal(profile.saved[0].name, "Liked Song");
  assert.deepEqual(profile.artists.map(x => x.name).sort(), ["History Band", "Liked Band"]);
});

test("Yandex Music Device Flow waits for approval, encrypts token and imports profile", async () => {
  const state = env();
  const originalFetch = globalThis.fetch;
  let tokenPolls = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/device/code")) {
      return Response.json({ device_code: "opaque-device-code", user_code: "ABCD-EFGH", verification_url: "https://passport.yandex.ru/device", expires_in: 300, interval: 2 });
    }
    if (target.endsWith("/token")) {
      tokenPolls++;
      if (tokenPolls === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
      return Response.json({ access_token: "test-access-token", refresh_token: "test-refresh-token", expires_in: 3600 });
    }
    if (target.endsWith("/account/status")) return Response.json({ result: { account: { uid: 777 } } });
    if (target.endsWith("/music-history?fullModelsCount=100")) return Response.json({
      result: { historyTabs: [{ items: [{ tracks: [
        { data: { fullModel: { id: 11, title: "History Song", artists: [{ id: 1, name: "History Band" }] } } }
      ] }] }] }
    });
    if (target.endsWith("/users/777/likes/tracks")) return Response.json({
      result: { library: { tracks: [
        { id: 22, albumId: 222, timestamp: "2026-12-09T10:00:00Z" }
      ] } }
    });
    if (target.endsWith("/tracks")) {
      assert.equal(options.method, "POST");
      const form = new URLSearchParams(options.body);
      assert.equal(form.get("track-ids"), "22:222");
      return Response.json({ result: [
        { id: 22, title: "Liked Song", artists: [{ id: 2, name: "Liked Band" }] }
      ] });
    }
    throw new Error("Unexpected URL " + target);
  };
  try {
    const connect = await handleYandexConnect(new Request("https://worker.example/api/yandex/connect"), state);
    assert.equal(connect.status, 200);
    assert.match(await connect.text(), /ABCD-EFGH/);
    const cookie = connect.headers.get("set-cookie").split(";")[0];
    const pending = await handleYandexPoll(new Request("https://worker.example/api/yandex/poll", { method: "POST", headers: { cookie } }), state);
    assert.equal((await pending.json()).pending, true);
    const complete = await handleYandexPoll(new Request("https://worker.example/api/yandex/poll", { method: "POST", headers: { cookie } }), state);
    const result = await complete.json();
    assert.equal(result.connected, true);
    assert.equal(result.historyCount, 1);
    assert.equal(result.likedCount, 1);
    assert.equal(await getYandexAccessToken(state), "test-access-token");
    const readsBeforeCachedCalls = state.DB.reads;
    const concurrentTokens = await Promise.all(Array.from({ length: 6 }, () => getYandexAccessToken(state)));
    assert.deepEqual(concurrentTokens, Array(6).fill("test-access-token"));
    assert.equal(state.DB.reads, readsBeforeCachedCalls, "cached Yandex token should avoid repeated D1 reads/decryption");
    const saved = [...state.DB.rows.entries()].find(([key]) => key === "yandex-music/profile.json");
    assert.ok(saved);
    assert.match(saved[1], /History Song/);
    assert.doesNotMatch([...state.DB.rows.values()].join(" "), /test-access-token|test-refresh-token/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Yandex Music connection refuses to start without encrypted token storage secret", async () => {
  const response = await handleYandexConnect(new Request("https://worker.example/api/yandex/connect"), { DB: new MemoryD1() });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /не настроено защищённое хранилище/i);
});

test("Yandex Music catalog results normalize tracks and provide Yandex links", () => {
  const tracks = normalizeYandexSearchResults({
    tracks: { results: [
      { id: 501, title: "Catalog Song", artists: [{ id: 7, name: "Catalog Band" }], albums: [{ id: 77, title: "Catalog Album" }] },
      { id: 502, title: "Missing Artist", artists: [], albums: [{ id: 78, title: "Other Album" }] }
    ] }
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].id, "yandex-501");
  assert.equal(tracks[0].name, "Catalog Song");
  assert.equal(tracks[0].external_urls.yandex, "https://music.yandex.ru/album/77/track/501");
  assert.equal(tracks[0]._catalogSource, "yandex");
});


test("Yandex liked-library sync replaces removed favorites and clears an emptied library", async () => {
  const state = env();
  const originalFetch = globalThis.fetch;
  let likedReferences = [
    { id: 22, albumId: 222 },
    { id: 23, albumId: 223 }
  ];
  let simulatePartialResolution = false;
  const tracks = new Map([
    ["22", { id: 22, title: "Old Gojira One", artists: [{ id: 1, name: "Gojira" }] }],
    ["23", { id: 23, title: "Old Gojira Two", artists: [{ id: 1, name: "Gojira" }] }],
    ["33", { id: 33, title: "New Architects Track", artists: [{ id: 2, name: "Architects" }] }]
  ]);
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/device/code")) return Response.json({
      device_code: "opaque-device-code", user_code: "ABCD-EFGH",
      verification_url: "https://passport.yandex.ru/device", expires_in: 300, interval: 2
    });
    if (target.endsWith("/token")) return Response.json({
      access_token: "test-access-token", refresh_token: "test-refresh-token", expires_in: 3600
    });
    if (target.endsWith("/account/status")) return Response.json({ result: { account: { uid: 777 } } });
    if (target.endsWith("/music-history?fullModelsCount=100")) return Response.json({ result: { historyTabs: [] } });
    if (target.endsWith("/users/777/likes/tracks")) return Response.json({ result: { library: { tracks: likedReferences } } });
    if (target.endsWith("/tracks")) {
      const ids = new URLSearchParams(options.body).getAll("track-ids");
      return Response.json({
        result: ids
          .filter(id => !(simulatePartialResolution && id.startsWith("33:")))
          .map(id => tracks.get(id.split(":")[0]))
          .filter(Boolean)
      });
    }
    throw new Error("Unexpected URL " + target);
  };
  try {
    const connect = await handleYandexConnect(new Request("https://worker.example/api/yandex/connect"), state);
    const cookie = connect.headers.get("set-cookie").split(";")[0];
    const complete = await handleYandexPoll(new Request("https://worker.example/api/yandex/poll", {
      method: "POST", headers: { cookie }
    }), state);
    assert.equal((await complete.json()).likedCount, 2);

    likedReferences = [
      { id: 22, albumId: 222 },
      { id: 23, albumId: 223 },
      { id: 33, albumId: 333 }
    ];
    simulatePartialResolution = true;
    const partial = await syncYandexMusicProfile(state);
    assert.equal(partial.likesStale, true);
    assert.equal(partial.likedCount, 2);
    let stored = JSON.parse(state.DB.rows.get("yandex-music/profile.json"));
    assert.deepEqual(stored.saved.map(track => track.name), ["Old Gojira One", "Old Gojira Two"]);

    simulatePartialResolution = false;
    likedReferences = [{ id: 33, albumId: 333 }];
    const refreshed = await syncYandexMusicProfile(state);
    assert.equal(refreshed.likedCount, 1);
    stored = JSON.parse(state.DB.rows.get("yandex-music/profile.json"));
    assert.deepEqual(stored.saved.map(track => track.name), ["New Architects Track"]);
    assert.deepEqual(stored.artists.map(artist => artist.name), ["Architects"]);

    likedReferences = [];
    const emptied = await syncYandexMusicProfile(state);
    assert.equal(emptied.likedCount, 0);
    stored = JSON.parse(state.DB.rows.get("yandex-music/profile.json"));
    assert.equal(stored.saved.length, 0);
    assert.equal(stored.artists.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
