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
  let requestedUrl = "";
  const result = await inspectKinopoiskPublicProfile("6549773", async (url, options) => {
    requestedUrl = String(url);
    assert.equal(options.redirect, "follow");
    assert.match(options.headers["User-Agent"], /Mozilla/);
    return new Response('<title>Оценки</title><div class="profileFilmsList"><a href="/film/12345/">Семь</a></div>', {
      status: 200, headers: { "content-type": "text/html; charset=utf-8" }
    });
  });
  assert.match(requestedUrl, /\/user\/6549773\/votes\/list\/ord\/date\/page\/1/);
  assert.equal(result.ok, true);
  assert.equal(result.itemCount, 1);
  assert.equal(result.contentType, "text/html; charset=utf-8");
  const invalid = await inspectKinopoiskPublicProfile("../6549773", async () => {
    throw new Error("Fetch must not run for invalid IDs");
  });
  assert.equal(invalid.status, "invalid_user_id");
});
