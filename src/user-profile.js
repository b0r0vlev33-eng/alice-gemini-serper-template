const ALLOWED_PLATFORMS = new Set(["telegram", "alice"]);
const ALLOWED_CATEGORIES = new Set(["music", "cinema", "news", "shopping", "general"]);
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_PREFERENCES = 80;
const MAX_EVENTS_PER_PROFILE_CONTEXT = 40;

function assertDb(db) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("A Cloudflare D1 database binding is required");
}

function identity(platform, platformUserId) {
  const p = String(platform || "").trim().toLowerCase();
  const id = String(platformUserId || "").trim();
  if (!ALLOWED_PLATFORMS.has(p)) throw new TypeError("Unsupported profile platform");
  if (!id || id.length > 200) throw new TypeError("A valid platform user ID is required");
  return { platform: p, platformUserId: id };
}

function emptyProfile() {
  return { version: 1, preferences: [], updatedAt: new Date().toISOString() };
}

function parseProfile(value) {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return {
      version: 1,
      preferences: Array.isArray(parsed.preferences) ? parsed.preferences.slice(-MAX_PREFERENCES) : [],
      updatedAt: parsed.updatedAt || null
    };
  } catch {
    return emptyProfile();
  }
}

async function loadProfileRow(db, profileId) {
  return db.prepare("SELECT id, profile_json, updated_at FROM user_profiles WHERE id = ?1")
    .bind(profileId).first();
}

export async function ensureUserProfile(db, platform, platformUserId) {
  assertDb(db);
  const who = identity(platform, platformUserId);
  let link = await db.prepare(
    "SELECT profile_id FROM user_identity_links WHERE platform = ?1 AND platform_user_id = ?2"
  ).bind(who.platform, who.platformUserId).first();

  if (!link) {
    await db.prepare(`
      INSERT INTO user_profiles (id, platform, platform_user_id, profile_json, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?5)
      ON CONFLICT(platform, platform_user_id) DO NOTHING
    `).bind(crypto.randomUUID(), who.platform, who.platformUserId, JSON.stringify(emptyProfile()), new Date().toISOString()).run();

    const base = await db.prepare(
      "SELECT id FROM user_profiles WHERE platform = ?1 AND platform_user_id = ?2"
    ).bind(who.platform, who.platformUserId).first();
    if (!base?.id) throw new Error("Could not create the user profile");

    await db.prepare(
      "INSERT OR IGNORE INTO user_identity_links (platform, platform_user_id, profile_id) VALUES (?1, ?2, ?3)"
    ).bind(who.platform, who.platformUserId, base.id).run();

    link = await db.prepare(
      "SELECT profile_id FROM user_identity_links WHERE platform = ?1 AND platform_user_id = ?2"
    ).bind(who.platform, who.platformUserId).first();
  }

  if (!link?.profile_id) throw new Error("Could not resolve the shared user profile");
  const row = await loadProfileRow(db, link.profile_id);
  if (!row) throw new Error("The shared user profile does not exist");
  return { id: row.id, profile: parseProfile(row.profile_json), updatedAt: row.updated_at || null };
}

export async function saveUserProfile(db, profileId, profile) {
  assertDb(db);
  const id = String(profileId || "").trim();
  if (!id) throw new TypeError("A profile ID is required");
  const normalized = {
    version: 1,
    preferences: Array.isArray(profile?.preferences) ? profile.preferences.slice(-MAX_PREFERENCES) : [],
    updatedAt: new Date().toISOString()
  };
  await db.prepare(
    "UPDATE user_profiles SET profile_json = ?1, updated_at = ?2 WHERE id = ?3"
  ).bind(JSON.stringify(normalized), normalized.updatedAt, id).run();
  return normalized;
}

function normalizePreferenceText(value) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 300);
}

function preferenceKey(item) {
  return [item.category, normalizePreferenceText(item.text).toLocaleLowerCase("ru")].join("|");
}

