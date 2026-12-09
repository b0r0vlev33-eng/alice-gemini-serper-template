import test from "node:test";
import assert from "node:assert/strict";
import { handleAliceRequest } from "../src/alice-handler.js";

test("Alice webhook exposes a lightweight GET readiness response", async () => {
  const response = await handleAliceRequest(new Request("https://example.com/api", { method: "GET" }), {});
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, "alice-gemini-serper");
});

test("Alice webhook returns a safe fallback when Gemini credentials are not configured", async () => {
  const response = await handleAliceRequest(new Request("https://example.com/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: { command: "Привет" },
      state: { session: { history: [] }, user: {} }
    })
  }), {});
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.response.text, /GEMINI_API_KEY/);
  assert.match(data.response.text, /Cloudflare Worker/);
});
