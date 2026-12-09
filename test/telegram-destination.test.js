import test from "node:test";
import assert from "node:assert/strict";
import { resolveTelegramChatId } from "../src/telegram-destination.js";

function fakeDb(value) {
  return {
    prepare(sql) {
      let key = "";
      return {
        bind(input) { key = input; return this; },
        async first() {
          if (!sql.includes("FROM blob_objects")) throw new Error("Unexpected query");
          return key === "ozon:telegram-chat-id" && value !== undefined
            ? { key, value: JSON.stringify(value), content_type: "application/json" }
            : null;
        }
      };
    }
  };
}

test("scheduled Telegram destination prefers an explicitly configured chat ID", async () => {
  assert.equal(await resolveTelegramChatId({
    TELEGRAM_CHAT_ID: "123456",
    DB: fakeDb("999999")
  }), "123456");
});

test("scheduled Telegram destination falls back to the last private chat saved by the bot", async () => {
  assert.equal(await resolveTelegramChatId({ DB: fakeDb("987654321") }), "987654321");
});

test("scheduled Telegram destination rejects malformed IDs and missing storage", async () => {
  assert.equal(await resolveTelegramChatId({ TELEGRAM_CHAT_ID: "not-a-chat", DB: fakeDb("bad") }), "");
  assert.equal(await resolveTelegramChatId({}), "");
});
