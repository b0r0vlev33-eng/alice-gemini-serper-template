import test from "node:test";
import assert from "node:assert/strict";
import { filterPreviouslyOfferedTracks, selectDailyTrendTracks } from "../src/daily-metal-trends.js";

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

test("daily music radar suppresses a track only during the 30-day cooldown", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [{
    key: "stranded|gojira",
    offeredAt: "2026-10-01T04:00:00.000Z"
  }];
  const result = filterPreviouslyOfferedTracks([track("Stranded")], offered, now);
  assert.equal(result.length, 1, "an offer older than 30 days may return to the charts");
});

test("daily music radar ignores malformed offer-history entries", () => {
  const now = Date.parse("2026-12-08T07:00:00+03:00");
  const offered = [
    { key: "stranded|gojira", offeredAt: "not-a-date" },
    { key: "silvera|gojira", offeredAt: "not-a-date" }
  ];
  const result = filterPreviouslyOfferedTracks([track("Stranded"), track("Silvera")], offered, now);
  assert.equal(result.length, 2);
});


test("daily music radar fills all eight slots by searching deeper than the first four chart positions", () => {
  const groups = [
    [track("A"), track("B"), track("C"), track("D"), track("E"), track("F"), track("G"), track("H")],
    [track("A"), track("B"), track("C"), track("D"), track("I"), track("J"), track("K"), track("L")]
  ];
  const result = selectDailyTrendTracks(groups, 8);
  assert.equal(result.length, 8);
  assert.deepEqual(result.map(item => item.title), ["A", "A", "B", "B", "C", "C", "D", "D"].filter((_,i)=>i===0));
});

test("daily music radar deduplicates overlapping charts and fills from later positions", () => {
  const groups = [
    [track("Shared 1"), track("Shared 2"), track("Shared 3"), track("Shared 4"), track("Russia 5"), track("Russia 6")],
    [track("Shared 1"), track("Shared 2"), track("Shared 3"), track("Shared 4"), track("World 5"), track("World 6")]
  ];
  const result = selectDailyTrendTracks(groups, 8);
  assert.deepEqual(result.map(item => item.title), [
    "Shared 1", "Shared 2", "Shared 3", "Shared 4", "Russia 5", "World 5", "Russia 6", "World 6"
  ]);
});

test("daily music radar excludes recent repeats before filling the digest", () => {
  const now = Date.parse("2026-12-10T07:00:00+03:00");
  const offered = [{ key: "stranded|gojira", offeredAt: "2026-12-01T04:00:00.000Z" }];
  const result = filterPreviouslyOfferedTracks([track("Stranded"), track("Silvera")], offered, now);
  assert.deepEqual(result.map(item => item.title), ["Silvera"]);
});
