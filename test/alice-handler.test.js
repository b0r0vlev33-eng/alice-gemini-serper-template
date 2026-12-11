import test from "node:test";
import assert from "node:assert/strict";
import { aliceNewsCategory, cinemaFeedbackIntent, cinemaRecommendationIntent, diagnoseGemini, extractProfileLinkCode, getAliceIdentityId, handleAliceRequest, isMusicControlIntent, isSavedCouponsIntent, isSongOfDayIntent, musicFeedbackIntent, profileIntent } from "../src/alice-handler.js";
import { createProfileLinkCode, getUserProfile } from "../src/user-profile.js";
import { saveCouponMessage } from "../src/marketplace-compare.js";
import { createProfileDb } from "./helpers/profile-db.js";

// The provider and Alice webhook smoke checks accept natural capitalization in Russian replies.
// Russian Cyrillic casing is validated explicitly in the isolated webhook workflow.
test("Alice recognizes personalized music discovery and song-of-day requests", () => {
  for (const phrase of [
    "Посоветуй музыку",
    "Подбери мне музыку",
    "Русская музыка",
    "Зарубежная музыка",
    "Мой музыкальный профиль",
    "Музыка для бега",
    "Посоветуй музыку похожую на Gojira",
    "Жанр progressive metal",
    "Синхронизируй Яндекс Музыку"
  ]) assert.equal(isMusicControlIntent(phrase), true, phrase);
  assert.equal(isMusicControlIntent("Новости Ростова"), false);
  assert.equal(isSongOfDayIntent("Песня дня"), true);
  assert.equal(isSongOfDayIntent("Расскажи про песню дня"), true);
  assert.equal(isMusicControlIntent("Песня дня"), false);
});

test("Alice reads the saved song of the day from shared storage", async () => {
  const db = createProfileDb();
  db.objects.set("music-trends/song-of-day/latest.json", {
    key: "music-trends/song-of-day/latest.json",
    value: JSON.stringify({
      title: "The Heaviest Matter",
      artists: [{ name: "Gojira" }],
      source: "YouTube · official audio",
      recommendationReason: "Подходит к твоему интересу к прогрессивному металлу."
    }),
    content_type: "application/json"
  });
  const response = await handleAliceRequest(new Request("https://worker.example/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: { command: "Расскажи про песню дня" },
      session: { user: { user_id: "alice-song-user" }, application: { application_id: "skill-song" } }
    })
  }), { DB: db });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.response.text, /The Heaviest Matter/);
  assert.match(data.response.text, /Gojira/);
  assert.match(data.response.text, /прогрессивному металлу/);
});

test("Gemini diagnostics classify upstream 5xx errors as temporary, not healthy", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { error: { code: 503, message: "temporarily unavailable" } },
    { status: 503 }
  );
  try {
    const result = await diagnoseGemini({ GEMINI_API_KEY: "test-key" });
    assert.equal(result.status, "temporary_error", JSON.stringify(result));
    assert.equal(result.errorCode, "GEMINI_TEMPORARY_ERROR");
    assert.equal(result.model, "gemini-3.5-flash-lite");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini diagnostics independently verify the fallback model after a primary 5xx", async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels = [];
  globalThis.fetch = async url => {
    requestedModels.push(String(url));
    if (requestedModels.length === 1) {
      return Response.json({ error: { code: 503, message: "temporarily unavailable" } }, { status: 503 });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: "ГОТОВО" }] } }]
    });
  };
  try {
    const result = await diagnoseGemini({
      GEMINI_API_KEY: "test-key",
      GEMINI_MODEL: "gemini-3.5-flash-lite",
      GEMINI_FALLBACK_MODEL: "gemini-3.8-flash"
    });
    assert.equal(result.status, "temporary_error");
    assert.equal(result.fallbackModel, "gemini-3.8-flash");
    assert.equal(result.fallbackStatus, "ok");
    assert.match(requestedModels[0], /gemini-3\.5-flash-lite/);
    assert.match(requestedModels[1], /gemini-3.8-flash/);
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
    assert.match(requestedModels[1], /gemini-3.8-flash/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice reports the primary quota when the Gemini fallback request itself fails", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return Response.json({ error: { code: 429, message: "rate limited" } }, { status: 429 });
    throw new Error("fallback network unavailable");
  };
  try {
    const response = await handleAliceRequest(new Request("https://example.com/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command: "Привет" }, state: { session: { history: [] }, user: {} } })
    }), { GEMINI_API_KEY: "test-key" });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.match(data.response.text, /лимит запросов к Gemini/i);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice retries Gemini with the free fallback model when the primary request times out", async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels = [];
  globalThis.fetch = async url => {
    requestedModels.push(String(url));
    if (requestedModels.length === 1) {
      const error = new Error("primary request timed out");
      error.name = "AbortError";
      throw error;
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: "Ответ от резервной модели после тайм-аута." }] } }]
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
    assert.equal(data.response.text, "Ответ от резервной модели после тайм-аута.");
    assert.equal(requestedModels.length, 2);
    assert.match(requestedModels[1], /gemini-3.8-flash/);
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
    assert.match(requestedModels[1], /gemini-3.8-flash/);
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

