// Candidate problems: the exact checks, the pictured answers, the page and the command line.
// node --test tests/test_candidates.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AS_OF, BEST, CHECKS, cell, circles, hadamard, life, lines, parseRle, primes, sorting, step } from "../worker/public/candidates/check.js";
import { EXAMPLES, HUNDRED, POINTS, STARTS, THIRTEEN, paley } from "../worker/public/candidates/examples.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(file(path), "utf8");
const flip = (row, i) => row.slice(0, i) + (row[i] === "+" ? "-" : "+") + row.slice(i + 1);

test("hadamard: exact score, compared with plain multiplication", () => {
  for (const q of [3, 7, 11, 19, 23, 31, 83]) assert.equal(hadamard({ rows: paley(q) }).score, 0, q);
  const rows = paley(43);
  rows[5] = flip(rows[5], 9); rows[20] = flip(rows[20], 33); rows[21] = flip(rows[21], 31);
  let score = 0;
  for (let a = 0; a < 44; a++) for (let b = 0; b < a; b++) score += [...rows[a]].reduce((s, x, k) => s + (x === rows[b][k] ? 1 : -1), 0) ** 2;
  assert.ok(score > 0);
  assert.equal(hadamard({ rows }).score, score);
  assert.equal(hadamard({ rows }).solved, false);
  assert.throws(() => hadamard({ rows: ["++", "+"] }), /2 signs/);
  assert.throws(() => hadamard({ rows: ["+0", "++"] }), /signs/);
  assert.throws(() => hadamard({ rows: [] }), /rows/);
  assert.throws(() => hadamard({}), /list/);
});

test("hadamard: the start of order 3452 has the stated score", () => {
  const r = hadamard(STARTS.hadamard());
  assert.deepEqual([r.order, r.score, r.worst, r.record], [BEST.hadamard.order, BEST.hadamard.start, 4, false]);
});

test("life: known ships, and patterns that are none", () => {
  assert.deepEqual(life({ rle: "bo$2bo$3o!" }), { period: 4, dx: 1, dy: 1, slope: 1, cells: 5, record: false }); // glider
  assert.deepEqual(life({ rle: "bo2bo$o$o3bo$4o!" }), { period: 4, dx: -2, dy: 0, slope: null, cells: 9, record: false }); // lightweight spaceship
  const loafer = life({ rle: "x = 9, y = 9, rule = B3/S23\nb2o2bob2o$o2bo2b2o$bobo$2bo$8bo$6b3o$5bo$6bo$7b2o!" });
  assert.deepEqual([loafer.period, loafer.dx, loafer.dy], [7, -1, 0]);
  assert.throws(() => life({ rle: "3o!" }), /stays where it is/);
  assert.throws(() => life({ rle: "o!" }), /dies/);
  assert.throws(() => life({ rle: "" }), /empty/);
  assert.throws(() => life({ rle: "3x!" }), /RLE/);
  assert.throws(() => life({ rle: "999999999o!" }), /wide/);
  assert.throws(() => life({ rle: "b2o$2o$bo!" }, 1e5), /not back/); // R-pentomino
  assert.deepEqual([...step(parseRle("3o!"))].sort(), [cell(1, -1), cell(1, 0), cell(1, 1)].sort());
});

test("primes: every dot has to be covered, and 15 lines are valid for 100", () => {
  assert.deepEqual(primes(10), [2, 3, 5, 7, 11, 13, 17, 19, 23, 29]);
  assert.equal(lines({ n: 100, lines: HUNDRED }).lines, 15);
  for (let i = 0; i < HUNDRED.length; i++) assert.throws(() => lines({ n: 100, lines: HUNDRED.toSpliced(i, 1) }), /no line passes/);
  assert.throws(() => lines({ n: 3, lines: [[1, 1]] }), /two different/);
  assert.throws(() => lines({ n: 3, lines: [[1, 4]] }), /two different/);
  assert.throws(() => lines({ n: 1e9, lines: [] }), /20,000/);
  const start = lines(STARTS.primes());
  assert.deepEqual([start.n, start.lines, start.record], [BEST.primes.n, BEST.primes.start, false]);
  assert.ok(start.lines >= BEST.primes.lines);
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
  const says = (n, comparators) => { try { return sorting({ n, comparators }).inputs === 2 ** n; } catch (err) { assert.match(err.message, /unsorted/); return false; } };
  const bubble = (n) => Array.from({ length: n }, (_, k) => Array.from({ length: n - 1 - k }, (_, i) => [i, i + 1])).flat();
  for (let n = 2; n <= 8; n++) {
    assert.ok(says(n, bubble(n)), n);
    for (let k = 0; k < bubble(n).length; k++) assert.equal(says(n, bubble(n).toSpliced(k, 1)), plain(n, bubble(n).toSpliced(k, 1)), `${n} ${k}`);
  }
  const best = THIRTEEN.flat(), r = sorting({ n: 13, comparators: best });
  assert.deepEqual([r.size, r.depth, r.record], [BEST.sorting[13][0], 10, false]);
  for (let k = 0; k < best.length; k++) assert.equal(says(13, best.toSpliced(k, 1)), false, k);
  assert.ok(says(20, bubble(20)));
  assert.throws(() => sorting({ n: 3, comparators: [[1, 0]] }), /i < j/);
  assert.throws(() => sorting({ n: 21, comparators: [] }), /2 to 20/);
});

