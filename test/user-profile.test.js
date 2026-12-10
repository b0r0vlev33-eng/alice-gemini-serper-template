import test from "node:test";
import assert from "node:assert/strict";
import {
  addUserPreference,
  consumeProfileLinkCode,
  createProfileLinkCode,
  ensureUserProfile,
  findLinkedPlatformUserId,
  getUserProfile,
  getUserProfileContext,
  listUserProfileEvents,
  recordProfileEvent,
  parsePreferenceUtterance,
  removeUserPreferences,
  summarizeUserProfile,
  syncMusicLibraryPreferences
} from "../src/user-profile.js";

function fakeD1() {
  const profiles = new Map();
  const identities = new Map();
  const codes = new Map();
  const events = [];
  const identityKey = (platform, id) => platform + ":" + id;
  return {
    profiles, identities, codes, events,
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (sql.includes("FROM user_identity_links") && sql.includes("WHERE profile_id")) {
            const match = [...identities.entries()].find(([key, row]) => row.profile_id === args[0] && key.startsWith(args[1] + ":"));
            return match ? { platform_user_id: match[0].slice(args[1].length + 1) } : null;
          }
          if (sql.includes("FROM user_identity_links")) {
            return identities.get(identityKey(args[0], args[1])) || null;
          }
          if (sql.includes("FROM user_profiles") && sql.includes("WHERE platform")) {
            const row = [...profiles.values()].find(item => item.platform === args[0] && item.platform_user_id === args[1]);
            return row ? { id: row.id } : null;
          }
          if (sql.includes("FROM user_profiles") && sql.includes("WHERE id")) {
            const row = profiles.get(args[0]);
            return row ? { id: row.id, profile_json: row.profile_json, updated_at: row.updated_at } : null;
          }
          if (sql.includes("FROM profile_link_codes")) {
            return codes.get(args[0]) || null;
          }
          throw new Error("Unexpected first() SQL: " + sql);
        },
        async all() {
          if (sql.includes("FROM interaction_events")) {
            const profileId = args[0];
            const category = sql.includes("$.category") ? args[1] : "";
            const limit = Number(args[category ? 2 : 1]) || 200;
            const results = events.filter(event => {
              if (event.profile_id !== profileId) return false;
              const payload = JSON.parse(event.payload_json || "{}");
              return !category || payload.category === category;
            }).slice().reverse().slice(0, limit).map(event => ({
              event_type: event.event_type, payload_json: event.payload_json, created_at: event.created_at || ""
            }));
            return { results };
          }
          throw new Error("Unexpected all() SQL: " + sql);
        },
        async run() {
          if (sql.includes("INSERT INTO user_profiles")) {
            const exists = [...profiles.values()].some(item => item.platform === args[1] && item.platform_user_id === args[2]);
            if (!exists) profiles.set(args[0], {
              id: args[0], platform: args[1], platform_user_id: args[2],
              profile_json: args[3], created_at: args[4], updated_at: args[4]
            });
            return { meta: { changes: exists ? 0 : 1 } };
          }
          if (sql.includes("INSERT OR IGNORE INTO user_identity_links")) {
            const key = identityKey(args[0], args[1]);
            if (!identities.has(key)) identities.set(key, { profile_id: args[2] });
            return { meta: { changes: identities.get(key).profile_id === args[2] ? 1 : 0 } };
          }
          if (sql.includes("UPDATE user_profiles")) {
            const row = profiles.get(args[2]);
            if (!row) return { meta: { changes: 0 } };
            row.profile_json = args[0];
            row.updated_at = args[1];
            return { meta: { changes: 1 } };
          }
          if (sql.includes("INSERT INTO interaction_events")) {
            events.push({ id: args[0], profile_id: args[1], platform: args[2], event_type: args[3], payload_json: args[4] });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM interaction_events")) {
            const profileId = args[0];
            const category = args[1] || "";
            let changes = 0;
            for (let i = events.length - 1; i >= 0; i--) {
              const payload = JSON.parse(events[i].payload_json || "{}");
              if (events[i].profile_id === profileId && payload.category && (!category || payload.category === category)) {
                events.splice(i, 1); changes++;
              }
            }
            return { meta: { changes } };
          }
          if (sql.includes("DELETE FROM profile_link_codes")) {
            let changes = 0;
            for (const [key, row] of codes) {
              if (row.created_by_platform === args[0] && row.created_by_user_id === args[1] && !row.used_at) {
                codes.delete(key); changes++;
              }
            }
            return { meta: { changes } };
          }
          if (sql.includes("INSERT INTO profile_link_codes")) {
            codes.set(args[0], {
              code_hash: args[0], profile_id: args[1], created_by_platform: args[2],
              created_by_user_id: args[3], expires_at: args[4], used_at: null
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE profile_link_codes")) {
            const row = codes.get(args[1]);
            if (!row || row.used_at || row.expires_at <= args[0]) return { meta: { changes: 0 } };
            row.used_at = args[0];
            return { meta: { changes: 1 } };
          }
          throw new Error("Unexpected run() SQL: " + sql);
        }
      };
    }
  };
}

