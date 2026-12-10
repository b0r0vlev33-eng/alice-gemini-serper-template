import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseGemini, extractProfileLinkCode, getAliceIdentityId, handleAliceRequest, profileIntent } from "../src/alice-handler.js";
import { createProfileLinkCode } from "../src/user-profile.js";
import { createProfileDb } from "./helpers/profile-db.js";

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
    assert.equal(result.status, "temporary_error", JSON.stringify(result));
    assert.equal(result.errorCode, "GEMINI_HTTP_503");
    assert.equal(result.model, "gemini-3.5-flash-lite");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice retries Gemini with the free fallback model when the primary model is rate-limited", async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels = [];
  globalThis.fetch = async url => {
    requestedModels.push(String(url));
    if (requestedModels.length === 1) {
      return Response.json({ error: { code: 429, message: "rate limited" } }, { status: 429 });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: "Ответ от резервной модели." }] } }]
    });
  };
  try {
    const response = await handleAliceRequest(new Request("https://example.com/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command: "Привет" }, state: { session: { history: [] }, user: {} } })
    }), { GEMINI_API_KEY: "test-key" });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.response.text, "Ответ от резервной модели.");
    assert.equal(requestedModels.length, 2);
    assert.match(requestedModels[0], /gemini-3\.5-flash-lite/);
    assert.match(requestedModels[1], /gemini-3.1-flash-lite/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice retries Gemini with the free fallback model when the primary model rejects the request", async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels = [];
  globalThis.fetch = async url => {
    requestedModels.push(String(url));
    if (requestedModels.length === 1) {
      return Response.json({ error: { code: 400, message: "unsupported primary request" } }, { status: 400 });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: "Ответ от резервной модели." }] } }]
    });
  };
  try {
    const response = await handleAliceRequest(new Request("https://example.com/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command: "Привет" }, state: { session: { history: [] }, user: {} } })
    }), { GEMINI_API_KEY: "test-key" });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.response.text, "Ответ от резервной модели.");
    assert.equal(requestedModels.length, 2);
    assert.match(requestedModels[1], /gemini-3\.1-flash-lite/);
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

test("Alice identity uses the stable Yandex user ID scoped to the skill application", () => {
  assert.equal(getAliceIdentityId({ session: { user: { user_id: "user-1" }, application: { application_id: "skill-2" } } }), "skill-2:user-1");
  assert.equal(getAliceIdentityId({ session: { session_id: "temporary-session" } }), "");
});

test("Alice profile intents detect explicit memory, profile lookup and forgetting", () => {
  assert.equal(profileIntent("Запомни, что мне нравятся мрачные детективы без мистики"), "remember");
  assert.equal(profileIntent("Что ты обо мне знаешь?"), "show");
  assert.equal(profileIntent("Удали мои предпочтения по музыке"), "forget");
  assert.equal(profileIntent("Расскажи о Gojira"), "");
  assert.equal(profileIntent("Люблю Gojira"), "remember");
  assert.equal(profileIntent("Не люблю фильмы с мистикой"), "remember");
});

test("Alice recognizes spoken Telegram linking codes with punctuation", () => {
  assert.equal(extractProfileLinkCode("Алиса, привяжи мой Telegram, код ABCD-EFGH"), "ABCD-EFGH");
  assert.equal(extractProfileLinkCode("Привяжи Telegram. Код ABCD-EFGH"), "ABCD-EFGH");
  assert.equal(extractProfileLinkCode("Привяжи Telegram"), "");
});

test("Alice links to Telegram's shared profile and remembers voice preferences", async () => {
  const db = createProfileDb();
  const telegramProfile = await createProfileLinkCode(db, "telegram", "456");
  const session = {
    user: { user_id: "alice-user-99" },
    application: { application_id: "skill-123" },
    session_id: "temporary-session"
  };
  const ask = async command => {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command }, session })
    }), { DB: db });
    assert.equal(response.status, 200);
    return (await response.json()).response.text;
  };

  const linked = await ask("Алиса, привяжи мой Telegram, код " + telegramProfile.code);
  assert.match(linked, /теперь используют один профиль/);
  const remembered = await ask("Запомни, что я люблю мрачные детективы без мистики");
  assert.match(remembered, /Запомнила/);
  const summary = await ask("Что ты обо мне знаешь?");
  assert.match(summary, /мрачные детективы без мистики/);
  const aliceIdentity = db.identities.get("alice:skill-123:alice-user-99");
  assert.equal(aliceIdentity.profile_id, db.identities.get("telegram:456").profile_id);
});
