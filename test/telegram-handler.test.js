import test from "node:test";
import assert from "node:assert/strict";
import { handleTelegramWebhook } from "../src/telegram-handler.js";
import { handleSpotifyCommand } from "../src/spotify-handler.js";

test("Telegram webhook rejects non-POST requests", async () => {
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "GET"
  }), {});
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { ok: false });
});

test("Telegram webhook rejects requests without a configured secret", async () => {
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { text: "/start" } })
  }), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false });
});

test("Telegram webhook requires the bot token after validating the secret", async () => {
  const secret = "test-only-secret";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const response = await handleTelegramWebhook(new Request("https://example.com/api/telegram-webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": signature
    },
    body: JSON.stringify({ message: { text: "/start" } })
  }), { CRON_SECRET: secret });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
});


test("Spotify command reports missing Cloudflare credentials without crashing", async () => {
  const result = await handleSpotifyCommand("мой музыкальный профиль", "123", {});
  assert.match(result, /SPOTIFY_CLIENT_ID/);
  assert.match(result, /Cloudflare Worker/);
});
