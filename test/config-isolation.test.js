import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

function configValue(source, key) {
  const match = source.match(new RegExp("^" + key + "\\s*=\\s*\"([^\"]+)\"", "m"));
  return match?.[1] || "";
}

test("Cloudflare test Worker uses a separate D1 database and remains in migration test mode", () => {
  const production = fs.readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const isolated = fs.readFileSync(new URL("../wrangler.test.toml", import.meta.url), "utf8");

  const productionId = configValue(production, "database_id");
  const testId = configValue(isolated, "database_id");

  assert.ok(productionId, "production D1 database ID must be configured");
  assert.ok(testId, "test D1 database ID must be configured");
  assert.notEqual(testId, productionId, "test Worker must never point at production D1");
  assert.equal(configValue(isolated, "database_name"), "personal-assistant-test-db");
  assert.match(isolated, /MIGRATION_TEST_MODE\s*=\s*"true"/);
  for (const cron of ["0 3 * * *", "0 4 * * *", "0 16 * * 5"]) {
    assert.ok(production.includes('"'+cron+'"'), "production must retain schedule " + cron);
  }
  assert.doesNotMatch(isolated, /^\s*crons\s*=/m, "isolated Worker must not consume account Cron quota");
});
