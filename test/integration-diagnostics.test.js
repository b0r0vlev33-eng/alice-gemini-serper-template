import test from "node:test";
import assert from "node:assert/strict";
import { runIntegrationSmokeTest } from "../src/integration-diagnostics.js";

test("provider smoke test checks Telegram, Ozon/Serper, TMDB and Spotify without exposing credentials", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push(target);
    if (target.includes("api.telegram.org")) return Response.json({ ok: true, result: { username: "test_bot" } });
    if (target.includes("google.serper.dev")) {
      const query = JSON.parse(options.body).q;
      return Response.json({ organic: [query.includes("отзывы")
        ? { title: "Отзывы робот-пылесос test item", snippet: "Достоинства: хорошо убирает.", link: "https://www.ozon.ru/product/test-item-123/" }
        : { title: "Робот-пылесос test item", snippet: "Робот-пылесос для дома.", link: "https://www.ozon.ru/product/test-item-123/" }
      ] });
    }
    if (target.includes("api.themoviedb.org")) return Response.json({ images: {} });
    if (target.includes("accounts.spotify.com")) return Response.json({ access_token: "temporary-access" });
    if (target.includes("api.spotify.com/v1/me")) return Response.json({ id: "spotify-user" });
    throw new Error("Unexpected provider URL");
  };
  try {
    const result = await runIntegrationSmokeTest({
      TELEGRAM_BOT_TOKEN: "telegram-secret",
      SERPER_API_KEY: "serper-secret",
      TMDB_API_KEY: "tmdb-secret",
      SPOTIFY_CLIENT_ID: "spotify-id",
      SPOTIFY_CLIENT_SECRET: "spotify-secret",
      SPOTIFY_REFRESH_TOKEN: "refresh-secret"
    });
    assert.deepEqual(result, {
      ok: true,
      readOnly: true,
      checks: {
        telegram: { status: "ok" },
        ozon: { status: "ok", ozonProductResults: 1, reviewEvidenceMatches: 1 },
        cinema: { status: "ok" },
        spotify: { status: "configured_not_verified", oauthReady: false }
      }
    });
    assert.equal(JSON.stringify(result).includes("secret"), false);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider smoke test reports missing integrations without attempting network calls", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network must not be called"); };
  try {
    const result = await runIntegrationSmokeTest({});
    assert.deepEqual(result.checks, {
      telegram: { status: "not_configured" },
      ozon: { status: "not_configured" },
      cinema: { status: "not_configured" },
      spotify: { status: "not_configured", oauthReady: false }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
