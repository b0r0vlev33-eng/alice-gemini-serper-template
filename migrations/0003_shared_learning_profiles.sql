-- Shared cross-channel learning profiles.
-- Each platform identity resolves to one canonical user_profiles row.
CREATE TABLE IF NOT EXISTS user_identity_links (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY(platform, platform_user_id),
  FOREIGN KEY(profile_id) REFERENCES user_profiles(id)
);

-- Preserve any profiles created before the shared identity-link layer.
INSERT OR IGNORE INTO user_identity_links (platform, platform_user_id, profile_id)
SELECT platform, platform_user_id, id FROM user_profiles;

CREATE INDEX IF NOT EXISTS idx_user_identity_links_profile
  ON user_identity_links(profile_id);

-- One-time, hashed, expiring codes to link Telegram and Alice identities.
CREATE TABLE IF NOT EXISTS profile_link_codes (
  code_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  created_by_platform TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY(profile_id) REFERENCES user_profiles(id)
);

CREATE INDEX IF NOT EXISTS idx_profile_link_codes_expiry
  ON profile_link_codes(expires_at, used_at);
