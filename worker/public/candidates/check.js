// Exact checks for the candidate problems. The page, the command line and the tests import this file.
// Every check takes parsed JSON, uses whole numbers only, throws on an invalid answer and returns
// what the answer reaches. `record` is true only if it beats the published number in BEST.

// What was published when this list was made; the page names the sources.
export const AS_OF = "2026-12-23";
export const BEST = {
  hadamard: { order: 3452, start: 23805008 }, // the smallest order without a known matrix, and the score of trimmed() in examples.js
  primes: { proven: 1814, lines: 229, n: 2000, start: 257 },
  // proven: the fewest lines are known up to here. start: greedy() for the first n primes
  // wires: [fewest comparators, proven lower bound]
  sorting: { 13: [45, 43], 14: [51, 47], 15: [56, 51], 16: [60, 55], 17: [71, 60], 18: [77, 65], 19: [85, 70], 20: [91, 75] },
  // circles: radius in the unit square, in units of 10^-12, rounded
  circles: { 34: 85270344351, 35: 84290712122, 37: 82089766429, 38: 81709776125, 39: 81367527047, 40: 79186752517, 49: 71692681704, 50: 71377103865 },
  // Prizes that other people offer, in euros; Nullcline holds and pays none of them.
  // magic: Christian Boyer's enigmas still open on multimagie.com/English/Enigmas.htm
  magic: { open: 7, euros: 6000 },
  // krenn: Mario Krenn and Dominik Leitner, mariokrenn.wordpress.com/graph-theory-question. Smallest open case: n vertices, d colours.
  krenn: { euros: 3000, n: 6, d: 3 },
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

const big = (x, what) => {
  if (Number.isSafeInteger(x)) return BigInt(x);
  if (typeof x === "string" && /^-?\d{1,80}$/.test(x)) return BigInt(x);
  return fail(`${what} must be a whole number, or one of up to 80 digits in quotes`);
};
function iroot(x, k) { // the whole part of the k-th root of x >= 0
  if (x < 2n) return x;
  let r = 1n << BigInt(Math.ceil(x.toString(2).length / k) + 1);
  for (;;) { const s = ((BigInt(k) - 1n) * r + x / r ** BigInt(k - 1)) / BigInt(k); if (s >= r) return r; r = s; }
}
const isPower = (x, k) => iroot(x, k) ** BigInt(k) === x;

// Andrew Bremner's square: the only known 3 by 3 magic square with seven square entries.
export const BREMNER = [[139129, 83521, 319225], [360721, 180625, 529], [42025, 277729, 222121]];
// Christian Boyer's open enigmas: the order, the prize in euros, which numbers and which lines.
export const ENIGMAS = {
  1: { n: 3, euros: 1000, squares: 7, lines: "magic" },
  2: { n: 5, euros: 1000, powers: [1, 2], lines: "magic" },
  3: { n: 3, euros: 1000, cubes: true, lines: "semi" },
  4: { n: 4, euros: 1000, cubes: true, lines: "magic" },
  "4a": { n: 5, euros: 500, cubes: true, lines: "magic" },
  6: { n: 5, euros: 1000, product: true, lines: "magic" },
  "6a": { n: 6, euros: 500, product: true, lines: "magic" },
};
const turns = (s) => { // the eight squares that rotating and mirroring s gives
  const all = [];
  for (let t = s, k = 0; k < 4; k++, t = t[0].map((_, j) => t.map((row) => row[j]).reverse())) all.push(t, t.map((row) => [...row].reverse()));
  return all;
};

// {enigma: "4", rows: [[a, b, ...], ...]}: distinct positive whole numbers. "lines" counts the lines (rows,
// columns and, unless semi-magic, the two diagonals) that have the sum, and the product or the sum of squares
// if the enigma asks, that most of them have. "solved" means it answers the enigma, which Boyer alone decides.
export function magic({ enigma, rows }) {
  const e = Object.hasOwn(ENIGMAS, String(enigma)) ? ENIGMAS[enigma] : fail(`"enigma" must be one of ${Object.keys(ENIGMAS).join(", ")}`);
  const n = e.n, at = list(rows, "rows").map((row, i) => (list(row, "rows").length === n ? row.map((x) => big(x, `row ${i + 1}`)) : fail(`enigma ${enigma} needs ${n} numbers in a row`)));
  if (at.length !== n) fail(`enigma ${enigma} needs ${n} rows`);
  const flat = at.flat();
  if (flat.some((x) => x < 1n)) fail("every number must be positive");
  if (new Set(flat).size !== flat.length) fail("the numbers must be distinct");
  if (e.cubes && !flat.every((x) => isPower(x, 3))) fail("every number must be a cube");
  const squares = flat.filter((x) => isPower(x, 2)).length;
  const cells = [...at.map((_, i) => at[i].map((_, j) => [i, j])), ...at.map((_, j) => at.map((_, i) => [i, j]))];
  if (e.lines === "magic") cells.push(at.map((_, i) => [i, i]), at.map((_, i) => [i, n - 1 - i]));
  const keys = cells.map((line) => {
    const v = line.map(([i, j]) => at[i][j]), parts = (e.powers ?? [1]).map((p) => v.reduce((s, x) => s + x ** BigInt(p), 0n));
    if (e.product) parts.push(v.reduce((s, x) => s * x, 1n));
    return parts.join(",");
  });
  const count = new Map();
  for (const k of keys) count.set(k, (count.get(k) ?? 0) + 1);
  const agree = Math.max(...count.values()), known = n === 3 && turns(BREMNER).some((t) => {
    const a = t.flat().map(BigInt); // the same up to a factor
    return flat.every((x, i) => x * a[0] === a[i] * flat[0]);
  });
  const solved = agree === keys.length && squares >= (e.squares ?? 0) && !known;
  return { enigma: String(enigma), n, lines: agree, of: keys.length, squares, known, euros: e.euros, solved, record: solved };
}

// Polynomials with whole coefficients, lowest first, as BigInt arrays. "field" is a monic f, and a weight
// stands for its value at a root of f: [0, 1] (f = x) gives whole numbers, [1, 0, 1] gives Gaussian integers.
const trim = (a) => { let k = a.length; while (k && a[k - 1] === 0n) k--; return a.slice(0, k); };
function times(a, b, f) {
  const D = f.length - 1, p = Array(a.length + b.length).fill(0n);
  a.forEach((x, i) => { if (x) b.forEach((y, j) => { p[i + j] += x * y; }); });
  for (let k = p.length - 1; k >= D; k--) if (p[k]) { const c = p[k]; for (let i = 0; i <= D; i++) p[k - D + i] -= c * f[i]; }
  return p.slice(0, D).concat(Array(Math.max(0, D - p.length)).fill(0n));
}
function coprime(a, f) { // no common root, by pseudo-remainders over the rationals
  let x = trim(f), y = trim(a);
  const content = (p) => p.reduce((g, c) => { let u = c < 0n ? -c : c, v = g; while (v) [u, v] = [v, u % v]; return u; }, 0n);
  while (y.length > 1) {
    let r = x.slice();
    const dy = y.length - 1, ly = y[dy];
    while (r.length > dy) {
      const dr = r.length - 1, lr = r[dr];
      r = r.map((c) => c * ly);
      for (let i = 0; i <= dy; i++) r[dr - dy + i] -= lr * y[i];
      r = trim(r);
    }
    if (!r.length) return false;
    const g = content(r);
    [x, y] = [y, r.map((c) => c / g)];
  }
  return y.length === 1;
}

// {n, field, edges: [[u, v, colour at u, colour at v, weight], ...]}. A weight is a whole number or a list of
// coefficients in the field. Every perfect matching gives each vertex the colour of its edge there; the
// weights of the matchings that give one colouring add up. "leaks" counts colourings that are not one colour
// and do not add up to exactly 0, "d" the one-colour colourings whose sum is not 0 at any root of f.
// With no leaks the graph makes a GHZ state of dimension d. Krenn's conjecture: never d >= 3 from n >= 6.
export function krenn({ n, field = [0, 1], edges }) {
  if (!whole(n, 2, 8) || n % 2) fail('"n" must be 2, 4, 6 or 8');
  const f = list(field, "field").map((c) => big(c, "a coefficient of the field")), D = f.length - 1;
  if (!whole(D, 1, 12) || f[D] !== 1n) fail('"field" lists 2 to 13 coefficients, lowest first, and the last one is 1');
  if (!whole(list(edges, "edges").length, 1, 400)) fail("1 to 400 edges");
  let k = 0;
  const near = Array.from({ length: n }, () => []);
  for (const edge of edges) {
    const [u, v, cu, cv, w] = list(edge, "edges");
    if (edge.length !== 5 || !whole(u, 0, n - 1) || !whole(v, 0, n - 1) || u === v) fail(`an edge is [u, v, colour, colour, weight] with two vertices from 0 to ${n - 1}`);
    if (!whole(cu, 0, 5) || !whole(cv, 0, 5)) fail("colours are 0 to 5");
    const c = Array.isArray(w) ? w : [w];
    if (!whole(c.length, 1, D)) fail(`a weight has 1 to ${D} coefficients`);
    const weight = times(c.map((x) => big(x, "a weight")), [1n], f);
    k = Math.max(k, cu + 1, cv + 1);
    near[u].push([v, cu, cv, weight]);
    near[v].push([u, cv, cu, weight]);
  }
  const place = Array.from({ length: n }, (_, v) => Math.max(k, 2) ** v), memo = new Map();
  const sums = (mask) => { // colourings of the vertices in mask, as numbers in base k, and their sums
    if (!mask) return new Map([[0, times([1n], [1n], f)]]);
    if (memo.has(mask)) return memo.get(mask);
    const i = 31 - Math.clz32(mask & -mask), out = new Map();
    for (const [j, ci, cj, w] of near[i]) {
      if (!(mask >> j & 1)) continue;
      for (const [key, s] of sums(mask & ~(1 << i) & ~(1 << j))) {
        const to = key + ci * place[i] + cj * place[j], p = times(s, w, f), old = out.get(to);
        out.set(to, old ? old.map((x, m) => x + p[m]) : p);
      }
    }
    memo.set(mask, out);
    return out;
  };
  const all = sums((1 << n) - 1), one = new Set(Array.from({ length: k }, (_, c) => c * place.reduce((s, x) => s + x, 0)));
  let leaks = 0, d = 0;
  for (const [key, s] of all) {
    if (one.has(key)) { if (coprime(s, f)) d++; } else if (s.some((x) => x)) leaks++;
  }
  const ghz = leaks === 0;
  return { n, colours: k, colourings: all.size, leaks, d, ghz, record: ghz && ((n >= 6 && d >= 3) || (n === 4 && d >= 4)) };
}

export const CHECKS = { hadamard, primes: lines, sorting, circles, magic, krenn };
