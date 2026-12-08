-- Durable JSON-compatible store used during the Vercel Blob migration.
-- Keys preserve the existing logical object paths to avoid losing history.
CREATE TABLE IF NOT EXISTS blob_objects (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/json',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_blob_objects_updated_at
  ON blob_objects(updated_at);

-- Stable user/chat profile shared by Telegram and Alice.
CREATE TABLE IF NOT EXISTS user_profiles (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  profile_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(platform, platform_user_id)
);

-- Append-only feedback and interaction events; source payload retained as JSON.
CREATE TABLE IF NOT EXISTS interaction_events (
  id TEXT PRIMARY KEY,
  profile_id TEXT,
  platform TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY(profile_id) REFERENCES user_profiles(id)
);

CREATE INDEX IF NOT EXISTS idx_interaction_events_profile_created
  ON interaction_events(profile_id, created_at);

-- Cached external catalogue candidates and radar snapshots.
CREATE TABLE IF NOT EXISTS cache_entries (
  cache_key TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_cache_entries_category
  ON cache_entries(category);
