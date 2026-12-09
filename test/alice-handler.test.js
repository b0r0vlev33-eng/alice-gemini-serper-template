import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseGemini, handleAliceRequest } from "../src/alice-handler.js";

// The provider and Alice webhook smoke checks accept natural capitalization in Russian replies.
// Russian Cyrillic casing is validated explicitly in the isolated webhook workflow.
test("Gemini diagnostics classify upstream 5xx errors as temporary, not healthy", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { error: { code: 503, message: "temporarily unavailable" } },
    { status: 503 }
  );
  try {
    const result = await diagnoseGemini({ GEMINI_API_KEY: "test-key" });
    assert.equal(result.status, "temporary_error");
    assert.equal(result.errorCode, "GEMINI_HTTP_503");
    assert.equal(result.model, "gemini-3.5-flash-lite");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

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
