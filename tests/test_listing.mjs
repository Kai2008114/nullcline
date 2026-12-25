// PROBLEM.md is what directories of open competitions read. It has to follow the task files.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { problem } from "../worker/listing.mjs";

const root = new URL("../", import.meta.url);

test("PROBLEM.md is what worker/listing.mjs writes", () => {
  assert.equal(readFileSync(new URL("PROBLEM.md", root), "utf8"), problem(), "run node worker/listing.mjs");
});

test("it lists every main task once and no warm-up", () => {
  const ids = [...problem().matchAll(/^  - id: (.+)$/gm)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length > 0 && ids.every((id) => !id.startsWith("warmup-")));
  assert.ok(!/warmup-/.test(problem()));
});

test("mirrored entries name a track of PROBLEM.md", () => {
  const dir = new URL("submissions/", root);
  if (!existsSync(dir)) return;
  const ids = new Set([...problem().matchAll(/^  - id: (.+)$/gm)].map((m) => m[1]));
  for (const name of readdirSync(dir)) {
    const text = readFileSync(new URL(`${name}/SUBMISSION.md`, dir), "utf8");
    assert.ok(ids.has(/^  - track: (.+)$/m.exec(text)[1]), name);
  }
});