test("shared profiles resolve to one canonical profile per platform identity", async () => {
  const db = fakeD1();
  const first = await ensureUserProfile(db, "telegram", "user-42");
  const second = await ensureUserProfile(db, "telegram", "user-42");
  assert.equal(first.id, second.id);
  assert.deepEqual(first.profile.preferences, []);
});

test("explicit preferences are stored, deduplicated and removable by category", async () => {
  const db = fakeD1();
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "like", text: "Progressive metal", source: "explicit"
  });
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "like", text: "progressive metal", source: "explicit"
  });
  await addUserPreference(db, "telegram", "user-42", {
    category: "cinema", sentiment: "avoid", text: "supernatural horror"
  });
  const profile = await getUserProfile(db, "telegram", "user-42");
  assert.equal(profile.preferences.length, 2);
  assert.match(summarizeUserProfile(profile), /Progressive metal/i);
  const result = await removeUserPreferences(db, "telegram", "user-42", "cinema");
  assert.equal(result.removed, 1);
  assert.equal((await getUserProfile(db, "telegram", "user-42")).preferences.length, 1);
  assert.equal(db.events.some(event => event.event_type === "preference_updated" && JSON.parse(event.payload_json).category === "cinema"), false);
});

test("latest preference sentiment replaces older signals without overriding explicit instructions", async () => {
  const db = fakeD1();
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "like", text: "Gojira", source: "explicit"
  });
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "avoid", text: "Gojira", source: "telegram_feedback"
  });
  let profile = await getUserProfile(db, "telegram", "user-42");
  assert.equal(profile.preferences.length, 1);
  assert.equal(profile.preferences[0].sentiment, "like");
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "avoid", text: "Gojira", source: "explicit"
  });
  profile = await getUserProfile(db, "telegram", "user-42");
  assert.equal(profile.preferences.length, 1);
  assert.equal(profile.preferences[0].sentiment, "avoid");
  await addUserPreference(db, "telegram", "user-42", {
    category: "music", sentiment: "like", text: "Gojira", source: "telegram_feedback"
  });
  profile = await getUserProfile(db, "telegram", "user-42");
  assert.equal(profile.preferences.length, 1);
  assert.equal(profile.preferences[0].sentiment, "avoid");
});

test("interaction events are appended to the shared profile", async () => {
  const db = fakeD1();
  const result = await recordProfileEvent(db, "telegram", "user-42", "music_feedback", {
    vote: "like", track: "Example track", artist: "Example artist"
  });
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0].profile_id, result.profileId);
  assert.equal(db.events[0].event_type, "music_feedback");
  assert.deepEqual(JSON.parse(db.events[0].payload_json), {
    vote: "like", track: "Example track", artist: "Example artist"
  });
});

