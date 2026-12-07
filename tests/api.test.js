import test from "node:test";
import assert from "node:assert/strict";
import { aliceResponse, filterDigestItems, fitAliceText, isDigestIntent, isMusicControlIntent, isNewsIntent, isSearchIntent, safeHistory, updateDigestSeen } from "../api/index.js";

test("Alice response uses required response envelope", () => {
  const result = aliceResponse("Привет", false, [{ role: "user", text: "тест" }]);
  assert.equal(result.version, "1.0");
  assert.equal(result.response.text, "Привет");
  assert.equal(result.response.end_session, false);
  assert.deepEqual(result.session_state.history, [{ role: "user", text: "тест" }]);
  const withUserState = aliceResponse("Дайджест", false, [], { digest_seen: ["новость"] });
  assert.deepEqual(withUserState.user_state_update, { digest_seen: ["новость"] });
});

test("search intent detects Russian and English freshness requests", () => {
  assert.equal(isSearchIntent("Какая погода сегодня?"), true);
  assert.equal(isSearchIntent("What is the latest news?"), true);
  assert.equal(isSearchIntent("Расскажи сказку"), false);
  assert.equal(isSearchIntent("Подбери мрачный детективный фильм с высоким рейтингом"), true);
  assert.equal(isSearchIntent("Посоветуй похожие на Gojira группы"), true);
  assert.equal(isSearchIntent("Дай рецепт пасты карбонара"), true);
});

test("music control intent detects transport and playback commands", () => {
  assert.equal(isMusicControlIntent("Включи Meshuggah"), true);
  assert.equal(isMusicControlIntent("Пауза"), true);
  assert.equal(isMusicControlIntent("Следующий трек"), true);
  assert.equal(isMusicControlIntent("Что играет сейчас?"), true);
  assert.equal(isMusicControlIntent("Сделай потише"), true);
  assert.equal(isMusicControlIntent("Включи мой плейлист"), true);
  assert.equal(isMusicControlIntent("Включи что-нибудь похожее на Meshuggah"), true);
  assert.equal(isMusicControlIntent("Поставь громкость на 40 процентов"), true);
  assert.equal(isMusicControlIntent("Расскажи про Meshuggah"), false);
  assert.equal(isMusicControlIntent("Посоветуй похожие на Gojira группы"), false);
  assert.equal(isMusicControlIntent("Включи свет"), false);
  assert.equal(isMusicControlIntent("Включи новости"), false);
  assert.equal(isMusicControlIntent("Включи радио"), false);
  assert.equal(isMusicControlIntent("Найди плейлист Gojira"), true);
  assert.equal(isMusicControlIntent("Включи песню Stranded"), true);
});

test("news intent explicitly detects Russian news requests", () => {
  assert.equal(isNewsIntent("Расскажи последние новости"), true);
  assert.equal(isNewsIntent("Какие главные события дня?"), true);
  assert.equal(isNewsIntent("Что нового в мире?"), true);
  assert.equal(isNewsIntent("Объясни, что такое квантовый компьютер"), false);
});

test("search intent detects common real-world lookup requests", () => {
  assert.equal(isSearchIntent("Сколько стоит iPhone сейчас?"), true);
  assert.equal(isSearchIntent("Кто выиграл вчерашний матч?"), true);
  assert.equal(isSearchIntent("Найди расписание поездов"), true);
  assert.equal(isSearchIntent("Работает ли музей сейчас?"), true);
});


test("digest intent detects the spoken digest command", () => {
  assert.equal(isDigestIntent("Расскажи дайджест"), true);
  assert.equal(isDigestIntent("Коротко о главном"), true);
  assert.equal(isDigestIntent("Расскажи про Meshuggah"), false);
  assert.equal(isSearchIntent("Расскажи дайджест"), true);
  assert.equal(isNewsIntent("Расскажи дайджест"), true);
});

test("digest filters previously delivered and duplicate stories", () => {
  const music = { title: "Новый альбом русской группы", link: "https://example.test/a" };
  const film = { title: "Новый трейлер фильма", link: "https://example.test/b" };
  const categories = {
    "Музыка": [music, { title: "Новый альбом русской группы", link: "https://mirror.test/a" }],
    "Кино": [film]
  };
  const fresh = filterDigestItems(categories, ["новый альбом русской группы"]);
  assert.deepEqual(fresh["Музыка"], []);
  assert.deepEqual(fresh["Кино"], [film]);
  assert.deepEqual(updateDigestSeen(fresh, ["old story"]), ["новый трейлер фильма", "old story"]);
});

test("long responses are cut at a natural boundary and stay within Alice limit", () => {
  const value = fitAliceText(("Это короткое предложение. ").repeat(100));
  assert.ok(value.length <= 1024);
  assert.ok(value.endsWith("."));
});

test("history filters malformed messages and keeps last 8", () => {
  const input = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "model" : "user", text: String(i) }));
  input.push({ role: "hacker", text: "ignore" }, { role: "user", text: 17 });
  const result = safeHistory(input);
  assert.equal(result.length, 8);
  assert.equal(result[0].text, "4");
  assert.equal(result[7].text, "11");
});

test("GET health check returns an ok response", async () => {
  const handler = (await import("../api/index.js")).default;
  let statusCode = 200;
  let payload;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { payload = value; return value; },
    setHeader() {}
  };
  await handler({ method: "GET" }, res);
  assert.equal(statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.service, "alice-gemini-serper");
});

test("launch request returns a valid Alice greeting without external API keys", async () => {
  const handler = (await import("../api/index.js")).default;
  let statusCode = 200;
  let payload;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { payload = value; return value; },
    setHeader() {}
  };
  await handler({ method: "POST", body: { request: { command: "" }, state: { session: { history: [] } } } }, res);
  assert.equal(statusCode, 200);
  assert.equal(payload.version, "1.0");
  assert.match(payload.response.text, /Привет/);
  assert.equal(payload.response.end_session, false);
});
