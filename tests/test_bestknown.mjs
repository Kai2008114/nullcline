// Records that other people's tables keep: the engine, the verifier, the task files and the search script.
// node --test tests/test_bestknown.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Rejected, VERIFIER_VERSION, canonicalJson, verdictOf, verify } from "../causes/bestknown/verify.mjs";
import { sha256 } from "../causes/hutter/verify.mjs";
import { prune, search } from "../cli/bestknown_cover.mjs";
import { Invalid, PROBLEMS, VERSION, better, check, checkTask, choose, schonheim } from "../worker/public/bestknown/engine.js";
import { THIRTEEN } from "../worker/public/candidates/examples.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const TASKS = Object.fromEntries(readdirSync(file("causes/bestknown/tasks")).map((name) => {
  const task = JSON.parse(readFileSync(file(`causes/bestknown/tasks/${name}`), "utf8"));
  return [name.replace(/\.json$/, ""), task];
}));
const task = (problem, params, extra = {}) => ({
  id: `t-${problem}`, problem, params, goal: PROBLEMS[problem].goal, baseline: 10,
  source: "https://example.org/table", as_of: "2026-12-25", ...extra,
});
const code = (fn) => { try { fn(); } catch (err) { assert.ok(err instanceof Invalid, String(err)); return err.code; } return null; };
const bytes = (answer) => Buffer.from(JSON.stringify(answer));
const reason = (t, answer) => { try { verify(t, Buffer.isBuffer(answer) ? answer : bytes(answer)); } catch (err) { assert.ok(err instanceof Rejected, String(err)); return err.code; } return null; };
function rng(seed) { let x = seed; return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; }; }

// --- fixtures, all made here from well-known constructions ---
const bubble = (n) => Array.from({ length: n }, (_, k) => Array.from({ length: n - 1 - k }, (_, i) => [i, i + 1])).flat();
const FANO = [[1, 2, 3], [1, 4, 5], [1, 6, 7], [2, 4, 6], [2, 5, 7], [3, 4, 7], [3, 5, 6]];
// The 14 planes of the affine space of 8 points: every 3 points lie in exactly one.
const PLANES = (() => {
  const out = [];
  for (let a = 1; a < 8; a++) for (const c of [0, 1]) {
    out.push(Array.from({ length: 8 }, (_, x) => x).filter((x) => ((x & a).toString(2).split("1").length - 1) % 2 === c).map((x) => x + 1));
  }
  return out;
})();
const subsets = (n, k) => (k === 0 ? [[]] : n < k ? [] : [...subsets(n - 1, k), ...subsets(n - 1, k - 1).map((s) => [...s, n])]);
const signs = (v) => v.reduce((all, x) => all.flatMap((p) => (x ? [[...p, x], [...p, -x]] : [[...p, 0]])), [[]]);
const places = (dim, pair) => subsets(dim, 2).map(([i, j]) => Array.from({ length: dim }, (_, c) => (c === i - 1 ? pair[0] : c === j - 1 ? pair[1] : 0)));
// The roots of D_n: all (±1, ±1, 0, ..., 0). 12 in 3 dimensions, 24 in 4.
const rootsD = (dim) => places(dim, [1, 1]).flatMap(signs);
// The roots of E_8, doubled: D_8 doubled, and all (±1, ..., ±1) with an even number of minus signs.
const E8 = [...rootsD(8).map((p) => p.map((x) => 2 * x)), ...signs(Array(8).fill(1)).filter((p) => p.filter((x) => x < 0).length % 2 === 0)];

