import test from "node:test";
import assert from "node:assert/strict";
import { deleteObject, getJson, getObject, putJson, putObject } from "../src/d1-store.js";

function fakeD1(initial = {}) {
  const rows = new Map(Object.entries(initial).map(([key, value]) => [key, {
    key, value: typeof value === "string" ? value : JSON.stringify(value),
    content_type: "application/json", updated_at: "2026-12-08T00:00:00.000Z"
  }]));

  return {
    rows,
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (!sql.includes("SELECT")) throw new Error("Unexpected first() query");
          return rows.get(args[0]) || null;
        },
        async run() {
          if (sql.includes("INSERT INTO blob_objects")) {
            rows.set(args[0], {
              key: args[0], value: args[1], content_type: args[2],
              updated_at: "2026-12-08T00:00:00.000Z"
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("DELETE FROM blob_objects")) {
            const existed = rows.delete(args[0]);
            return { meta: { changes: existed ? 1 : 0 } };
          }
          throw new Error("Unexpected run() query");
        }
      };
    }
  };
}

test("getObject returns null for a missing key", async () => {
  assert.equal(await getObject(fakeD1(), "missing"), null);
});

test("putJson and getJson round-trip structured state", async () => {
  const db = fakeD1();
  const value = { recentIds: ["123", "456"], feedback: { abc: "like" } };
  await putJson(db, "recommendations/chat-1.json", value);
  assert.deepEqual(await getJson(db, "recommendations/chat-1.json"), value);
});

test("getJson returns the supplied fallback for a missing key", async () => {
  assert.deepEqual(await getJson(fakeD1(), "missing", { items: [] }), { items: [] });
});

test("getJson reports corrupt stored JSON with the key", async () => {
  await assert.rejects(
    () => getJson(fakeD1({ broken: "{" }), "broken"),
    /Stored JSON is invalid for key "broken"/
  );
});

test("putObject preserves text and content type", async () => {
  const db = fakeD1();
  await putObject(db, "plain.txt", "hello", "text/plain");
  assert.deepEqual(await getObject(db, "plain.txt"), {
    key: "plain.txt", value: "hello", contentType: "text/plain",
    updatedAt: "2026-12-08T00:00:00.000Z"
  });
});

test("deleteObject reports whether a row existed", async () => {
  const db = fakeD1({ "present": { ok: true } });
  assert.equal(await deleteObject(db, "present"), true);
  assert.equal(await deleteObject(db, "present"), false);
});

test("storage rejects empty keys and missing D1 bindings", async () => {
  await assert.rejects(() => getObject(null, "x"), /D1 database binding/);
  await assert.rejects(() => getObject(fakeD1(), ""), /key must not be empty/);
  await assert.rejects(() => putJson(fakeD1(), "", {}), /key must not be empty/);
});