test("circles: the radius is rounded down and a tie is no record", () => {
  assert.equal(circles({ points: [[0, 0], [1e15, 0], [0, 1e15], [1e15, 1e15]] }).radius, 0.25e15);
  const r = circles({ points: POINTS });
  assert.equal(r.n, 37);
  assert.ok(r.radius < BEST.circles[37] * 1000 && r.radius > BEST.circles[37] * 998 && !r.record);
  // 36 on a grid is the proven best, 1/12, and not on the list
  const grid = (k) => Array.from({ length: k * k }, (_, i) => [Math.floor((i % k) * 1e15 / (k - 1)), Math.floor(Math.floor(i / k) * 1e15 / (k - 1))]);
  assert.ok(Math.abs(circles({ points: grid(6) }).radius - 1e15 / 12) < 3);
  assert.equal(circles({ points: grid(6) }).record, false);
  assert.ok(circles({ points: grid(7) }).radius < BEST.circles[49] * 1000);
  assert.throws(() => circles({ points: [[1, 1], [1, 1]] }), /same/);
  assert.throws(() => circles({ points: [[0.5, 1], [1, 1]] }), /whole/);
  assert.throws(() => circles({ points: [[-1, 1], [1, 1]] }), /whole/);
});

test("the page and the guide state the numbers that the checks compare with", () => {
  const html = read("worker/public/candidates.html"), app = read("worker/public/candidates/app.js"), guide = read("worker/public/candidates/join.txt");
  const ids = new Set([...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1])), n = (x) => x.toLocaleString("en-US");
  for (const key of Object.keys(CHECKS)) for (const part of ["", "-plate", "-checked"]) assert.ok(ids.has(key + part), key + part);
  for (const [, id] of app.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.has(id), id);
  assert.match(html, /cannot send entries/);
  assert.match(guide, /take no entries yet/);
  const date = new Date(AS_OF).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  for (const text of [html, guide]) for (const wanted of [date, n(BEST.life.cells), `${BEST.primes.start} lines`, String(BEST.primes.lines), n(BEST.primes.proven),
    "45", `0.0${BEST.circles[37]}`]) assert.ok(text.includes(wanted), wanted);
  assert.ok(html.includes(`order ${BEST.hadamard.order}`) && html.includes(n(BEST.hadamard.order * (BEST.hadamard.order - 1) / 2)));
  assert.ok(guide.includes(n(BEST.hadamard.order)) && guide.includes(n(BEST.hadamard.start)));
  const flat = guide.replace(/\s+/g, " ");
  for (const [wires, [size]] of Object.entries(BEST.sorting)) assert.match(flat, new RegExp(`${size} for ${wires}\\b`));
});

test("the command line prints and checks, and refuses nonsense", () => {
  const cli = (...args) => spawnSync(process.execPath, [file("cli/candidates.mjs"), ...args], { encoding: "utf8" });
  const dir = mkdtempSync(join(tmpdir(), "candidates-")), path = join(dir, "a.json");
  try {
    assert.match(cli("list").stdout, new RegExp(AS_OF));
    for (const key of Object.keys(EXAMPLES)) {
      writeFileSync(path, cli("example", key).stdout);
      const r = JSON.parse(cli("check", key, path).stdout);
      assert.ok(r.valid && r.problem === key && !r.record, key);
    }
    writeFileSync(path, `\ufeff${cli("example", "life").stdout}`, "utf16le");
    assert.match(cli("check", "life", path).stdout, /"valid": true/);
    writeFileSync(path, "{");
    for (const args of [["check", "life", path], ["check", "life", join(dir, "none")], ["check", "life"], ["check", "constructor", path], ["x"], []]) {
      const r = cli(...args);
      assert.equal(r.status, 1, args.join(" "));
      assert.ok(r.stderr && !/ {4}at /.test(r.stderr), r.stderr);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
