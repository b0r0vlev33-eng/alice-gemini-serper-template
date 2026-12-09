import test from "node:test";
import assert from "node:assert/strict";
import { registerTelegramMenu } from "../src/telegram-menu.js";
import { TELEGRAM_BOT_COMMANDS } from "../src/telegram-setup.js";

test("Telegram command menu registers every supported bot command and enables the commands menu button", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body) });
    return Response.json({ ok: true, result: true });
  };

  const result = await registerTelegramMenu("123456:mock_token", fetchMock);
  assert.deepEqual(result, { commandCount: TELEGRAM_BOT_COMMANDS.length, menuButton: "commands" });
  assert.ok(TELEGRAM_BOT_COMMANDS.some(command => command.command === "products"));
  assert.ok(TELEGRAM_BOT_COMMANDS.some(command => command.command === "compare"));
  assert.ok(TELEGRAM_BOT_COMMANDS.some(command => command.command === "coupons"));
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/setMyCommands$/);
  assert.deepEqual(calls[0].payload.commands, TELEGRAM_BOT_COMMANDS);
  assert.match(calls[1].url, /\/setChatMenuButton$/);
  assert.deepEqual(calls[1].payload, { menu_button: { type: "commands" } });
});

test("Telegram menu registration accepts a Bot API URL and rejects malformed tokens", async () => {
  let calls = 0;
  const fetchMock = async () => {
    calls++;
    return Response.json({ ok: true, result: true });
  };
  await registerTelegramMenu("https://api.telegram.org/bot123456:mock_token", fetchMock);
  assert.equal(calls, 2);
  await assert.rejects(() => registerTelegramMenu("not-a-token", fetchMock), /invalid format/);
  assert.equal(calls, 2);
});
