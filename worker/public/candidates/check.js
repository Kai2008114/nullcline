// Exact checks for the candidate problems. The page, the command line and the tests import this file.
// Every check takes parsed JSON, uses whole numbers only, throws on an invalid answer and returns
// what the answer reaches. `record` is true only if it beats the published number in BEST.

// What was published when this list was made; the page names the sources.
export const AS_OF = "2026-12-23";
export const BEST = {
  hadamard: { order: 3452, start: 23805008 }, // the smallest order without a known matrix, and the score of trimmed() in examples.js
  life: { slope: 3, cells: 1414 },
  primes: { proven: 1814, lines: 229, n: 2000, start: 257 },
  // proven: the fewest lines are known up to here. start: greedy() for the first n primes
  // wires: [fewest comparators, proven lower bound]
  sorting: { 13: [45, 43], 14: [51, 47], 15: [56, 51], 16: [60, 55], 17: [71, 60], 18: [77, 65], 19: [85, 70], 20: [91, 75] },
  // circles: radius in the unit square, in units of 10^-12, rounded
  circles: { 34: 85270344351, 35: 84290712122, 37: 82089766429, 38: 81709776125, 39: 81367527047, 40: 79186752517, 49: 71692681704, 50: 71377103865 },
};

const fail = (text) => { throw new Error(text); };
const whole = (x, low, high) => Number.isSafeInteger(x) && x >= low && x <= high;
const list = (x, what) => (Array.isArray(x) ? x : fail(`"${what}" must be a list`));

function ones(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

// {rows: ["+-+-", ...]}. Score: the sum of the squared products of all pairs of rows; 0 is a Hadamard matrix.
export function hadamard({ rows }) {
  const n = list(rows, "rows").length, words = Math.ceil(n / 32);
  if (!whole(n, 1, 4000)) fail("the matrix needs 1 to 4,000 rows");
  const bits = new Uint32Array(n * words);
  rows.forEach((row, i) => {
    if (typeof row !== "string" || row.length !== n || /[^+-]/.test(row)) fail(`row ${i + 1} must be ${n} signs, + or -`);
    for (let j = 0; j < n; j++) if (row[j] === "-") bits[i * words + (j >> 5)] |= 1 << (j & 31);
  });
  let score = 0, worst = 0;
  for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) {
    let differ = 0;
    for (let k = 0; k < words; k++) differ += ones(bits[a * words + k] ^ bits[b * words + k]);
    const product = Math.abs(n - 2 * differ);
    score += product * product;
    if (product > worst) worst = product;
  }
  return { order: n, pairs: n * (n - 1) / 2, score, worst, solved: score === 0, record: score === 0 && n === BEST.hadamard.order };
}

// Conway's Game of Life on an unlimited plane. A cell is one number, so that a Set can hold it.
const SIDE = 2 ** 25, HALF = 2 ** 24;
export const cell = (x, y) => (y + HALF) * SIDE + x + HALF;
export const place = (c) => [c % SIDE - HALF, Math.floor(c / SIDE) - HALF];
const AROUND = [-SIDE - 1, -SIDE, -SIDE + 1, -1, 1, SIDE - 1, SIDE, SIDE + 1];

