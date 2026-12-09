/**
 * Small D1-backed replacement for the JSON objects previously stored in
 * Vercel Blob. Keys are kept stable so existing application state can be
 * migrated without changing its logical shape.
 */

function assertDatabase(db) {
  if (!db || typeof db.prepare !== "function") {
    throw new TypeError("A Cloudflare D1 database binding is required");
  }
}

export async function getObject(db, key) {
  assertDatabase(db);
  const normalizedKey = String(key || "");
  if (!normalizedKey) throw new TypeError("Storage key must not be empty");

  const row = await db
    .prepare("SELECT key, value, content_type, updated_at FROM blob_objects WHERE key = ?1")
    .bind(normalizedKey)
    .first();

  if (!row) return null;
  return {
    key: row.key,
    value: row.value,
    contentType: row.content_type || "application/json",
    updatedAt: row.updated_at || null,
  };
}

export async function getJson(db, key, fallback = null) {
  const object = await getObject(db, key);
  if (!object) return fallback;
  try {
    return JSON.parse(object.value);
  } catch (error) {
    throw new Error(`Stored JSON is invalid for key "${key}": ${error.message}`);
  }
}

export async function putObject(db, key, value, contentType = "application/json") {
  assertDatabase(db);
  const normalizedKey = String(key || "");
  if (!normalizedKey) throw new TypeError("Storage key must not be empty");
  const body = typeof value === "string" ? value : JSON.stringify(value);
  if (typeof body !== "string") throw new TypeError("Storage value is not serializable");

  await db.prepare(`
    INSERT INTO blob_objects (key, value, content_type, updated_at)
    VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      content_type = excluded.content_type,
      updated_at = excluded.updated_at
  `).bind(normalizedKey, body, String(contentType || "application/json")).run();

  return { key: normalizedKey, contentType: String(contentType || "application/json") };
}

export async function putJson(db, key, value) {
  return putObject(db, key, value, "application/json");
}

export async function deleteObject(db, key) {
  assertDatabase(db);
  const normalizedKey = String(key || "");
  if (!normalizedKey) throw new TypeError("Storage key must not be empty");
  const result = await db.prepare("DELETE FROM blob_objects WHERE key = ?1").bind(normalizedKey).run();
  return Number(result?.meta?.changes || 0) > 0;
}