export async function addUserPreference(db, platform, platformUserId, input = {}) {
  const current = await ensureUserProfile(db, platform, platformUserId);
  const category = String(input.category || "general").toLowerCase();
  const sentiment = String(input.sentiment || "like").toLowerCase();
  const text = normalizePreferenceText(input.text);
  if (!ALLOWED_CATEGORIES.has(category)) throw new TypeError("Unsupported preference category");
  if (!["like", "dislike", "avoid", "note"].includes(sentiment)) throw new TypeError("Unsupported preference sentiment");
  if (text.length < 2) throw new TypeError("Preference text is too short");

  const now = new Date().toISOString();
  const next = {
    id: crypto.randomUUID(),
    category,
    sentiment,
    text,
    source: String(input.source || "explicit").slice(0, 40),
    updatedAt: now
  };
  const key = preferenceKey(next);
  const existing = current.profile.preferences.find(item => preferenceKey(item) === key);
  // Explicit user instructions outrank inferred feedback. Within the same
  // source class, the latest signal replaces the previous sentiment.
  const keepExplicit = existing?.source === "explicit" && next.source !== "explicit";
  const chosen = keepExplicit ? existing : next;
  const preferences = existing
    ? current.profile.preferences.map(item => preferenceKey(item) === key
      ? { ...item, sentiment: chosen.sentiment, text: chosen.text, source: chosen.source, updatedAt: now }
      : item)
    : [...current.profile.preferences, next].slice(-MAX_PREFERENCES);
  const saved = await saveUserProfile(db, current.id, { preferences });
  await recordProfileEvent(db, platform, platformUserId, "preference_updated", {
    category, sentiment, text, source: next.source
  }).catch(error => console.warn("Preference event could not be recorded:", error?.name || "Error"));
  return { profileId: current.id, preference: chosen, profile: saved };
}

export async function removeUserPreferences(db, platform, platformUserId, category = "") {
  const current = await ensureUserProfile(db, platform, platformUserId);
  const target = String(category || "").toLowerCase();
  if (target && !ALLOWED_CATEGORIES.has(target)) throw new TypeError("Unsupported preference category");
  const preferences = target
    ? current.profile.preferences.filter(item => item.category !== target)
    : [];
  const removed = current.profile.preferences.length - preferences.length;
  const profile = await saveUserProfile(db, current.id, { preferences });
  const deletion = target
    ? await db.prepare("DELETE FROM interaction_events WHERE profile_id = ?1 AND json_extract(payload_json, '$.category') = ?2")
        .bind(current.id, target).run()
    : await db.prepare("DELETE FROM interaction_events WHERE profile_id = ?1 AND json_extract(payload_json, '$.category') IS NOT NULL")
        .bind(current.id).run();
  const deletedEvents = Number(deletion?.meta?.changes || 0);
  if (removed || deletedEvents) {
    await recordProfileEvent(db, platform, platformUserId, "preferences_removed", {
      category: target || "all", removed, deletedEvents
    }).catch(error => console.warn("Preference removal event could not be recorded:", error?.name || "Error"));
  }
  return { profileId: current.id, removed, profile };
}

