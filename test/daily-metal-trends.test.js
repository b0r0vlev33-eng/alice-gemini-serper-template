import test from "node:test";
import assert from "node:assert/strict";
import { filterPreviouslyOfferedTracks } from "../src/daily-metal-trends.js";

const track = (title, artist = "Gojira") => ({
  kind: "track",
  title,
  artists: [{ name: artist }]
});

test("daily music radar suppresses tracks offered within the last 30 days", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [{
    key: "stranded|gojira",
    offeredAt: "2026-12-01T04:00:00.000Z"
  }];
  const result = filterPreviouslyOfferedTracks([
    track("Stranded"),
    track("Silvera"),
    track("Stranded", "Another Artist")
  ], offered, now);
  assert.deepEqual(result.map(item => item.title), ["Silvera", "Stranded"]);
});

test("daily music radar allows tracks again after the 30-day suppression window", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [{
    key: "stranded|gojira",
    offeredAt: "2026-10-01T04:00:00.000Z"
  }];
  const result = filterPreviouslyOfferedTracks([track("Stranded")], offered, now);
  assert.equal(result.length, 1);
});

test("daily music radar ignores malformed and expired offer-history entries", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [
    { key: "stranded|gojira", offeredAt: "not-a-date" },
    { key: "silvera|gojira", offeredAt: "2026-10-01T04:00:00.000Z" }
  ];
  const result = filterPreviouslyOfferedTracks([track("Stranded"), track("Silvera")], offered, now);
  assert.equal(result.length, 2);
});
