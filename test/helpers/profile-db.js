export function createProfileDb() {
  const profiles = new Map();
  const identities = new Map();
  const codes = new Map();
  const events = [];
  const objects = new Map();
  const identityKey = (platform, id) => platform + ":" + id;
  return {
    profiles, identities, codes, events, objects,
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
          if (sql.includes("FROM profile_link_codes")) return codes.get(args[0]) || null;
          if (sql.includes("FROM blob_objects")) return objects.get(args[0]) || null;
          throw new Error("Unexpected first() SQL: " + sql);
        },
        async all() {
          if (sql.includes("FROM ozon_email_events")) return { results: [] };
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
            row.profile_json = args[0]; row.updated_at = args[1];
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
          if (sql.includes("INSERT INTO blob_objects")) {
            objects.set(args[0], {
              key: args[0], value: args[1], content_type: args[2],
              updated_at: new Date().toISOString()
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM blob_objects")) {
            const existed = objects.delete(args[0]);
            return { meta: { changes: existed ? 1 : 0 } };
          }
          throw new Error("Unexpected run() SQL: " + sql);
        }
      };
    }
  };
}