export async function recordProfileEvent(db, platform, platformUserId, eventType, payload = {}) {
  assertDb(db);
  const who = identity(platform, platformUserId);
  const current = await ensureUserProfile(db, who.platform, who.platformUserId);
  const type = String(eventType || "").trim().slice(0, 80);
  if (!type) throw new TypeError("An event type is required");
  const safePayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const encoded = JSON.stringify(safePayload);
  if (encoded.length > 4000) throw new TypeError("Interaction payload is too large");
  await db.prepare(
    "INSERT INTO interaction_events (id, profile_id, platform, event_type, payload_json) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(crypto.randomUUID(), current.id, who.platform, type, encoded).run();
  return { profileId: current.id };
}


function normalizedMusicArtistPreference(value) {
  return normalizePreferenceText(value)
    .replace(/^(?:исполнитель|artist):\s*/iu, "")
    .toLocaleLowerCase("ru");
}

export async function syncMusicLibraryPreferences(db, profileId, libraries = {}) {
  assertDb(db);
  const id = String(profileId || "").trim();
  if (!id) return { updated: 0, preferences: null };
  const snapshots = [
    libraries.spotify,
    libraries.yandex
  ].filter(items => Array.isArray(items) && items.length > 0);
  if (!snapshots.length) return { updated: 0, preferences: null };

  const row = await loadProfileRow(db, id);
  if (!row) return { updated: 0, preferences: null };
  const current = parseProfile(row.profile_json);
  const counts = new Map();

  for (const tracks of snapshots) {
    for (const entry of tracks.slice(0, 2000)) {
      const track = entry?.track && typeof entry.track === "object" ? entry.track : entry;
      const artists = Array.isArray(track?.artists) ? track.artists : [];
      const names = new Set(artists.map(artist =>
        typeof artist === "string" ? artist : artist?.name
      ).map(name => normalizePreferenceText(name)).filter(Boolean));
      for (const name of names) {
        const key = name.toLocaleLowerCase("ru");
        const item = counts.get(key) || { name, count: 0 };
        item.count++;
        counts.set(key, item);
      }
    }
  }

  const protectedPreferences = current.preferences.filter(item => item?.source !== "music_library");
  const protectedArtists = new Set(protectedPreferences
    .filter(item => item?.category === "music")
    .map(item => normalizedMusicArtistPreference(item.text))
    .filter(Boolean));
  const previousLibrary = new Map(current.preferences
    .filter(item => item?.source === "music_library")
    .map(item => [normalizedMusicArtistPreference(item.text), item]));
  const inferred = [...counts.entries()]
    .filter(([key, item]) => item.count >= 2 && !protectedArtists.has(key))
    .sort((a, b) => b[1].count - a[1].count || a[1].name.localeCompare(b[1].name, "ru"))
    .slice(0, Math.min(12, Math.max(0, MAX_PREFERENCES - protectedPreferences.length)))
    .map(([key, item]) => {
      const previous = previousLibrary.get(key);
      if (previous && Number(previous.evidenceCount) === item.count) return previous;
      return {
        id: "library-" + key,
        category: "music",
        sentiment: "like",
        text: "Исполнитель: " + item.name,
        source: "music_library",
        evidenceCount: item.count,
        updatedAt: new Date().toISOString()
      };
    });

  // Replace library-derived signals as a snapshot. If an artist is no longer
  // supported by the current Spotify + Yandex libraries, remove that inferred
  // signal instead of keeping stale preferences forever.
  const preferences = [...protectedPreferences, ...inferred];
  const unchanged = JSON.stringify(preferences) === JSON.stringify(current.preferences);
  if (!unchanged) await saveUserProfile(db, id, { preferences });
  return { updated: inferred.length, preferences: unchanged ? current.preferences : preferences };
}

export async function findUserProfile(db, platform, platformUserId) {
  assertDb(db);
  const who = identity(platform, platformUserId);
  const link = await db.prepare(
    "SELECT profile_id FROM user_identity_links WHERE platform = ?1 AND platform_user_id = ?2"
  ).bind(who.platform, who.platformUserId).first();
  if (!link?.profile_id) return null;
  const row = await loadProfileRow(db, link.profile_id);
  if (!row) return null;
  return { id: row.id, ...parseProfile(row.profile_json), updatedAt: row.updated_at || null };
}

export async function findLinkedPlatformUserId(db, profileId, platform) {
  assertDb(db);
  const targetPlatform = String(platform || "").trim().toLowerCase();
  if (!ALLOWED_PLATFORMS.has(targetPlatform)) throw new TypeError("Unsupported profile platform");
  const row = await db.prepare(
    "SELECT platform_user_id FROM user_identity_links WHERE profile_id = ?1 AND platform = ?2 ORDER BY created_at ASC LIMIT 1"
  ).bind(String(profileId || "").trim(), targetPlatform).first();
  return row?.platform_user_id ? String(row.platform_user_id) : "";
}

export async function listUserProfileEvents(db, profileId, category = "", limit = 200) {
  assertDb(db);
  const target = String(category || "").trim().toLowerCase();
  if (target && !ALLOWED_CATEGORIES.has(target)) throw new TypeError("Unsupported event category");
  const count = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 200)));
  const statement = target
    ? "SELECT event_type, payload_json, created_at FROM interaction_events WHERE profile_id = ?1 AND json_extract(payload_json, '$.category') = ?2 ORDER BY created_at DESC LIMIT ?3"
    : "SELECT event_type, payload_json, created_at FROM interaction_events WHERE profile_id = ?1 ORDER BY created_at DESC LIMIT ?2";
  const values = target ? [String(profileId || "").trim(), target, count] : [String(profileId || "").trim(), count];
  const result = await db.prepare(statement).bind(...values).all();
  return (Array.isArray(result?.results) ? result.results : []).map(row => {
    let payload = {};
    try {
      const parsed = JSON.parse(row.payload_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
    } catch {}
    return {
      eventType: String(row.event_type || ""),
      payload,
      createdAt: row.created_at || null
    };
  });
}