test("Alice voice routing distinguishes cinema, news and shopping intents", () => {
  assert.equal(cinemaRecommendationIntent("Посоветуй фильм"), "film");
  assert.equal(cinemaRecommendationIntent("Посоветуй сериал"), "series");
  assert.equal(cinemaRecommendationIntent("Ещё", "series"), "series");
  assert.deepEqual(cinemaFeedbackIntent("Первый уже смотрел"), { index: 0, vote: "watched" });
  assert.deepEqual(cinemaFeedbackIntent("Второй не интересно"), { index: 1, vote: "disliked" });
  assert.deepEqual(musicFeedbackIntent("Первый нравится"), { index: 0, vote: "like" });
  assert.deepEqual(musicFeedbackIntent("Второй не понравился"), { index: 1, vote: "dislike" });
  assert.deepEqual(musicFeedbackIntent("Мне нравится эта песня"), { needsIndex: true, vote: "like" });
  assert.equal(musicFeedbackIntent("Люблю Gojira"), null);
  assert.equal(aliceNewsCategory("Что нового в музыке?"), "music_trends");
  assert.equal(aliceNewsCategory("Новости кино"), "cinema");
  assert.equal(aliceNewsCategory("Новости Ростова"), "rostov");
  assert.equal(isSavedCouponsIntent("Покажи мои промокоды"), true);
});

test("Alice saves spoken music feedback to the linked Telegram profile", async () => {
  const db = createProfileDb();
  const telegramLink = await createProfileLinkCode(db, "telegram", "456");
  const session = {
    user: { user_id: "alice-music-user" },
    application: { application_id: "skill-music" },
    session_id: "temporary-music-session"
  };
  const ask = async (command, userState = {}) => {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command }, session, state: { session: { history: [] }, user: userState } })
    }), { DB: db });
    assert.equal(response.status, 200);
    return response.json();
  };

  const linked = await ask("Привяжи Telegram, код " + telegramLink.code);
  assert.match(linked.response.text, /теперь используют один профиль/);
  const profileId = db.identities.get("telegram:456").profile_id;
  const key = "music-recommendations/chat-" + profileId + ".json";
  db.objects.set(key, {
    key,
    value: JSON.stringify({
      recentTrackIds: ["track-1"],
      recentTrackKeys: [],
      feedback: {},
      trackMeta: {
        "track-1": { name: "The Heaviest Matter", artists: "Gojira", primaryArtist: "Gojira" }
      }
    }),
    content_type: "application/json"
  });

  const feedback = await ask("Первый нравится", {
    last_recommendation_type: "music",
    last_music_recommendations: [{ id: "track-1", title: "The Heaviest Matter", primaryArtist: "Gojira" }]
  });
  assert.match(feedback.response.text, /Учту/);
  const profile = await getUserProfile(db, "telegram", "456");
  assert.ok(profile.preferences.some(item =>
    item.category === "music" && item.sentiment === "like" && item.text === "Исполнитель: Gojira"
  ));
  assert.ok(db.events.some(event => event.platform === "alice" && event.event_type === "music_feedback"));
});

