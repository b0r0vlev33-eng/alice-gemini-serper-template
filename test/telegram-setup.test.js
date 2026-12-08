import test from "node:test";
import assert from "node:assert/strict";
import { handleTelegramSetup } from "../src/telegram-setup.js";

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
