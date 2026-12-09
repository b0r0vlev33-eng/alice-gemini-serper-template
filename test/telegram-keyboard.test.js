import test from "node:test";
import assert from "node:assert/strict";
import { TELEGRAM_REPLY_KEYBOARD } from "../src/telegram-keyboard.js";

test("Telegram removes the bulky persistent reply keyboard", () => {
  assert.deepEqual(TELEGRAM_REPLY_KEYBOARD, { remove_keyboard: true });
});

test("commands stay available through Telegram's native commands menu", () => {
  assert.equal(TELEGRAM_REPLY_KEYBOARD.keyboard, undefined);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.input_field_placeholder, undefined);
});