export async function getUserProfile(db, platform, platformUserId) {
  const current = await ensureUserProfile(db, platform, platformUserId);
  return { id: current.id, ...current.profile };
}

export function summarizeUserProfile(profile) {
  const preferences = Array.isArray(profile?.preferences) ? profile.preferences : [];
  if (!preferences.length) return "Пока нет сохранённых предпочтений. Их можно добавить словами «Запомни, что мне нравится…» или кнопками обратной связи.";
  const labels = { music: "Музыка", cinema: "Кино", news: "Новости", shopping: "Покупки", general: "Общее" };
  const grouped = new Map();
  for (const item of preferences.slice(-MAX_PREFERENCES)) {
    const list = grouped.get(item.category) || [];
    const prefix = item.source === "music_library"
      ? "по избранному: "
      : item.sentiment === "avoid" || item.sentiment === "dislike" ? "не нравится: "
        : item.sentiment === "note" ? "" : "нравится: ";
    list.push(prefix + item.text);
    grouped.set(item.category, list);
  }
  return [...grouped.entries()].map(([category, items]) =>
    (labels[category] || "Другое") + ": " + items.slice(-8).join("; ")
  ).join("\n").slice(0, 1800);
}

export async function getUserProfileContext(db, platform, platformUserId) {
  const profile = await getUserProfile(db, platform, platformUserId);
  return summarizeUserProfile(profile);
}

export async function getUserProfileContextIfExists(db, platform, platformUserId) {
  const profile = await findUserProfile(db, platform, platformUserId);
  return profile ? summarizeUserProfile(profile) : "";
}

export function parsePreferenceUtterance(value) {
  let text = String(value || "").trim();
  if (!text) return null;
  text = text.replace(/^\/remember\s*/i, "запомни ");
  const prefix = text.match(/^(?:запомни(?:,?\s+что)?|учти(?:,?\s+что)?|мне нрав(?:ится|ятся)|я люблю|люблю|мне не нрав(?:ится|ятся)|я не люблю|не люблю|не предлагай(?: мне)?)\s+(.+)$/iu);
  if (!prefix) return null;
  let preferenceRaw = String(prefix[1] || "").trim();
  const negativePrefix = /^(?:мне не нрав(?:ится|ятся)|я не люблю|не люблю|не предлагай(?: мне)?)\s+/iu;
  const positivePrefix = /^(?:мне нрав(?:ится|ятся)|я люблю|люблю)\s+/iu;
  const negativeLead = /^(?:мне не нрав(?:ится|ятся)|я не люблю|не люблю|не предлагай(?: мне)?)\s+/iu.test(text);
  const sentiment = negativePrefix.test(preferenceRaw) || negativeLead ? "avoid" : "like";
  preferenceRaw = preferenceRaw.replace(negativePrefix, "").replace(positivePrefix, "");
  let preference = normalizePreferenceText(preferenceRaw).replace(/[.!?]+$/, "").trim();
  if (preference.length < 2) return null;
  const source = "explicit";
  const category = /музык|метал|metal|групп|исполнител|альбом|трек|песн|вокал|гитар|прогрессив|дэткор|блэк|трэш|хардкор|Gojira|Meshuggah|Lamb of God|Jinjer|Amatory|Architects|Trivium|Carnifex|Bring Me The Horizon|The Plot In You|Black Veil Brides|Asking Alexandria|Gradience|Spiritbox|Currents|Polaris|ERRA|Invent Animate|Dayseeker|Sleep Token|Orbit Culture|Mastodon|Rivers of Nihil|Decapitated|Car Bomb|Vildhjarta|Tesseract/iu.test(preference) ? "music" :
    /кино|фильм|сериал|детектив|триллер|ужас|хоррор|режисс[её]р/iu.test(preference) ? "cinema" :
    /новост|политик|наук|технолог|экономик|спорт/iu.test(preference) ? "news" :
    /товар|покуп|бренд|магазин|цен|бюджет|техник/iu.test(preference) ? "shopping" : "general";
  return { category, sentiment, text: preference, source };
}