test("every task file is valid, names its file, and has a table to look up", () => {
  assert.equal(Object.keys(TASKS).length, 12);
  for (const [name, t] of Object.entries(TASKS)) {
    checkTask(t);
    assert.equal(t.id, name);
    assert.equal(t.as_of, "2026-12-25");
    assert.match(t.source, /^https:\/\/(bertdobbelaere\.github\.io|www\.coveringrepository\.com|cohn\.mit\.edu)\//);
    assert.equal(JSON.parse(canonicalJson(t)).params.join(), t.params.join(), "the hash covers the parameters");
    if (t.problem === "covering") assert.ok(schonheim(...t.params) <= t.baseline, name);
  }
  assert.equal(new Set(Object.values(TASKS).map((t) => sha256(canonicalJson(t)))).size, 12);
  // The numbers of the tables on the day in "as_of".
  const numbers = Object.fromEntries(Object.values(TASKS).map((t) => [t.id, t.baseline]));
  assert.deepEqual(numbers, {
    "sorting-13": 45, "sorting-17": 71, "sorting-18": 77, "sorting-19": 85, "sorting-20": 91,
    "covering-28-13-6": 552, "covering-34-12-5": 806, "covering-35-10-5": 2310,
    "kissing-11": 604, "kissing-12": 841, "warmup-covering-fano": 7, "warmup-kissing-4": 24,
  });
});

test("task files with anything odd are refused", () => {
  const good = task("covering", [7, 3, 2]);
  checkTask(good);
  for (const bad of [
    null, [], { ...good, extra: 1 }, { ...good, id: "Bad" }, { ...good, problem: "circles" }, { ...good, problem: "toString" },
    { ...good, goal: "max" }, { ...good, baseline: 0 }, { ...good, baseline: 1.5 }, { ...good, source: "http://example.org" },
    { ...good, as_of: "yesterday" }, { ...good, params: [7, 3] }, { ...good, params: [7, 3, 3] }, { ...good, params: [7, 8, 2] },
    { ...good, params: [99, 25, 8] }, { ...good, params: { v: 7, k: 3, t: 2 } }, { ...good, params: [7, 3, "2"] },
    task("sorting", [1]), task("sorting", [23]), task("sorting", [4, 4]), task("kissing", [1]), task("kissing", [25]),
    task("kissing", [4], { goal: "min" }),
  ]) assert.throws(() => checkTask(bad), TypeError, JSON.stringify(bad));
  assert.throws(() => check({ ...good, extra: 1 }, { blocks: FANO }), TypeError);
});

test("sorting: agrees with sorting every row of zeros and ones", () => {
  const plain = (n, comparators) => {
    for (let x = 0; x < 2 ** n; x++) {
      const v = Array.from({ length: n }, (_, i) => (x >> i) & 1);
      for (const [i, j] of comparators) if (v[i] > v[j]) [v[i], v[j]] = [v[j], v[i]];
      if (v.some((b, i) => i && v[i - 1] > b)) return false;
    }
    return true;
  };
  const says = (n, comparators) => { const c = code(() => check(task("sorting", [n]), { comparators })); assert.ok(c === null || c === "unsorted"); return c === null; };
  for (let n = 2; n <= 9; n++) {
    assert.deepEqual(check(task("sorting", [n]), { comparators: bubble(n) }), { score: n * (n - 1) / 2, depth: 2 * n - 3 });
    const pick = rng(n);
    let sorted = 0;
    for (let round = 0; round < 60; round++) {
      const comparators = Array.from({ length: n * 3 + pick(n * 2) }, () => { const i = pick(n - 1); return [i, i + 1 + pick(n - 1 - i)]; });
      assert.equal(says(n, comparators), plain(n, comparators), JSON.stringify(comparators));
      sorted += plain(n, comparators);
    }
    for (let i = 0; i < bubble(n).length; i++) assert.equal(says(n, bubble(n).toSpliced(i, 1)), plain(n, bubble(n).toSpliced(i, 1)));
    if (n <= 5) assert.ok(sorted > 0, "some random networks sort");
  }
});

test("sorting: the network of the table for 13 wires passes with its 45 comparators, and no part of it does", () => {
  const comparators = THIRTEEN.flat();
  assert.deepEqual(check(TASKS["sorting-13"], { comparators }), { score: 45, depth: 10 });
  for (let i = 0; i < 45; i++) assert.equal(code(() => check(TASKS["sorting-13"], { comparators: comparators.toSpliced(i, 1) })), "unsorted");
  const out = verify(TASKS["sorting-13"], bytes({ comparators }));
  assert.equal(out.verdict, "no_gain"); // it is the record, not better than it
  assert.equal(out.result.score, 45);
  // A longer network is still valid: the score says so.
  assert.equal(check(TASKS["sorting-13"], { comparators: [...comparators, [0, 1]] }).score, 46);
  assert.equal(check(TASKS["sorting-20"], { comparators: bubble(20) }).score, 190);
  assert.equal(code(() => check(TASKS["sorting-20"], { comparators: bubble(19) })), "unsorted");
});

test("sorting: malformed networks", () => {
  const t = task("sorting", [4]);
  for (const comparators of [[[1, 0]], [[0, 0]], [[0, 4]], [[-1, 2]], [[0, 1, 2]], [[0.5, 1]], [["0", 1]], [null], [[0]]]) {
    assert.equal(code(() => check(t, { comparators })), "bad_comparator", JSON.stringify(comparators));
  }
  assert.equal(code(() => check(t, {})), "bad_format");
  assert.equal(code(() => check(t, { comparators: "x" })), "bad_format");
  assert.equal(code(() => check(t, [])), "bad_format");
  assert.equal(code(() => check(t, null)), "bad_format");
  assert.equal(code(() => check(t, { comparators: Array(1001).fill([0, 1]) })), "too_many");
  assert.equal(code(() => check(t, { comparators: [] })), "unsorted");
  assert.deepEqual(check(task("sorting", [2]), { comparators: [[0, 1]] }), { score: 1, depth: 1 });
});

test("covering: agrees with looking at every set of points", () => {
  const plain = ([v, k, t], blocks) => subsets(v, t).filter((s) => !blocks.some((b) => s.every((p) => b.includes(p)))).length;
  for (const params of [[5, 3, 2], [6, 3, 2], [7, 4, 3], [8, 5, 4], [9, 4, 1], [10, 5, 3], [12, 6, 5], [9, 8, 7]]) {
    const [v, k] = params, t = task("covering", params), pick = rng(v * 100 + k);
    assert.equal(choose(v, k), subsets(v, k).length);
    assert.equal(check(t, { blocks: subsets(v, k) }).score, choose(v, k)); // all blocks cover everything
    for (let round = 0; round < 40; round++) {
      const blocks = Array.from({ length: 1 + pick(choose(v, k)) }, () => {
        const b = new Set();
        while (b.size < k) b.add(1 + pick(v));
        return [...b];
      });
      const missing = plain(params, blocks);
      try {
        assert.equal(check(t, { blocks }).score, blocks.length);
        assert.equal(missing, 0);
      } catch (err) {
        assert.ok(err instanceof Invalid, String(err));
        assert.deepEqual([err.code, err.missing], ["uncovered", missing]);
        // The set that the message names is really in no block.
        const named = err.message.split("such as ")[1].split(" ").map(Number);
        assert.equal(named.length, params[2]);
        assert.ok(!blocks.some((b) => named.every((p) => b.includes(p))), err.message);
      }
    }
  }
});

test("covering: known designs pass, and every block of them is needed", () => {
  assert.equal(check(TASKS["warmup-covering-fano"], { blocks: FANO }).score, 7);
  assert.equal(verify(TASKS["warmup-covering-fano"], bytes({ blocks: FANO })).verdict, "reached");
  assert.equal(verify(TASKS["warmup-covering-fano"], bytes({ blocks: [...FANO, [1, 2, 4]] })).verdict, "no_gain");
  assert.equal(PLANES.length, 14);
  assert.equal(check(task("covering", [8, 4, 3]), { blocks: PLANES }).score, 14);
  assert.equal(schonheim(7, 3, 2), 7);
  assert.equal(schonheim(8, 4, 3), 14);
  assert.deepEqual([schonheim(28, 13, 6), schonheim(34, 12, 5), schonheim(35, 10, 5)], [233, 383, 1537]);
  for (let i = 0; i < 7; i++) assert.equal(code(() => check(TASKS["warmup-covering-fano"], { blocks: FANO.toSpliced(i, 1) })), "uncovered");
  for (let i = 0; i < 14; i++) assert.equal(code(() => check(task("covering", [8, 4, 3]), { blocks: PLANES.toSpliced(i, 1) })), "uncovered");
  // The order of the points and of the blocks does not matter, and a block may come twice.
  assert.equal(check(TASKS["warmup-covering-fano"], { blocks: [...FANO.map((b) => b.toReversed()).reverse(), FANO[0]] }).score, 8);
});

test("covering: malformed blocks, and answers of the size of the records are refused quickly", () => {
  const t = TASKS["warmup-covering-fano"];
  for (const block of [[1, 2], [1, 2, 3, 4], [1, 1, 2], [0, 1, 2], [1, 2, 8], [1, 2, 2.5], ["1", 2, 3], null, "123"]) {
    assert.equal(code(() => check(t, { blocks: [...FANO, block] })), "bad_block", JSON.stringify(block));
  }
  assert.equal(code(() => check(t, { blocks: {} })), "bad_format");
  assert.equal(code(() => check(t, { blocks: [] })), "uncovered");
  assert.equal(code(() => check(t, { blocks: Array(200001).fill([1, 2, 3]) })), "too_many");
  assert.equal(code(() => check(task("covering", [30, 20, 8]), { blocks: Array(1000).fill([]) })), "too_many"); // 126 million sets to mark
  for (const name of ["covering-28-13-6", "covering-34-12-5", "covering-35-10-5"]) {
    const [v, k] = TASKS[name].params, pick = rng(v);
    const blocks = Array.from({ length: TASKS[name].baseline - 1 }, () => { const b = new Set(); while (b.size < k) b.add(1 + pick(v)); return [...b]; });
    const began = performance.now();
    assert.equal(reason(TASKS[name], { blocks }), "uncovered"); // random blocks are far from a covering
    assert.ok(performance.now() - began < 2000, `${name} took ${performance.now() - began} ms`);
  }
});

test("kissing: known configurations pass, exactly", () => {
  assert.deepEqual([rootsD(3).length, rootsD(4).length, E8.length], [12, 24, 240]);
  assert.equal(check(task("kissing", [3]), { points: rootsD(3) }).score, 12);
  assert.equal(check(TASKS["warmup-kissing-4"], { points: rootsD(4) }).score, 24);
  assert.equal(check(task("kissing", [8]), { points: E8 }).score, 240);
  assert.equal(verify(TASKS["warmup-kissing-4"], bytes({ points: rootsD(4) })).verdict, "reached");
  assert.equal(verify(TASKS["warmup-kissing-4"], bytes({ points: rootsD(4).slice(1) })).verdict, "no_gain");
  // Fewer points are still a valid configuration, in any order, at any whole scale, also as digit strings.
  const big = 10n ** 38n;
  assert.equal(check(TASKS["warmup-kissing-4"], { points: rootsD(4).reverse().map((p) => p.map((x) => String(BigInt(x) * big))) }).score, 24);
  assert.equal(check(TASKS["warmup-kissing-4"], { points: rootsD(4).map((p) => p.map((x) => x * 94906265)) }).score, 24); // squares past 2^53
  // Points of different lengths: [5, 0] and [0, 4] are 6.4 apart, the farthest is 5 from the origin.
  assert.equal(check(task("kissing", [2]), { points: [[5, 0], [0, 4], [-4, 0], [0, -5]] }).score, 4);
  // A 25th point anywhere among the 24 is too close to one of them.
  for (const extra of [[1, 0, 0, 0], [2, 0, 0, 0], [1, 1, 1, 1], [1, 1, 1, 0], [3, 2, 1, 0], [-1, 1, 0, 0]]) {
    assert.equal(code(() => check(TASKS["warmup-kissing-4"], { points: [...rootsD(4), extra] })), "too_close", extra.join());
  }
  // The exact edge: 60 degrees pass, a hair less does not.
  const n = 10n ** 30n;
  assert.equal(check(task("kissing", [2]), { points: [[String(2n * n), 0], [String(n), String(1732050807568877293527446341506n)]] }).score, 2);
  assert.equal(code(() => check(task("kissing", [2]), { points: [[String(2n * n), 0], [String(n + 1n), String(1732050807568877293527446341505n)]] })), "too_close");
});

test("kissing: agrees with measuring every angle", () => {
  for (const dim of [2, 3, 4, 5]) {
    const pick = rng(dim * 7 + 1), t = task("kissing", [dim]);
    let valid = 0;
    for (let round = 0; round < 300; round++) {
      const points = Array.from({ length: 2 + pick(4) }, () => Array.from({ length: dim }, () => pick(9) - 4));
      const length = (p) => Math.hypot(...p);
      const far = Math.max(...points.map(length));
      // Whole numbers below 100, so these sums are exact.
      const plain = points.every((p, i) => length(p) > 0 && points.every((q, j) => j >= i || p.reduce((s, x, c) => s + (x - q[c]) ** 2, 0) >= Math.round(far * far)));
      const c = code(() => check(t, { points }));
      assert.equal(c === null, plain, JSON.stringify(points));
      if (c === null) {
        valid++;
        // And then no two directions are less than 60 degrees apart.
        for (let i = 0; i < points.length; i++) for (let j = 0; j < i; j++) {
          const cos = points[i].reduce((s, x, k) => s + x * points[j][k], 0) / length(points[i]) / length(points[j]);
          assert.ok(cos <= 0.5 + 1e-12, JSON.stringify(points));
        }
      }
    }
    assert.ok(valid > 5, `${valid} valid in ${dim} dimensions`);
  }
});

test("kissing: malformed points", () => {
  const t = TASKS["warmup-kissing-4"];
  for (const point of [[1, 1, 0], [1, 1, 0, 0, 0], [0, 0, 0, 0], [1.5, 1, 0, 0], ["1e3", 0, 0, 0], ["1".repeat(41), 0, 0, 0], [null, 0, 0, 0], "1100", [2 ** 53, 0, 0, 0], ["+1", 0, 0, 0], [" 1", 0, 0, 0]]) {
    assert.equal(code(() => check(t, { points: [point] })), "bad_point", JSON.stringify(point));
  }
  assert.equal(code(() => check(t, { points: [] })), "bad_point");
  assert.equal(code(() => check(t, { points: 7 })), "bad_format");
  assert.equal(code(() => check(t, { points: [[1, 1, 0, 0], [1, 1, 0, 0]] })), "too_close"); // the same point twice
  assert.equal(code(() => check(t, { points: Array(3001).fill([1, 0, 0, 0]) })), "too_many");
  assert.equal(check(t, { points: [["-" + "9".repeat(40), 0, 0, 0]] }).score, 1);
});

test("verifier: hashes, verdicts in both directions, and files that are no answer", () => {
  assert.equal(VERIFIER_VERSION, VERSION);
  assert.match(readFileSync(file("worker/src/bestknown.js"), "utf8"), new RegExp(`VERIFIER_VERSION = "${VERSION}"`));
  const t = TASKS["warmup-covering-fano"], body = bytes({ blocks: FANO });
  const out = verify(t, body);
  assert.deepEqual(out.result, {
    answer_bytes: body.length, answer_sha256: sha256(body), score: 7, task_id: t.id,
    task_sha256: sha256(canonicalJson(t)), verifier_version: VERSION,
  });
  assert.equal(out.result_json, canonicalJson(out.result));
  assert.equal(out.state_hash, sha256(out.result_json));
  // White space changes the file, so it changes the hash, but not the score.
  const spaced = verify(t, Buffer.from(JSON.stringify({ blocks: FANO }, null, 1)));
  assert.equal(spaced.result.score, 7);
  assert.notEqual(spaced.state_hash, out.state_hash);

  const min = { ...task("sorting", [4]), id: "x-min", baseline: 6 }, max = { ...task("kissing", [4]), id: "x-max", baseline: 23 };
  assert.deepEqual([5, 6, 7].map((score) => verdictOf(min, { score })), ["improves", "no_gain", "no_gain"]);
  assert.deepEqual([22, 23, 24].map((score) => verdictOf(max, { score })), ["no_gain", "no_gain", "improves"]);
  assert.deepEqual([5, 6, 7].map((score) => verdictOf({ ...min, id: "warmup-x" }, { score })), ["reached", "reached", "no_gain"]);
  assert.deepEqual([22, 23, 24].map((score) => verdictOf({ ...max, id: "warmup-x" }, { score })), ["no_gain", "reached", "reached"]);
  assert.ok(better(min, 5, 6) && !better(min, 6, 6) && better(max, 7, 6) && !better(max, 6, 6));
  assert.equal(verify(max, bytes({ points: rootsD(4) })).verdict, "improves");
  assert.equal(verify({ ...min, baseline: 7 }, bytes({ comparators: bubble(4) })).verdict, "improves");

  assert.equal(reason(t, Buffer.from("{")), "bad_json");
  assert.equal(reason(t, Buffer.from("")), "bad_json");
  assert.equal(reason(t, Buffer.from("[1]")), "bad_format");
  assert.equal(reason(t, Buffer.from("7")), "bad_format");
  assert.equal(reason(t, { points: rootsD(4) }), "bad_format"); // an answer to another problem
  assert.equal(reason(t, Buffer.alloc(1024 * 1024 + 1, 32)), "too_large");
  assert.equal(reason(t, { blocks: FANO.slice(1) }), "uncovered");
  assert.throws(() => verify({ ...t, baseline: -1 }, body), TypeError);
  for (const c of ["bad_json", "bad_format", "too_large", "too_many", "unsorted", "bad_comparator", "uncovered", "bad_block", "bad_point", "too_close"]) {
    assert.match(c, /^[a-z_]{1,32}$/); // what the Desk stores as a reason
    assert.ok(readFileSync(file("causes/bestknown/README.md"), "utf8").includes(`\`${c}\``), `the README names ${c}`);
  }
});

test("verifier and search on the command line", () => {
  const dir = mkdtempSync(join(tmpdir(), "bestknown-"));
  try {
    const run = (script, ...args) => spawnSync(process.execPath, [file(script), ...args], { encoding: "utf8" });
    const fano = file("causes/bestknown/tasks/warmup-covering-fano.json"), out = join(dir, "a.json");
    let r = run("cli/bestknown_cover.mjs", "--task", fano, "--steps", "200000", "--seed", "1", "--out", out);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([JSON.parse(r.stdout).uncovered, JSON.parse(r.stdout).covering, JSON.parse(r.stdout).lower_bound], [0, 7, 7]);
    const first = readFileSync(out, "utf8");
    r = run("causes/bestknown/verify.mjs", "--task", fano, "--answer", out);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).verdict, "reached");
    run("cli/bestknown_cover.mjs", "--task", fano, "--steps", "200000", "--seed", "1", "--out", out);
    assert.equal(readFileSync(out, "utf8"), first, "the same seed gives the same file");
    // Six blocks cannot cover: the search says so and writes nothing.
    r = run("cli/bestknown_cover.mjs", "--task", fano, "--blocks", "6", "--steps", "20000", "--out", join(dir, "none.json"));
    assert.equal(r.status, 1);
    assert.ok(JSON.parse(r.stdout).uncovered > 0);
    assert.throws(() => readFileSync(join(dir, "none.json")));
    writeFileSync(out, JSON.stringify({ blocks: FANO.slice(1) }));
    r = run("causes/bestknown/verify.mjs", "--task", fano, "--answer", out);
    assert.deepEqual([r.status, JSON.parse(r.stdout)], [1, { verdict: "rejected", reason: "uncovered" }]);
    assert.equal(run("causes/bestknown/verify.mjs", "--task", fano).status, 2);
    assert.equal(run("cli/bestknown_cover.mjs", "--task", file("causes/bestknown/tasks/kissing-11.json")).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("search: its count of uncovered sets is the verifier's, and spare blocks are dropped", () => {
  for (const [params, blocks, steps] of [[[8, 4, 3], 14, 300], [[9, 4, 2], 6, 500], [[10, 5, 3], 12, 400], [[12, 6, 4], 30, 300]]) {
    const t = task("covering", params), found = search(params, { blocks, steps, seed: 5 });
    let missing = 0;
    try { check(t, { blocks: found.blocks }); } catch (err) { missing = err.missing; }
    assert.equal(found.uncovered, missing, params.join());
    assert.ok(found.best <= found.uncovered || found.uncovered === 0);
    assert.ok(found.blocks.every((b) => b.length === params[1] && new Set(b).size === params[1]));
  }
  // It finds the 14 planes' number for 8 points, and a start is taken as it is.
  const t = task("covering", [8, 4, 3]);
  const found = search([8, 4, 3], { blocks: 14, steps: 3_000_000, seed: 2 });
  assert.equal(found.uncovered, 0);
  assert.equal(check(t, { blocks: found.blocks }).score, 14);
  const kept = search([8, 4, 3], { blocks: 14, steps: 10, seed: 9, start: PLANES });
  assert.deepEqual([kept.uncovered, kept.steps], [0, 0]);
  assert.deepEqual(kept.blocks, PLANES);
  assert.equal(prune(t, [...PLANES, [1, 2, 3, 4], [5, 6, 7, 8]]).length, 14);
});