export function parseRle(text) {
  const cells = new Set(), body = String(text).split("\n").filter((l) => !/^\s*(#|x\s*=)/.test(l)).join("").replace(/\s/g, "");
  if (!/^(\d*[bo$])*!?$/.test(body)) fail("the pattern is not RLE for a two-state rule");
  let x = 0, y = 0;
  for (const [, count, what] of body.matchAll(/(\d*)([bo$])/g)) {
    const n = Number(count || 1);
    if (n > 100000) fail("the pattern is too wide");
    if (what === "$") { y += n; x = 0; } else if (what === "b") x += n;
    else for (let i = 0; i < n; i++) cells.add(cell(x++, y));
    if (cells.size > 20000 || x > 100000 || y > 100000) fail("the pattern is too large: 20,000 cells and 100,000 a side at most");
  }
  return cells;
}

export function step(cells) {
  const near = new Map(), next = new Set();
  for (const c of cells) for (const d of AROUND) near.set(c + d, (near.get(c + d) || 0) + 1);
  for (const [c, n] of near) if (n === 3 || (n === 2 && cells.has(c))) next.add(c);
  return next;
}

function corner(cells) {
  let left = Infinity, top = Infinity;
  for (const c of cells) { const [x, y] = place(c); if (x < left) left = x; if (y < top) top = y; }
  return [left, top];
}

// {rle}. Runs the pattern until its first shape is back somewhere else. The size is its smallest one on the way.
export function life({ rle }, budget = 3e7) {
  const first = parseRle(rle);
  if (!first.size) fail("the pattern is empty");
  const [left, top] = corner(first);
  let now = first, cells = first.size;
  for (let period = 1, work = 0; ; period++) {
    now = step(now);
    if (!now.size) fail(`the pattern dies in generation ${period}`);
    if ((work += now.size) > budget) fail(`the shape is not back after ${period} generations, where this check stops`);
    if (now.size === first.size) {
      const [x, y] = corner(now), dx = x - left, dy = y - top, shift = dy * SIDE + dx;
      if ([...first].every((c) => now.has(c + shift))) {
        if (!dx && !dy) fail(`the pattern repeats every ${period} generations but stays where it is`);
        const far = Math.max(Math.abs(dx), Math.abs(dy)), short = Math.min(Math.abs(dx), Math.abs(dy));
        const slope = short ? far / short : null; // null: straight along a row or column
        return { period, dx, dy, slope, cells, record: far === BEST.life.slope * short && cells < BEST.life.cells };
      }
    }
    cells = Math.min(cells, now.size);
  }
}

export function primes(count) {
  const found = [];
  for (let n = 2; found.length < count; n++) {
    let prime = true;
    for (const p of found) { if (p * p > n) break; if (n % p === 0) { prime = false; break; } }
    if (prime) found.push(n);
  }
  return found;
}

// {n, lines: [[i, j], ...]}: line through the i-th and the j-th prime, as the points (i, p_i) and (j, p_j).
export function lines({ n, lines: given }) {
  if (!whole(n, 2, 20000)) fail('"n" must be 2 to 20,000');
  if (list(given, "lines").length > n) fail("more lines than points");
  const p = primes(n), covered = new Uint8Array(n);
  for (const line of given) {
    const [i, j] = list(line, "lines");
    if (line.length !== 2 || !whole(i, 1, n) || !whole(j, 1, n) || i === j) fail(`a line needs two different numbers from 1 to ${n}`);
    const dx = j - i, dy = p[j - 1] - p[i - 1];
    for (let k = 1; k <= n; k++) if (dx * (p[k - 1] - p[i - 1]) === dy * (k - i)) covered[k - 1] = 1;
  }
  const missed = covered.indexOf(0);
  if (missed >= 0) fail(`no line passes through prime ${missed + 1}, which is ${p[missed]}`);
  return { n, lines: given.length, record: n === BEST.primes.n && given.length < BEST.primes.start };
}

// {n, comparators: [[i, j], ...]}, wires 0 to n - 1, smaller value to i. By the 0-1 principle a network
// sorts everything if it sorts all 2^n rows of zeros and ones; 32 of them go through at a time.
export function sorting({ n, comparators }) {
  if (!whole(n, 2, 20)) fail('"n" must be 2 to 20');
  if (list(comparators, "comparators").length > 400) fail("more than 400 comparators");
  const words = Math.max(1, 2 ** (n - 5)), used = n < 5 ? 2 ** 2 ** n - 1 : 0xffffffff;
  const LOW = [0xaaaaaaaa, 0xcccccccc, 0xf0f0f0f0, 0xff00ff00, 0xffff0000];
  const wires = Array.from({ length: n }, (_, i) => Uint32Array.from({ length: words }, (_, w) => (i < 5 ? LOW[i] : (w >>> (i - 5)) & 1 ? 0xffffffff : 0)));
  const ready = Array(n).fill(0);
  for (const pair of comparators) {
    const [i, j] = list(pair, "comparators");
    if (pair.length !== 2 || !whole(i, 0, n - 1) || !whole(j, 0, n - 1) || i >= j) fail(`a comparator needs two wires i < j from 0 to ${n - 1}`);
    ready[i] = ready[j] = Math.max(ready[i], ready[j]) + 1;
    const a = wires[i], b = wires[j];
    for (let w = 0; w < words; w++) { const low = a[w] & b[w]; b[w] |= a[w]; a[w] = low; }
  }
  for (let i = 0; i + 1 < n; i++) for (let w = 0; w < words; w++) {
    if (wires[i][w] & ~wires[i + 1][w] & used) fail("the network leaves some input unsorted");
  }
  const size = comparators.length;
  return { n, inputs: 2 ** n, size, depth: Math.max(...ready), record: size < (BEST.sorting[n]?.[0] ?? 0) };
}

const UNIT = 10n ** 15n;
function root(x) { // whole part of the square root
  if (x < 2n) return x;
  let r = BigInt(Math.floor(Math.sqrt(Number(x)))) + 2n;
  for (;;) { const s = (r + x / r) / 2n; if (s >= r) return r; r = s; }
}

// {points: [[x, y], ...]}, whole numbers from 0 to 10^15. Points at least m apart in the unit square are
// the same as circles of radius m / (2 + 2m) in it. The radius returned is rounded down, in units of 10^-15.
export function circles({ points }) {
  const n = list(points, "points").length;
  if (!whole(n, 2, 200)) fail("2 to 200 points");
  const at = points.map((p) => {
    if (list(p, "points").length !== 2 || !p.every((v) => whole(v, 0, 1e15))) fail("a point is two whole numbers from 0 to 10^15");
    return p.map(BigInt);
  });
  let least = null;
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
    const dx = at[i][0] - at[j][0], dy = at[i][1] - at[j][1], d = dx * dx + dy * dy;
    if (least === null || d < least) least = d;
  }
  if (!least) fail("two points are the same");
  const m = root(least), radius = m * UNIT / (2n * (UNIT + m)), best = BEST.circles[n];
  // The published radius is rounded, so a new one has to be clear of the last digit.
  return { n, distance: Number(m), radius: Number(radius), record: best !== undefined && radius > BigInt(best + 1) * 1000n };
}

export const CHECKS = { hadamard, life, primes: lines, sorting, circles };
