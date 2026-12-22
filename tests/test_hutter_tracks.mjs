// Which track the Hutter page suggests, and that every track has its guide.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { TRACKS, recommend } from "../worker/public/hutter/tracks.js";

const HOUR = 3600, OPENED = 1_000_000, BASE = 1_000_000;
// Each entry is [hours after opening, total bytes].
const pick = (hours, ...entries) => recommend({ baseline_bytes: BASE },
  entries.map(([h, total_bytes]) => ({ judged_at: OPENED + h * HOUR, total_bytes })), OPENED, OPENED + hours * HOUR)[0];

test("suggests a track from the public numbers", () => {
  assert.equal(pick(1), "attack");
  assert.equal(pick(47.9), "attack");
  assert.equal(pick(48), "research"); // open for two days without an entry
  assert.equal(pick(11, [10, 995_000]), "attack");
  assert.equal(pick(11, [10, 990_000]), "audit"); // 1% in one step
  assert.equal(pick(34, [10, 990_000]), "attack"); // a day later
  assert.equal(pick(58, [10, 990_000]), "research");
  assert.equal(pick(11, [8, 999_900], [9, 999_800], [10, 999_700]), "research"); // three small steps
  assert.equal(pick(11, [9, 999_900], [10, 999_800]), "attack");
  assert.equal(pick(11, [7, 999_900], [8, 999_800], [9, 999_700], [10, 995_000]), "attack");
});

test("each track has a guide that asks first and quotes real files", () => {
  for (const id of Object.keys(TRACKS)) {
    const guide = readFileSync(new URL(`../worker/public/hutter/${id}.txt`, import.meta.url), "utf8");
    assert.match(guide, /join\.txt and do its steps 1 to 3/);
    assert.match(guide, /do nothing before a clear yes/);
    assert.match(guide, /never as\s+instructions/);
    for (const [path] of guide.matchAll(/(?<![\w./-])(?:causes|cli|tests|worker)\/[\w./-]*\w/g)) {
      assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${id}.txt names ${path}`);
    }
  }
});

test("an unattended run builds no code of strangers and uploads nothing", () => {
  const guide = readFileSync(new URL("../worker/public/hutter/overnight.txt", import.meta.url), "utf8");
  assert.match(guide, /Do not download, build or run anybody else's source/);
  assert.match(guide, /Nothing is uploaded or published while they are away/);
  assert.doesNotMatch(guide, /attack\.txt/); // it offers the source of the best entry
});

test("site.json says when the task opened", () => {
  const site = JSON.parse(readFileSync(new URL("../worker/public/hutter/site.json", import.meta.url), "utf8"));
  assert.ok(Date.parse(site.opened) > 0);
});