test("Telegram link code connects Alice identity to the same shared profile once", async () => {
  const db = fakeD1();
  const telegram = await ensureUserProfile(db, "telegram", "user-42");
  const { code, expiresInSeconds } = await createProfileLinkCode(db, "telegram", "user-42");
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(expiresInSeconds, 600);
  const linked = await consumeProfileLinkCode(db, "alice", "app-1:user-99", code);
  assert.equal(linked.ok, true);
  assert.equal(linked.profileId, telegram.id);
  const alice = await ensureUserProfile(db, "alice", "app-1:user-99");
  assert.equal(alice.id, telegram.id);
  const replay = await consumeProfileLinkCode(db, "alice", "app-1:user-99", code);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, "already_used");
});

test("invalid link codes are rejected without creating an Alice identity", async () => {
  const db = fakeD1();
  const result = await consumeProfileLinkCode(db, "alice", "app-1:user-99", "NOPE");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_code");
  assert.equal(db.identities.size, 0);
});

test("saved music libraries learn repeated favorite artists without overriding explicit avoids", async () => {
  const db = fakeD1();
  const profile = await ensureUserProfile(db, "telegram", "user-library");
  await addUserPreference(db, "telegram", "user-library", {
    category: "music", sentiment: "avoid", text: "Исполнитель: Architects", source: "explicit"
  });
  const result = await syncMusicLibraryPreferences(db, profile.id, {
    spotify: [
      { name: "One", artists: [{ name: "Gojira" }, { name: "Architects" }] },
      { name: "Two", artists: [{ name: "Gojira" }] }
    ],
    yandex: [
      { name: "Three", artists: [{ name: "Gojira" }] },
      { name: "Four", artists: [{ name: "Architects" }] },
      { name: "Five", artists: [{ name: "One-off artist" }] }
    ]
  });
  const learned = result.preferences.filter(item => item.source === "music_library");
  assert.equal(learned.length, 1);
  assert.equal(learned[0].text, "Исполнитель: Gojira");
  assert.equal(learned[0].evidenceCount, 3);
  assert.equal(result.preferences.find(item => item.text === "Исполнитель: Architects").sentiment, "avoid");
  assert.equal(result.preferences.some(item => item.text.includes("One-off artist")), false);
});

test("profile context is concise and empty profiles do not invent preferences", async () => {
  const db = fakeD1();
  const empty = await getUserProfileContext(db, "alice", "app-1:user-99");
  assert.match(empty, /Пока нет сохранённых предпочтений/);
  await addUserPreference(db, "alice", "app-1:user-99", {
    category: "cinema", sentiment: "like", text: "Мрачные детективы без мистики"
  });
  const summary = await getUserProfileContext(db, "alice", "app-1:user-99");
  assert.match(summary, /Мрачные детективы без мистики/);
});

test("shared profile events can be read by category for cross-channel feedback", async () => {
  const db = fakeD1();
  await recordProfileEvent(db, "telegram", "user-42", "cinema_feedback", {
    category: "cinema", vote: "watched", title: "Calibre", year: 2018
  });
  await recordProfileEvent(db, "telegram", "user-42", "music_feedback", {
    category: "music", vote: "like", track: "Example", primaryArtist: "Gojira"
  });
  const profile = await getUserProfile(db, "telegram", "user-42");
  const cinema = await listUserProfileEvents(db, profile.id, "cinema", 20);
  assert.equal(cinema.length, 1);
  assert.equal(cinema[0].eventType, "cinema_feedback");
  assert.equal(cinema[0].payload.title, "Calibre");
  assert.equal((await listUserProfileEvents(db, profile.id, "music", 20)).length, 1);
});

