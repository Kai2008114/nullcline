// node --test tests/test_fair_division.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_FILE_BYTES, MAX_TOTAL, Rejected, checkTask, measure, verdictOf, verify } from "../causes/fair-division/verify.mjs";

const DIR = fileURLToPath(new URL("../causes/fair-division/", import.meta.url));
const load = (path) => JSON.parse(readFileSync(DIR + path, "utf8"));
const known = (name) => load(`known/${name}.json`).values;
const bytes = (values) => Buffer.from(JSON.stringify({ values }));
const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof Rejected && e.code === code, code);
const task = (over = {}) => ({ id: "fixture", people: 3, items: "goods", baseline: [1, 1], source: "https://example.org/", ...over });
const check = (values, over) => verify(task(over), bytes(values));
const total = (row, pile) => pile.reduce((sum, i) => sum + row[i], 0);

let state = 2026;
const pick = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 16) % n; };

// The definition itself: every way to give each thing to somebody.
function enumerate(values, items) {
  const n = values.length;
  const m = values[0].length;
  // a/b leaves somebody worse off than c/d
  const worse = (a, b, c, d) => (items === "goods" ? a * d < c * b : a * d > c * b);
  const search = (rows, shares) => {
    let best = null;
    const got = Array(n).fill(0);
    const give = (i) => {
      if (i < m) {
        for (let p = 0; p < n; p++) {
          got[p] += rows[p][i];
          give(i + 1);
          got[p] -= rows[p][i];
        }
        return;
      }
      let w = 0;
      for (let p = 1; p < n; p++) if (worse(got[p], shares[p], got[w], shares[w])) w = p;
      if (best === null || worse(best[0], best[1], got[w], shares[w])) best = [got[w], shares[w]];
    };
    give(0);
    return best;
  };
  const shares = values.map((row) => search(Array(n).fill(row), Array(n).fill(1))[0]);
  return { shares, score: shares.includes(0) ? null : search(values, shares) };
}

test("confirms the published instances exactly", () => {
  for (const [name, shares, score] of [["goods-3", [40, 40, 40], [39, 40]], ["chores-3", [43, 43, 43], [44, 43]],
    ["goods-4", [21, 21, 21, 21], [20, 21]], ["chores-4", [90, 90, 90, 90], [31, 30]]]) {
    const { result } = measure(known(name), name.split("-")[0]);
    assert.deepEqual([result.shares, result.score], [shares, score], name);
  }
});

test("agrees with listing every division, on random instances", () => {
  let short = 0;
  for (const [n, m, rounds] of [[3, 7, 60], [4, 6, 30], [5, 5, 15], [6, 5, 5], [3, 3, 20], [3, 1, 2]]) {
    for (let round = 0; round < rounds; round++) {
      const kinds = Array.from({ length: 1 + pick(n) }, () => Array.from({ length: m }, () => pick(round % 2 ? 6 : 40)));
      const values = Array.from({ length: n }, () => kinds[pick(kinds.length)]);
      for (const items of ["goods", "chores"]) {
        const expected = enumerate(values, items);
        if (expected.score === null) { rejects(() => measure(values, items), "zero_share"); continue; }
        const { result, best_division: division, share_divisions: piles } = measure(values, items);
        assert.deepEqual(result.shares, expected.shares);
        assert.equal(result.score[0] * expected.score[1], expected.score[0] * result.score[1], JSON.stringify(values));
        if (result.score[0] < result.score[1]) short++;
        // The two divisions prove what they are said to prove.
        const worst = items === "goods" ? Math.min : Math.max;
        const everything = [...Array(m).keys()];
        assert.deepEqual(division.flat().sort((a, b) => a - b), everything);
        assert.equal(worst(...division.map((pile, i) => total(values[i], pile) / result.shares[i])),
          result.score[0] / result.score[1]);
        piles.forEach((own, i) => {
          assert.equal(own.length, n);
          assert.deepEqual(own.flat().sort((a, b) => a - b), everything);
          assert.equal(worst(...own.map((pile) => total(values[i], pile))), result.shares[i]);
        });
      }
    }
  }
  assert.ok(short > 0);
});

test("order, scale and worthless things do not change the score", () => {
  const base = known("goods-4");
  const score = (values) => measure(values, "goods").result.score;
  const perm = [4, 9, 0, 7, 2, 10, 5, 1, 8, 3, 6];
  assert.deepEqual(score([2, 0, 3, 1].map((p) => perm.map((i) => base[p][i]))), [20, 21]);
  assert.deepEqual(score(base.map((row, p) => row.map((x) => x * [7, 1000, 1, 13][p]))), [20, 21]);
  assert.deepEqual(score(base.map((row) => [...row, 0])), [20, 21]);
});

test("one changed value of a record is noticed", () => {
  const values = known("goods-3");
  for (let i = 0; i < 9; i++) {
    const changed = structuredClone(values);
    changed[0][i] += 5;
    const { result } = measure(changed, "goods");
    const expected = enumerate(changed, "goods");
    assert.equal(result.score[0] * expected.score[1], expected.score[0] * result.score[1]);
  }
});

test("people who agree, or all but one, never fall short", () => {
  const [a, , c] = known("goods-4");
  for (const values of [[a, a, a, a], [a, a, a, c], [c, c, c, a]]) {
    const [x, y] = measure(values, "goods").result.score;
    assert.ok(x >= y);
  }
});

