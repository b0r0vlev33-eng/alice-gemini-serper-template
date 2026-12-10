import test from "node:test";
import assert from "node:assert/strict";
import { inspectKinopoiskPublicProfile, parseKinopoiskProfilePage } from "../src/kinopoisk-profile.js";

test("Kinopoisk profile parser extracts unique film and series IDs from public votes list", () => {
  const html = `<!doctype html><html><head><title>Оценки пользователя</title></head><body>
    <div class="profileFilmsList">
      <a href="/film/12345/"> <span>Семь</span> </a>
      <a href="https://www.kinopoisk.ru/series/67890/">Настоящий детектив</a>
      <a href="/film/12345/">Дубликат</a>
    </div>
  </body></html>`;
  const result = parseKinopoiskProfilePage(html, "6549773", 200);
  assert.equal(result.ok, true);
  assert.equal(result.status, "ok");
  assert.equal(result.itemCount, 2);
  assert.equal(result.hasListContainer, true);
  assert.deepEqual(result.sampleTitles, ["Семь", "Настоящий детектив"]);
});

test("Kinopoisk profile parser distinguishes captcha, login, not-found and empty public pages", () => {
  assert.equal(parseKinopoiskProfilePage("<title>Captcha</title><div>SmartCaptcha</div>", "1", 200).status, "blocked");
  assert.equal(parseKinopoiskProfilePage("<title>Войти в Яндекс</title><a href='https://passport.yandex.ru/'>Войти</a>", "1", 200).status, "login_required");
  assert.equal(parseKinopoiskProfilePage("<title>Not found</title>", "1", 404).status, "not_found");
  assert.equal(parseKinopoiskProfilePage("<title>Профиль</title>", "1", 200).status, "no_public_list");
});

test("Kinopoisk public profile inspector validates user ID and parses fetched public page without persisting it", async () => {
  const requestedUrls = [];
  const result = await inspectKinopoiskPublicProfile("6549773", async (url, options) => {
    requestedUrls.push(String(url));
    assert.equal(options.redirect, "follow");
    assert.match(options.headers["User-Agent"], /Mozilla/);
    if (requestedUrls.length === 1) return new Response("<title>Public profile</title>", { status: 200 });
    return new Response('<title>Оценки</title><div class="profileFilmsList"><a href="/film/12345/">Семь</a></div>', {
      status: 200, headers: { "content-type": "text/html; charset=utf-8" }
    });
  });
  assert.match(requestedUrls[0], /\/user\/6549773\/$/);
  assert.match(requestedUrls[1], /\/user\/6549773\/votes\/list\/ord\/date\/page\/1/);
  assert.equal(result.ok, true);
  assert.equal(result.itemCount, 1);
  assert.equal(result.contentType, "text/html; charset=utf-8");
  const invalid = await inspectKinopoiskPublicProfile("../6549773", async () => {
    throw new Error("Fetch must not run for invalid IDs");
  });
  assert.equal(invalid.status, "invalid_user_id");
});


test("Kinopoisk inspector checks the exact public profile URL before the votes list", async () => {
  const requested = [];
  const result = await inspectKinopoiskPublicProfile("6549773", async url => {
    requested.push(String(url));
    if (requested.length === 1) {
      return new Response("<title>Public profile</title><div>Profile page</div>", { status: 200 });
    }
    return new Response('<title>Votes</title><div class="profileFilmsList"><a href="/film/999/">Example film</a></div>', {
      status: 200, headers: { "content-type": "text/html" }
    });
  });
  assert.match(requested[0], /\/user\/6549773\/$/);
  assert.match(requested[1], /\/user\/6549773\/votes\/list\/ord\/date\/page\/1\/$/);
  assert.equal(result.ok, true);
  assert.equal(result.itemCount, 1);
  assert.equal(result.profilePageStatus, "no_public_list");
  assert.equal(result.votesPageStatus, "ok");
  assert.equal(result.pagesChecked, 2);
});


test("Kinopoisk unofficial API can read user votes without exposing its API key", async () => {
  let requestedUrl = "";
  const result = await inspectKinopoiskPublicProfile("6549773", async (url, options) => {
    requestedUrl = String(url);
    assert.equal(options.headers["X-API-KEY"], "test-secret");
    assert.equal(options.headers.Accept, "application/json");
    return Response.json({
      total: 1450,
      totalPages: 73,
      items: [
        { kinopoiskId: 12345, nameRu: "Семь", nameEn: "Se7en", userRating: 9 },
        { kinopoiskId: 67890, nameRu: "Зодиак", nameEn: "Zodiac", userRating: 8 }
      ]
    });
  }, "test-secret");
  assert.match(requestedUrl, /\/api\/v1\/kp_users\/6549773\/votes\?page=1/);
  assert.equal(result.status, "api_ok");
  assert.equal(result.source, "kinopoisk_unofficial_api");
  assert.equal(result.totalVotes, 1450);
  assert.equal(result.maxImportableVotes, 1450);
  assert.equal(result.itemCount, 2);
  assert.deepEqual(result.sampleTitles, ["Семь", "Зодиак"]);
  assert.deepEqual(result.sampleRatings.map(item => item.userRating), [9, 8]);
  assert.equal(JSON.stringify(result).includes("test-secret"), false);
});

test("Kinopoisk unofficial API quota and token errors fall back to public-page diagnostics", async () => {
  const requested = [];
  const result = await inspectKinopoiskPublicProfile("6549773", async url => {
    requested.push(String(url));
    if (requested.length === 1) return new Response("Unauthorized", { status: 401 });
    return new Response("<title>Login</title><a href='https://passport.yandex.ru/'>Войти</a>", {
      status: 200, headers: { "content-type": "text/html" }
    });
  }, "bad-token");
  assert.equal(result.status, "login_required");
  assert.equal(result.apiStatus, "token_rejected");
  assert.equal(result.apiHttpStatus, 401);
  assert.equal(requested.length, 3);
});