test("Alice shares cinema recommendations and watched feedback with the linked Telegram profile", async () => {
  const db = createProfileDb();
  const telegramLink = await createProfileLinkCode(db, "telegram", "456");
  const session = {
    user: { user_id: "alice-cinema-user" },
    application: { application_id: "skill-cinema" },
    session_id: "temporary-cinema-session"
  };
  const ask = async (command, userState = {}) => {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command }, session, state: { session: { history: [] }, user: userState } })
    }), { DB: db });
    assert.equal(response.status, 200);
    return response.json();
  };

  const linked = await ask("Привяжи Telegram, код " + telegramLink.code);
  assert.match(linked.response.text, /теперь используют один профиль/);
  const first = await ask("Посоветуй фильм");
  assert.match(first.response.text, /Подобрала фильмы/);
  const previous = first.user_state_update.last_cinema_recommendations;
  assert.ok(previous.length > 0);
  const watched = await ask("Первый уже смотрел", first.user_state_update);
  assert.match(watched.response.text, /Отметил просмотренным/);
  const next = await ask("Ещё фильмы", first.user_state_update);
  assert.ok(!next.response.text.includes(previous[0].title));
});

test("Alice routes Ozon search and marketplace comparison through free-search and direct-link fallbacks", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline test search"); };
  const db = createProfileDb();
  const session = { user: { user_id: "alice-shop-user" }, application: { application_id: "skill-shop" } };
  const ask = async command => {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command }, session })
    }), { DB: db });
    assert.equal(response.status, 200);
    return (await response.json()).response.text;
  };
  try {
    const ozon = await ask("Найди на Ozon робот-пылесос");
    assert.match(ozon, /Открыть Ozon/);
    assert.match(ozon, /Telegram/);
    const compare = await ask("Сравни цены на Sony WH-1000XM5");
    assert.match(compare, /SERPER_API_KEY/);
    assert.match(compare, /Яндекс Маркет/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice can read personal coupons saved in the linked Telegram account", async () => {
  const db = createProfileDb();
  const telegramLink = await createProfileLinkCode(db, "telegram", "456");
  const session = { user: { user_id: "alice-coupon-user" }, application: { application_id: "skill-coupon" } };
  await saveCouponMessage(db, "456", "Промокод Ozon: SAVE10. Скидка на товары до 31.12.2026.");
  const linked = await handleAliceRequest(new Request("https://worker.example/api", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ request: { command: "Привяжи Telegram, код " + telegramLink.code }, session })
  }), { DB: db });
  assert.match((await linked.json()).response.text, /теперь используют один профиль/);
  const response = await handleAliceRequest(new Request("https://worker.example/api", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ request: { command: "Покажи мои промокоды" }, session })
  }), { DB: db });
  const data = await response.json();
  assert.match(data.response.text, /SAVE10/);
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


test("Alice asks for a track number when spoken music feedback is ambiguous", async () => {
  const db = createProfileDb();
  const telegramLink = await createProfileLinkCode(db, "telegram", "457");
  const session = {
    user: { user_id: "alice-music-ambiguous" },
    application: { application_id: "skill-music" }
  };
  const ask = async (command, userState = {}) => {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: { command }, session, state: { session: { history: [] }, user: userState } })
    }), { DB: db });
    assert.equal(response.status, 200);
    return response.json();
  };
  await ask("Привяжи Telegram, код " + telegramLink.code);
  const profileId = db.identities.get("telegram:457").profile_id;
  const key = "music-recommendations/chat-" + profileId + ".json";
  db.objects.set(key, {
    key,
    value: JSON.stringify({
      recentTrackIds: ["track-1", "track-2"],
      recentTrackKeys: [],
      feedback: {},
      trackMeta: {
        "track-1": { name: "Track One", artists: "Gojira", primaryArtist: "Gojira" },
        "track-2": { name: "Track Two", artists: "Meshuggah", primaryArtist: "Meshuggah" }
      }
    }),
    content_type: "application/json"
  });
  const state = {
    last_recommendation_type: "music",
    last_music_recommendations: [
      { id: "track-1", title: "Track One", primaryArtist: "Gojira" },
      { id: "track-2", title: "Track Two", primaryArtist: "Meshuggah" }
    ]
  };
  const ambiguous = await ask("Мне нравится эта песня", state);
  assert.match(ambiguous.response.text, /Уточни номер трека/);
  assert.equal(db.events.filter(event => event.event_type === "music_feedback").length, 0);
  const explicit = await ask("Второй нравится", state);
  assert.match(explicit.response.text, /Учту/);
  assert.ok(db.events.some(event => event.platform === "alice" && event.event_type === "music_feedback"));
});

