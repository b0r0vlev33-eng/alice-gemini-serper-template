import test from "node:test";
import assert from "node:assert/strict";
import { handleSpotifyLogin, handleSpotifyCallback } from "../src/spotify-oauth.js";

test("Spotify OAuth login remains unavailable until Cloudflare secrets are configured", async () => {
  const response = await handleSpotifyLogin(new Request("https://example.com/api/spotify/login"), {});
  assert.equal(response.status, 503);
});

test("Spotify OAuth callback rejects requests without configured OAuth secrets", async () => {
  const response = await handleSpotifyCallback(new Request("https://example.com/api/spotify/callback?code=x&state=y"), {});
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Ошибка подключения/);
});
