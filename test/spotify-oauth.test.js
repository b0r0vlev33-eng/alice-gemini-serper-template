import test from "node:test";
import assert from "node:assert/strict";
import { handleSpotifyLogin, handleSpotifyCallback } from "../src/spotify-oauth.js";

const env = {
  SPOTIFY_CLIENT_ID: "test-client-id",
  SPOTIFY_CLIENT_SECRET: "test-client-secret",
  SPOTIFY_REDIRECT_URI: "https://worker.example/api/spotify/callback"
};

test("Spotify OAuth login remains unavailable until Cloudflare secrets are configured", async () => {
  const response = await handleSpotifyLogin(new Request("https://example.com/api/spotify/login"), {});
  assert.equal(response.status, 503);
});

test("Spotify OAuth callback rejects requests without configured OAuth secrets", async () => {
  const response = await handleSpotifyCallback(new Request("https://example.com/api/spotify/callback?code=x&state=y"), {});
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Ошибка подключения/);
});

test("Spotify OAuth login creates a signed state cookie and redirects to Spotify", async () => {
  const response = await handleSpotifyLogin(new Request("https://worker.example/api/spotify/login"), env);
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, "https://accounts.spotify.com");
  assert.equal(location.pathname, "/authorize");
  assert.equal(location.searchParams.get("client_id"), env.SPOTIFY_CLIENT_ID);
  assert.equal(location.searchParams.get("redirect_uri"), env.SPOTIFY_REDIRECT_URI);
  assert.ok(location.searchParams.get("state"));
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=600/);
  assert.ok(cookie.includes(encodeURIComponent(location.searchParams.get("state"))));
});

test("Spotify OAuth callback rejects a mismatched state before contacting Spotify", async () => {
  const login = await handleSpotifyLogin(new Request("https://worker.example/api/spotify/login"), env);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("Should not contact Spotify"); };
  try {
    const response = await handleSpotifyCallback(new Request(
      "https://worker.example/api/spotify/callback?code=test-code&state=wrong-state",
      { headers: { cookie } }
    ), env);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /проверка безопасности не прошла/);
    assert.equal(called, false);
    assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Spotify OAuth callback exchanges a valid signed state and clears the cookie", async () => {
  const login = await handleSpotifyLogin(new Request("https://worker.example/api/spotify/login"), env);
  const state = new URL(login.headers.get("location")).searchParams.get("state");
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const originalFetch = globalThis.fetch;
  let exchange;
  globalThis.fetch = async (url, options) => {
    exchange = { url: String(url), options };
    return Response.json({ refresh_token: "test-refresh-token" });
  };
  try {
    const response = await handleSpotifyCallback(new Request(
      "https://worker.example/api/spotify/callback?code=test-code&state=" + encodeURIComponent(state),
      { headers: { cookie } }
    ), env);
    assert.equal(response.status, 200);
    const successPage = await response.text();
    assert.match(successPage, /test-refresh-token/);
    assert.match(successPage, /Cloudflare/);
    assert.match(successPage, /SPOTIFY_REFRESH_TOKEN/);
    assert.doesNotMatch(successPage, /GitHub → Settings/);
    assert.equal(exchange.url, "https://accounts.spotify.com/api/token");
    assert.equal(exchange.options.method, "POST");
    assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
