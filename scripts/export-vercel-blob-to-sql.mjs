import { list, get } from "@vercel/blob";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const outputDir = process.argv[2] || "/tmp/vercel-blob-d1-import";
const batchSize = 100;

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  throw new Error("BLOB_READ_WRITE_TOKEN is required; provide it as a GitHub Actions secret.");
}

function sqlText(value) {
  const hex = Buffer.from(String(value ?? ""), "utf8").toString("hex");
  return "CAST(X'" + hex + "' AS TEXT)";
}

function toSql(row) {
  return [
    "INSERT INTO blob_objects (key, value, content_type, updated_at) VALUES (" +
      sqlText(row.key) + ", " + sqlText(row.value) + ", " + sqlText(row.contentType) + ", " + sqlText(row.updatedAt) +
    ") ON CONFLICT(key) DO UPDATE SET value=excluded.value, content_type=excluded.content_type, updated_at=excluded.updated_at;"
  ].join("");
}

await mkdir(outputDir, { recursive: true });
let cursor;
let hasMore = true;
let total = 0;
let skipped = 0;
let batch = [];
let fileNumber = 0;

async function flush() {
  if (!batch.length) return;
  const path = join(outputDir, "blob-import-" + String(fileNumber++).padStart(4, "0") + ".sql");
  await writeFile(path, batch.join("\n") + "\n", "utf8");
  batch = [];
}

async function withConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

while (hasMore) {
  const page = await list({ limit: 1000, ...(cursor ? { cursor } : {}) });
  const blobs = Array.isArray(page.blobs) ? page.blobs : [];
  const rows = await withConcurrency(blobs, 8, async blob => {
    try {
      const result = await get(blob.url, { access: "private" });
      if (!result?.stream) throw new Error("Blob content stream is unavailable");
      const value = await new Response(result.stream).text();
      const contentType = String(blob.contentType || result.blob?.contentType || "application/json");
      if (!contentType.startsWith("application/") && !contentType.startsWith("text/")) {
        return { skipped: true };
      }
      return {
        key: String(blob.pathname || ""),
        value,
        contentType,
        updatedAt: blob.uploadedAt ? new Date(blob.uploadedAt).toISOString() : new Date().toISOString()
      };
    } catch (error) {
      throw new Error("Failed to export a Vercel Blob object: " + (error?.message || "unknown error"));
    }
  });

  for (const row of rows) {
    if (!row || row.skipped || !row.key) {
      skipped++;
      continue;
    }
    batch.push(toSql(row));
    total++;
    if (batch.length >= batchSize) await flush();
  }

  hasMore = Boolean(page.hasMore);
  cursor = page.cursor;
  if (hasMore && !cursor) throw new Error("Vercel Blob pagination returned hasMore without a cursor.");
}
await flush();
console.log(JSON.stringify({ exportedObjects: total, skippedNonTextObjects: skipped, sqlFiles: fileNumber }));
