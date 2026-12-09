import test from "node:test";
import assert from "node:assert/strict";
import { handleDailyMetalTrends } from "../src/daily-metal-trends.js";
import { handleWeeklyMetalDigest } from "../src/weekly-metal-digest.js";

test("daily music radar stays disabled without the cron secret", async () => {
  const response = await handleDailyMetalTrends(new Request("https://example.com/api/daily-metal-trends", {
    method: "POST"
  }), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: "CRON_SECRET is not configured" });
});

test("weekly metal digest stays disabled without the cron secret", async () => {
  const response = await handleWeeklyMetalDigest(new Request("https://example.com/api/weekly-metal-digest", {
    method: "POST"
  }), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: "CRON_SECRET is not configured" });
});
