import { get, list } from "@vercel/blob";
import { writeFile } from "node:fs/promises";

const token = process.env.BLOB_READ_WRITE_TOKEN;
if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is required for the one-time read-only source export");

const prefixes = [
  "music-trends/",
  "music-recommendations/",
  "recommendations/"
];
const byPath = new Map();

for (const prefix of prefixes) {
  let cursor;
  do {
    const page = await list({ token, prefix, limit: 1000, cursor, mode: "expanded" });
    for (const blob of page.blobs || []) {
      if (!blob?.pathname || byPath.has(blob.pathname)) continue;
      const result = await get(blob.url, { token, access: "private" });
      if (!result?.stream) continue;
      const value = await new Response(result.stream).text();
      const contentType = result.blob?.contentType || "application/json";
      byPath.set(blob.pathname, {
        pathname: blob.pathname,
        value,
        contentType,
        uploadedAt: blob.uploadedAt ? new Date(blob.uploadedAt).toISOString() : new Date().toISOString()
      });
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
}

function sqlText(value) {
  return "CAST(X'" + Buffer.from(String(value), "utf8").toString("hex") + "' AS TEXT)";
}

const statements = [...byPath.values()].map(item => {
  const key = sqlText(item.pathname);
  const value = sqlText(item.value);
  const type = sqlText(item.contentType);
  const updated = sqlText(item.uploadedAt);
  return "INSERT INTO blob_objects (key, value, content_type, updated_at) VALUES (" +
    key + ", " + value + ", " + type + ", " + updated + ") " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, " +
    "content_type = excluded.content_type, updated_at = excluded.updated_at;";
});

if (statements.length) {
  await writeFile("blob-import.sql", statements.join("\n") + "\n", "utf8");
} else {
  await writeFile("blob-import.sql", "SELECT 1;\n", "utf8");
}

console.log("Prepared " + byPath.size + " private state objects from approved prefixes.");
console.log("Source Blob objects were only read; nothing was deleted or modified.");
