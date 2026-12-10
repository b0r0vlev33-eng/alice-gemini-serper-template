import test from "node:test";
import assert from "node:assert/strict";
import { handleTelegramSetup, TELEGRAM_BOT_COMMANDS } from "../src/telegram-setup.js";

test("Telegram setup rejects unauthenticated webhook changes", async () => {
  const response = await handleTelegramSetup(new Request("https://example.com/api/telegram-setup", {
    method: "POST"
  }), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "Unauthorized" });
});

test("Telegram setup does not run on GET", async () => {
  const response = await handleTelegramSetup(new Request("https://example.com/api/telegram-setup", {
    method: "GET"
  }), {});
  assert.equal(response.status, 405);
});

test("Telegram setup registers webhook and persistent command menu", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), body: JSON.parse(options.body || "{}") });
    return Response.json({ ok: true, result: true });
  };

  try {
    const response = await handleTelegramSetup(new Request("https://worker.example/api/telegram-setup", {
      method: "POST",
      headers: { authorization: "Bearer setup-secret" }
    }), {
      CRON_SECRET: "setup-secret",
      TELEGRAM_BOT_TOKEN: "test-bot-token"
    });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.webhook, "registered");
    assert.equal(payload.commands, "registered");
    assert.equal(payload.menuButton, "commands");
    assert.equal(calls.length, 3);
    assert.ok(calls[0].url.endsWith("/setWebhook"));
    assert.ok(calls[1].url.endsWith("/setMyCommands"));
    assert.deepEqual(calls[1].body.commands, TELEGRAM_BOT_COMMANDS);
    assert.ok(calls[2].url.endsWith("/setChatMenuButton"));
    assert.deepEqual(calls[2].body, { menu_button: { type: "commands" } });
    assert.ok(TELEGRAM_BOT_COMMANDS.some(item => item.command === "news"));
    assert.ok(TELEGRAM_BOT_COMMANDS.some(item => item.command === "menu"));
    assert.ok(TELEGRAM_BOT_COMMANDS.some(item => item.command === "music"));
    assert.ok(TELEGRAM_BOT_COMMANDS.some(item => item.command === "cinema"));
    assert.ok(TELEGRAM_BOT_COMMANDS.some(item => item.command === "shop"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