test("Alice does not claim voice music ratings are shared before Telegram linking", async () => {
  const db = createProfileDb();
  const session = {
    user: { user_id: "alice-music-unlinked" },
    application: { application_id: "skill-music" }
  };
  const response = await handleAliceRequest(new Request("https://worker.example/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: { command: "Первый нравится" },
      session,
      state: { session: { history: [] }, user: {
        last_recommendation_type: "music",
        last_music_recommendations: [{ id: "track-1", title: "Track One", primaryArtist: "Gojira" }]
      } }
    })
  }), { DB: db });
  const data = await response.json();
  assert.match(data.response.text, /сначала свяжи навык с Telegram/);
  assert.equal(db.events.filter(event => event.event_type === "music_feedback").length, 0);
});

test("Alice music voice route gives a safe provider-status answer without station playback", async () => {
  const db = createProfileDb();
  const session = {
    user: { user_id: "alice-music-offline" },
    application: { application_id: "skill-music" }
  };
  const response = await handleAliceRequest(new Request("https://worker.example/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ request: { command: "Посоветуй музыку" }, session })
  }), { DB: db });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.match(data.response.text, /Spotify сейчас недоступен|Spotify сейчас не подключён|история Spotify и Яндекс Музыки сейчас недоступна/i);
  assert.match(data.response.text, /Deezer|резервный каталог/i);
  assert.equal(data.response.end_session, false);
});


test("Alice Rostov news waits long enough for RSS feeds that respond after 1.4 seconds", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    await new Promise(resolve => setTimeout(resolve, 1650));
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>В семье Жанны Фриске новое горе</title><link>https://news.example/friske</link><description>Певица родилась в Ростове, но материал посвящён семье.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
      <item><title>Ученые нашли второй желудок для десерта</title><link>https://news.example/dessert</link><description>Исследование о пищевых привычках.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
      <item><title>Дончанин напал на медиков скорой</title><link>https://news.example/rostov-ambulance</link><description>В Ростове-на-Дону мужчина напал на сотрудников скорой помощи.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
    </channel></rss>`;
    return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
  };
  try {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        request: { command: "Новости Ростова" },
        session: { user: { user_id: "alice-rostov-rss-user" }, application: { application_id: "skill-news" } }
      })
    }), {});
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.match(data.response.text, /Новости Ростова и области/);
    assert.match(data.response.text, /Дончанин напал на медиков скорой/);
    assert.doesNotMatch(data.response.text, /Жанны Фриске|второй желудок|не удалось найти свежие публикации/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alice serves the cached current-day news snapshot for Rostov voice requests", async () => {
  const db = createProfileDb();
  const date = new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow", day: "numeric", month: "long", year: "numeric"
  }).format(new Date());
  db.objects.set("news/today-snapshot.json", {
    key: "news/today-snapshot.json",
    value: JSON.stringify({
      date,
      items: [{
        title: "В Ростове открыли новый городской парк",
        snippet: "Городская новость с подтверждённой локальной привязкой.",
        source: "161.ру",
        link: "https://news.example/rostov-park",
        newsGroup: "Ростов и Ростовская область"
      }, {
        title: "В России изменили правила выплат",
        snippet: "Федеральная новость.",
        source: "РИА Новости",
        link: "https://news.example/russia",
        newsGroup: "Россия"
      }]
    }),
    content_type: "application/json"
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("RSS should not be fetched when today's cache exists"); };
  try {
    const response = await handleAliceRequest(new Request("https://worker.example/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        request: { command: "Новости Ростова" },
        session: { user: { user_id: "alice-news-cache-user" }, application: { application_id: "skill-news" } }
      })
    }), { DB: db });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.match(data.response.text, /Новости Ростова и области/);
    assert.match(data.response.text, /В Ростове открыли новый городской парк/);
    assert.doesNotMatch(data.response.text, /В России изменили правила выплат/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
