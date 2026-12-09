import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

function fakeD1() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() {
          if (sql.includes("SELECT 1 AS ok")) return { ok: 1 };
          if (sql.includes("SELECT key, value")) {
            const row = rows.get(values[0]);
            return row ? { ...row } : null;
          }
          throw new Error("Unexpected D1 first() query");
        },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) {
            rows.set(values[0], {
              key: values[0],
              value: values[1],
              content_type: values[2],
              updated_at: "2026-12-09T00:00:00.000Z"
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM blob_objects")) {
            const existed = rows.delete(values[0]);
            return { meta: { changes: existed ? 1 : 0 } };
          }
          throw new Error("Unexpected D1 run() query");
        }
      };
    }
  };
}

test("health endpoint confirms a working D1 binding", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), { DB: fakeD1() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "personal-assistant",
    stage: "migration-foundation",
    database: "connected"
  });
});

test("health endpoint returns 503 when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).database, "unavailable");
});

test("health endpoint rejects non-GET methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health", { method: "POST" }), {
    DB: fakeD1()
  });
  assert.equal(response.status, 405);
});

test("migration storage probe is hidden outside test mode", async () => {
  const db = fakeD1();
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check", {
    method: "POST"
  }), { DB: db });
  assert.equal(response.status, 404);
  assert.equal(db.rows.size, 0);
});

test("migration storage probe writes, reads, and deletes its temporary row", async () => {
  const db = fakeD1();
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check", {
    method: "POST"
  }), { DB: db, MIGRATION_TEST_MODE: "true" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    storage: "read_write",
    database: "connected"
  });
  assert.equal(db.rows.size, 0);
});

test("migration storage probe rejects non-POST methods", async () => {
  const response = await worker.fetch(new Request("https://worker.test/_internal/storage-check"), {
    DB: fakeD1(),
    MIGRATION_TEST_MODE: "true"
  });
  assert.equal(response.status, 405);
});

test("Alice webhook readiness endpoint is mounted", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

test("unknown routes do not pretend the migration is complete", async () => {
  const response = await worker.fetch(new Request("https://worker.test/not-a-route"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "Migration is not complete");
});

test("scheduled notifications are skipped in migration test mode", async () => {
  let waitUntilCalled = false;
  await worker.scheduled(
    { cron: "0 4 * * *" },
    { MIGRATION_TEST_MODE: "true" },
    { waitUntil() { waitUntilCalled = true; } }
  );
  assert.equal(waitUntilCalled, false);
});

test("Spotify OAuth remains unavailable until its credentials are configured", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/spotify/login"), {});
  assert.equal(response.status, 503);
});
