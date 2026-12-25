// How often an entry beat the best before it: the replay of worker/src/replay.js, and the words of public/rate.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NOTE, inWords, kOfN, newBest, passed } from "../worker/public/rate.js";
import { replay } from "../worker/src/replay.js";

const task = (id, score, additions = null, gain = 1) => ({ id, score, additions, gain });
let clock = 0;
const entry = (task_id, score, more = {}) => ({ task_id, score, additions: null, passed: true, github_id: 1, judged_at: ++clock, queue_no: clock, reports: [], ...more });
const c = (entries, passed, new_best) => ({ entries, passed, new_best });

test("the start is the first best, and a tie is no new one", () => {
  const { rates } = replay([task("a", 100), task("b", 50)], [
    entry("a", 100), entry("a", 90), entry("a", 90), entry("a", 95), entry("a", 80), entry("a", 1, { passed: false }), entry("a", 79)]);
  assert.deepEqual(rates.all, c(7, 6, 3));
  assert.deepEqual(rates.tasks, [{ task_id: "a", ...c(7, 6, 3) }, { task_id: "b", ...c(0, 0, 0) }]);
});

test("the order is that of the verdicts, then of the queue", () => {
  const late = entry("a", 90, { judged_at: 1000, queue_no: 7 });
  const early = entry("a", 80, { judged_at: 1000, queue_no: 6 });
  const first = entry("a", 95, { judged_at: 999, queue_no: 9 });
  assert.deepEqual(replay([task("a", 100)], [late, early, first]).rates.all, c(3, 3, 2));
});

test("a gain below the minimum leaves the best where it was", () => {
  // 1000 -> 937 is 63 bytes; 936 is 64 below the start, not one below 937.
  assert.deepEqual(replay([task("a", 1000, null, 64)], [entry("a", 937), entry("a", 936), entry("a", 873)]).rates.all, c(3, 3, 1));
});

test("schemes: multiplications first, additions only where the task counts them", () => {
  const some = [entry("a", 23, { additions: 54 }), entry("a", 22, { additions: 99 }), entry("a", 22, { additions: 98 }), entry("a", 23, { additions: 1 })];
  assert.deepEqual(replay([task("a", 23, 55)], some).rates.all, c(4, 4, 3));
  assert.deepEqual(replay([task("a", 23)], some).rates.all, c(4, 4, 1));
});

test("with and without a report share one best, and nobody's own report counts downstream", () => {
  const mine = { id: 5, github_id: 1 }, other = { id: 6, github_id: 2 };
  const { rates, downstream } = replay([task("a", 100)], [
    entry("a", 90, { reports: [mine, other] }), entry("a", 95), entry("a", 95, { reports: [other] }), entry("a", 1, { reports: [other], passed: false }),
    entry("a", 80, { github_id: 2, reports: [mine] }), entry("gone", 1)]);
  assert.deepEqual([rates.all, rates.with_report, rates.without_report], [c(5, 4, 2), c(4, 3, 2), c(1, 1, 0)]);
  assert.deepEqual([downstream(5), downstream(6), downstream(7)], [c(1, 1, 1), c(3, 2, 1), c(0, 0, 0)]);
});

// The accepted entries 21 and 22 on nullcline.taiwancapex.com, read on 2026-12-25.
test("the public entries of fmm-9x11x11-zt", () => {
  const at = (score, additions, judged_at) => entry("fmm-9x11x11-zt", score, { additions, judged_at });
  assert.deepEqual(replay([task("fmm-9x11x11-zt", 721)], [at(716, 19933, 1798166646), at(717, 19980, 1798163195)]).rates.all, c(2, 2, 2));
});

test("no percentage below ten, and none without entries", () => {
  assert.equal(kOfN(3, 9), "3 of 9");
  assert.equal(kOfN(3, 10), "3 of 10 (30%)");
  assert.equal(kOfN(0, 0), null);
  assert.equal(inWords(c(0, 0, 0)), "No checked entries yet.");
  assert.equal(inWords(c(1, 0, 0)), "0 of 1 checked entry passed.");
  assert.equal(inWords(c(12, 9, 3)), "9 of 12 (75%) checked entries passed. 3 of 9 that passed set a new best.");
  assert.deepEqual([passed(c(0, 0, 0)), newBest(c(0, 0, 0)), newBest(c(2, 0, 0))], ["no entries yet", "no entries yet", "none passed"]);
  for (const count of [c(0, 0, 0), c(3, 0, 0)]) assert.doesNotMatch(inWords(count) + passed(count) + newBest(count), /%|NaN/);
});

test("every page with the counts says that they are no proof, and the map does not store them", () => {
  const read = (path) => readFileSync(new URL(`../worker/public/${path}`, import.meta.url), "utf8");
  for (const page of ["hutter", "fmm", "life", "rounds", "climate", "dna", "quantize", "trail"]) {
    assert.ok(read(`${page}.html`).includes(NOTE), page);
  }
  assert.doesNotMatch(read("trail.json"), /new_best|downstream/);
});