test("preference parser classifies explicit likes and avoids without inferring from arbitrary chat", () => {
  assert.deepEqual(parsePreferenceUtterance("Запомни, что я люблю мрачные детективы без мистики"), {
    category: "cinema", sentiment: "like", text: "мрачные детективы без мистики", source: "explicit"
  });
  assert.equal(parsePreferenceUtterance("Не предлагай мне фильмы с мистикой").sentiment, "avoid");
  assert.deepEqual(parsePreferenceUtterance("Люблю Gojira"), {
    category: "music", sentiment: "like", text: "Gojira", source: "explicit"
  });
  assert.deepEqual(parsePreferenceUtterance("Не люблю фильмы с мистикой"), {
    category: "cinema", sentiment: "avoid", text: "фильмы с мистикой", source: "explicit"
  });
  assert.equal(parsePreferenceUtterance("Расскажи о Meshuggah"), null);
  assert.deepEqual(parsePreferenceUtterance("Я люблю Asking Alexandria"), {
    category: "music", sentiment: "like", text: "Asking Alexandria", source: "explicit"
  });
});

test("forgetting a category also clears feedback events even without a saved preference", async () => {
  const db = fakeD1();
  await recordProfileEvent(db, "telegram", "user-42", "music_feedback", {
    category: "music", vote: "like", track: "Example track"
  });
  const result = await removeUserPreferences(db, "telegram", "user-42", "music");
  assert.equal(result.removed, 0);
  assert.equal(db.events.some(event => event.event_type === "music_feedback"), false);
  assert.ok(db.events.some(event => event.event_type === "preferences_removed"));
});

test("shared profile can resolve its linked Telegram identity", async () => {
  const db = fakeD1();
  const telegram = await ensureUserProfile(db, "telegram", "user-42");
  await db.prepare("INSERT OR IGNORE INTO user_identity_links (platform, platform_user_id, profile_id) VALUES (?1, ?2, ?3)")
    .bind("alice", "skill:user-99", telegram.id).run();
  assert.equal(await findLinkedPlatformUserId(db, telegram.id, "telegram"), "user-42");
  assert.equal(await findLinkedPlatformUserId(db, telegram.id, "alice"), "skill:user-99");
});


test("music library refresh removes stale inferred artists but preserves explicit preferences", async () => {
  const db = fakeD1();
  const profile = await ensureUserProfile(db, "telegram", "user-library-refresh");
  await addUserPreference(db, "telegram", "user-library-refresh", {
    category: "music", sentiment: "avoid", text: "Исполнитель: Architects", source: "explicit"
  });

  const initial = await syncMusicLibraryPreferences(db, profile.id, {
    spotify: [
      { name: "One", artists: [{ name: "Gojira" }] },
      { name: "Two", artists: [{ name: "Gojira" }] }
    ],
    yandex: [{ name: "Three", artists: [{ name: "Gojira" }] }]
  });
  assert.equal(initial.preferences.some(item => item.source === "music_library" && item.text === "Исполнитель: Gojira"), true);

  const refreshed = await syncMusicLibraryPreferences(db, profile.id, {
    spotify: [{ name: "New single", artists: [{ name: "One-off artist" }] }],
    yandex: []
  });
  assert.equal(refreshed.preferences.some(item => item.source === "music_library"), false);
  assert.equal(refreshed.preferences.some(item => item.text === "Исполнитель: Architects" && item.sentiment === "avoid"), true);
});


test("music library refresh treats an empty provider library as a valid snapshot", async () => {
  const db = fakeD1();
  const profile = await ensureUserProfile(db, "telegram", "user-library-empty-provider");
  await syncMusicLibraryPreferences(db, profile.id, {
    spotify: [
      { name: "One", artists: [{ name: "Gojira" }] },
      { name: "Two", artists: [{ name: "Gojira" }] }
    ],
    yandex: []
  });
  const refreshed = await syncMusicLibraryPreferences(db, profile.id, {
    spotify: [],
    yandex: [
      { name: "Three", artists: [{ name: "Architects" }] },
      { name: "Four", artists: [{ name: "Architects" }] }
    ]
  });
  assert.equal(refreshed.preferences.some(item => item.source === "music_library" && item.text === "Исполнитель: Gojira"), false);
  assert.equal(refreshed.preferences.some(item => item.source === "music_library" && item.text === "Исполнитель: Architects"), true);
});