async function hashLinkCode(code) {
  const bytes = new TextEncoder().encode(String(code || "").replace(/[^A-Z0-9]/gi, "").toUpperCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createProfileLinkCode(db, platform, platformUserId) {
  assertDb(db);
  const who = identity(platform, platformUserId);
  if (who.platform !== "telegram") throw new TypeError("Link codes must be created from Telegram");
  const current = await ensureUserProfile(db, who.platform, who.platformUserId);
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const code = Array.from(bytes, byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
  const codeHash = await hashLinkCode(code);
  const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS).toISOString();
  await db.prepare(
    "DELETE FROM profile_link_codes WHERE created_by_platform = ?1 AND created_by_user_id = ?2 AND used_at IS NULL"
  ).bind(who.platform, who.platformUserId).run();
  await db.prepare(
    "INSERT INTO profile_link_codes (code_hash, profile_id, created_by_platform, created_by_user_id, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(codeHash, current.id, who.platform, who.platformUserId, expiresAt).run();
  return { code: code.slice(0, 4) + "-" + code.slice(4), expiresAt, expiresInSeconds: Math.floor(LINK_CODE_TTL_MS / 1000) };
}

export async function consumeProfileLinkCode(db, platform, platformUserId, suppliedCode) {
  assertDb(db);
  const who = identity(platform, platformUserId);
  if (who.platform !== "alice") return { ok: false, reason: "unsupported_platform" };
  const normalized = String(suppliedCode || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(normalized)) return { ok: false, reason: "invalid_code" };
  const codeHash = await hashLinkCode(normalized);
  const code = await db.prepare(
    "SELECT code_hash, profile_id, expires_at, used_at FROM profile_link_codes WHERE code_hash = ?1"
  ).bind(codeHash).first();
  if (!code) return { ok: false, reason: "invalid_code" };
  const now = new Date().toISOString();
  if (code.used_at) return { ok: false, reason: "already_used" };
  if (String(code.expires_at) <= now) return { ok: false, reason: "expired" };

  const existing = await db.prepare(
    "SELECT profile_id FROM user_identity_links WHERE platform = ?1 AND platform_user_id = ?2"
  ).bind(who.platform, who.platformUserId).first();
  if (existing && existing.profile_id !== code.profile_id) return { ok: false, reason: "already_linked" };

  const consumed = await db.prepare(
    "UPDATE profile_link_codes SET used_at = ?1 WHERE code_hash = ?2 AND used_at IS NULL AND expires_at > ?1"
  ).bind(now, codeHash).run();
  if (Number(consumed?.meta?.changes || 0) !== 1) return { ok: false, reason: "expired_or_used" };

  await db.prepare(
    "INSERT OR IGNORE INTO user_identity_links (platform, platform_user_id, profile_id) VALUES (?1, ?2, ?3)"
  ).bind(who.platform, who.platformUserId, code.profile_id).run();
  const linked = await db.prepare(
    "SELECT profile_id FROM user_identity_links WHERE platform = ?1 AND platform_user_id = ?2"
  ).bind(who.platform, who.platformUserId).first();
  if (linked?.profile_id !== code.profile_id) return { ok: false, reason: "already_linked" };
  await recordProfileEvent(db, who.platform, who.platformUserId, "identity_linked", { linkedPlatform: "telegram" }).catch(error => console.warn("Profile link event could not be recorded:", error?.name || "Error"));
  return { ok: true, profileId: code.profile_id };
}
