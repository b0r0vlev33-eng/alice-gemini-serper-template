import test from "node:test";
import assert from "node:assert/strict";
import { isNewReleaseUpdate } from "../src/weekly-metal-digest.js";

test("weekly metal digest keeps explicit new-release announcements", () => {
  assert.equal(isNewReleaseUpdate({ title: "Gojira announce a new album" }), true);
  assert.equal(isNewReleaseUpdate({ title: "Jinjer выпустили новый сингл" }), true);
  assert.equal(isNewReleaseUpdate({ title: "Meshuggah — new track out now" }), true);
  assert.equal(isNewReleaseUpdate({ title: "Lamb of God: дата выхода нового альбома" }), true);
});

test("weekly metal digest excludes generic band news without release information", () => {
  assert.equal(isNewReleaseUpdate({ title: "Gojira announce European tour dates" }), false);
  assert.equal(isNewReleaseUpdate({ title: "Meshuggah guitarist discusses touring" }), false);
  assert.equal(isNewReleaseUpdate({ title: "Jinjer win a music award" }), false);
});