test("verdicts compare exactly and ask for a real gain", () => {
  const goods = task({ baseline: [20, 21] });
  assert.equal(verdictOf(goods, [20, 21]), "no_gain");
  assert.equal(verdictOf(goods, [19, 20]), "improves");
  assert.equal(verdictOf(goods, [21, 20]), "no_gain");
  // 20/21 - 1/10000 = 199979/210000
  assert.equal(verdictOf(goods, [199979, 210000]), "improves");
  assert.equal(verdictOf(goods, [199980, 210000]), "no_gain");
  const chores = task({ items: "chores", baseline: [31, 30] });
  assert.equal(verdictOf(chores, [31, 30]), "no_gain");
  assert.equal(verdictOf(chores, [30, 31]), "no_gain");
  assert.equal(verdictOf(chores, [310030, 300000]), "improves");
  assert.equal(verdictOf(chores, [310029, 300000]), "no_gain");
  const warmup = task({ id: "warmup-x", baseline: [39, 40] });
  assert.equal(verdictOf(warmup, [39, 40]), "reached");
  assert.equal(verdictOf(warmup, [40, 41]), "no_gain");
});

test("rejects files of the wrong form or size", () => {
  const good = known("goods-3");
  assert.equal(check(good).verdict, "improves");
  const raw = (text) => () => verify(task(), Buffer.from(text));
  for (const text of ["", "{", "\"\xff"]) rejects(raw(text), "bad_json");
  rejects(() => verify(task(), Buffer.from([0x22, 0xff, 0x22])), "bad_json");
  for (const text of ["null", "[]", "{}", "{\"values\":1}", "{\"values\":[[1],[1],[1]],\"score\":[1,2]}", "{\"values\":[1,1,1]}",
    "{\"values\":[[1,2],[1],[1]]}"]) rejects(raw(text), "bad_shape");
  rejects(() => check([]), "bad_people");
  rejects(() => check(good.slice(1)), "bad_people");
  rejects(() => check(Array(7).fill([1])), "bad_people");
  rejects(() => check([...good, good[0]]), "wrong_people");
  rejects(() => check([[], [], []]), "bad_things");
  rejects(() => check(Array(3).fill(Array(19).fill(1))), "bad_things");
  for (const x of [-1, 0.5, "1", null, 2 ** 53]) rejects(() => check([[x, 1, 1], [1, 1, 1], [1, 1, 1]]), "bad_value");
  rejects(() => check([[MAX_TOTAL, 1, 1], [1, 1, 1], [1, 1, 1]]), "value_too_large");
  rejects(() => check([[1, 1, 0], [1, 1, 1], [1, 1, 1]]), "zero_share");
  rejects(() => verify(task(), Buffer.alloc(MAX_FILE_BYTES + 1, 32)), "too_large");
});

test("the largest values stay exact", () => {
  const scale = Math.floor(MAX_TOTAL / 121);
  const big = known("goods-3").map((row) => row.map((x) => x * scale));
  assert.deepEqual(measure(big, "goods").result.score, [39, 40]);
  // One unit more for one thing: the fraction no longer reduces, and is still compared exactly.
  big[1][0] += 1;
  const { result } = measure(big, "goods");
  const expected = enumerate(big, "goods").score.map(BigInt);
  assert.equal(BigInt(result.score[0]) * expected[1], expected[0] * BigInt(result.score[1]));
});

test("work is limited before it starts", () => {
  const start = Date.now();
  const rows = Array.from({ length: 6 }, (_, p) => Array.from({ length: 18 }, (_, i) => 1 + ((p + 2) * (i + 5)) % 23));
  rejects(() => measure(rows, "goods"), "too_much_work");
  assert.ok(Date.now() - start < 1000);
});

test("tasks are valid, and the published instances only tie with their start", () => {
  const files = readdirSync(DIR + "tasks");
  assert.equal(files.length, 5);
  for (const file of files) {
    const t = load(`tasks/${file}`);
    checkTask(t);
    assert.equal(`${t.id}.json`, file);
    const name = `known/${t.items}-${t.people}.json`;
    if (!existsSync(DIR + name)) continue;
    const out = verify(t, readFileSync(DIR + name));
    assert.deepEqual(out.result.score, t.baseline);
    assert.equal(out.verdict, t.id.startsWith("warmup-") ? "reached" : "no_gain");
  }
  for (const over of [{ people: 2 }, { items: "land" }, { baseline: [2, 4] }, { baseline: [5, 4] }, { baseline: [0, 1] },
    { items: "chores", baseline: [4, 5] }, { extra: 1 }, { source: "http://example.org" }]) {
    assert.throws(() => checkTask(task(over)), TypeError);
  }
  // With a cause.json, seed_hutter.mjs would read these tasks as compression tasks.
  assert.equal(existsSync(DIR + "cause.json"), false);
});

test("the hash is the same everywhere", () => {
  // The text is built here, so that line endings of a checkout do not matter.
  assert.equal(verify(load("tasks/mms-4-goods.json"), bytes(known("goods-4"))).state_hash, "1e1d2efef94869b9f3ef623c1c583ad7d924a0ba8187f5568aa30ac140366ed0");
});

test("command line: verdicts and exit codes", () => {
  const run = (...args) => spawnSync(process.execPath, [`${DIR}verify.mjs`, ...args], { encoding: "utf8" });
  const four = `${DIR}known/goods-4.json`;
  const cases = [
    [["--task", `${DIR}tasks/warmup-mms-3-goods.json`, "--instance", `${DIR}known/goods-3.json`], 0, "reached"],
    [["--task", `${DIR}tasks/mms-4-goods.json`, "--instance", four], 1, "no_gain"],
    [["--items", "goods", "--instance", four], 0, "valid"],
    [["--task", `${DIR}tasks/mms-5-goods.json`, "--instance", four], 1, "rejected"],
  ];
  for (const [args, status, verdict] of cases) {
    const out = run(...args);
    assert.equal(out.status, status);
    assert.equal(JSON.parse(out.stdout).verdict, verdict);
  }
  assert.equal(run("--instance", four).status, 2);
  assert.equal(run("--items", "land", "--instance", four).status, 2);
});
