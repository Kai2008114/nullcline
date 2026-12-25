// Exact checks for records that other people's tables keep: sorting networks, covering designs and
// kissing configurations. The verifier, the page, the search script and the tests import this file.
// Whole numbers only, no clock and no random numbers, so every computer gives the same answer.
// Changing what a check accepts or counts needs a new VERSION, in causes/bestknown/verify.mjs and
// worker/src/bestknown.js too.

export const VERSION = "bestknown/1";

export class Invalid extends Error {
  constructor(code, text) {
    super(text ?? code);
    this.code = code; // lower case letters and _, as the Desk stores it
  }
}

const whole = (x, low, high) => Number.isSafeInteger(x) && x >= low && x <= high;
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const list = (x, what) => (Array.isArray(x) ? x : (() => { throw new Invalid("bad_format", `"${what}" must be a list`); })());

// ---------------------------------------------------------------------------
// Sorting networks. {"comparators": [[i, j], ...]}: wires 0 to n - 1, i < j, the smaller value goes to i.
// By the 0-1 principle a network sorts everything if it sorts all 2^n rows of zeros and ones;
// 32 of them go through at a time. The score is the number of comparators.

export const MAX_WIRES = 22;
export const MAX_COMPARATORS = 1000;

function sorting([n], answer) {
  const comparators = list(answer.comparators, "comparators");
  if (comparators.length > MAX_COMPARATORS) throw new Invalid("too_many", `more than ${MAX_COMPARATORS} comparators`);
  const words = Math.max(1, 2 ** (n - 5)), used = n < 5 ? 2 ** 2 ** n - 1 : 0xffffffff;
  const LOW = [0xaaaaaaaa, 0xcccccccc, 0xf0f0f0f0, 0xff00ff00, 0xffff0000];
  const wires = Array.from({ length: n }, (_, i) => Uint32Array.from({ length: words }, (_, w) => (i < 5 ? LOW[i] : (w >>> (i - 5)) & 1 ? 0xffffffff : 0)));
  const ready = new Array(n).fill(0);
  for (const pair of comparators) {
    if (!Array.isArray(pair) || pair.length !== 2 || !whole(pair[0], 0, n - 1) || !whole(pair[1], 0, n - 1) || pair[0] >= pair[1]) {
      throw new Invalid("bad_comparator", `a comparator is two wires i < j from 0 to ${n - 1}`);
    }
    const [i, j] = pair, a = wires[i], b = wires[j];
    ready[i] = ready[j] = Math.max(ready[i], ready[j]) + 1;
    for (let w = 0; w < words; w++) { const low = a[w] & b[w]; b[w] |= a[w]; a[w] = low; }
  }
  for (let i = 0; i + 1 < n; i++) for (let w = 0; w < words; w++) {
    if (wires[i][w] & ~wires[i + 1][w] & used) throw new Invalid("unsorted", "the network leaves some input unsorted");
  }
  return { score: comparators.length, depth: Math.max(0, ...ready) };
}

// ---------------------------------------------------------------------------
// Covering designs. {"blocks": [[a, b, ...], ...]}: blocks of k different points from 1 to v, such
// that every set of t points lies in at least one block. The score is the number of blocks.

export const MAX_SUBSETS = 20_000_000; // sets of t points, one byte each
export const MAX_BLOCKS = 200_000;
export const MAX_BLOCK_WORK = 100_000_000; // blocks times the sets of t points in one block

export function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) c = c * (n - i + 1) / i; // exact: every step is a whole number below 2^53 here
  return c;
}

// Schönheim's lower bound for the number of blocks, which no covering can beat.
export function schonheim(v, k, t) {
  let bound = 1;
  for (let i = t - 1; i >= 0; i--) bound = Math.ceil((v - i) * bound / (k - i));
  return bound;
}

function covering([v, k, t], answer) {
  const blocks = list(answer.blocks, "blocks");
  if (blocks.length > MAX_BLOCKS) throw new Invalid("too_many", `more than ${MAX_BLOCKS} blocks`);
  if (blocks.length * choose(k, t) > MAX_BLOCK_WORK) throw new Invalid("too_many", "too many blocks to check");
  // C[i][c] = choose(c, i + 1): a set c_1 < ... < c_t of points from 0 has the number sum of choose(c_i, i).
  const C = Array.from({ length: t }, (_, i) => Float64Array.from({ length: v }, (_, c) => choose(c, i + 1)));
  const covered = new Uint8Array(choose(v, t));
  const points = new Int32Array(k), at = new Int32Array(t), sum = new Float64Array(t + 1);
  const seen = new Uint8Array(v);
  for (const block of blocks) {
    if (!Array.isArray(block) || block.length !== k) throw new Invalid("bad_block", `a block is ${k} points`);
    seen.fill(0);
    for (const p of block) {
      if (!whole(p, 1, v) || seen[p - 1]) throw new Invalid("bad_block", `a block is ${k} different points from 1 to ${v}`);
      seen[p - 1] = 1;
    }
    for (let p = 0, m = 0; p < v; p++) if (seen[p]) points[m++] = p; // in rising order
    // Every set of t points of the block, in the order of an odometer.
    let depth = 0;
    at[0] = 0;
    while (depth >= 0) {
      if (at[depth] > k - t + depth) { depth--; if (depth >= 0) at[depth]++; continue; }
      sum[depth + 1] = sum[depth] + C[depth][points[at[depth]]];
      if (depth === t - 1) { covered[sum[t]] = 1; at[depth]++; } else { at[depth + 1] = at[depth] + 1; depth++; }
    }
  }
  let missing = 0, first = -1;
  for (let i = 0; i < covered.length; i++) if (!covered[i]) { missing++; if (first < 0) first = i; }
  if (missing) {
    const set = [];
    for (let i = t - 1, rest = first; i >= 0; i--) { // the set with that number
      let c = i;
      while (c + 1 < v && C[i][c + 1] <= rest) c++;
      set.unshift(c + 1);
      rest -= C[i][c];
    }
    const err = new Invalid("uncovered", `${missing} sets of ${t} points are in no block, such as ${set.join(" ")}`);
    err.missing = missing;
    throw err;
  }
  return { score: blocks.length };
}

// ---------------------------------------------------------------------------
// Kissing configurations. {"points": [[x_1, ..., x_d], ...]}: whole numbers, or digit strings for long
// ones. If no two points are closer to each other than the farthest point is from the origin, then
// spheres that touch the unit sphere in the directions of the points do not overlap: two directions
// less than 60 degrees apart would have points closer than the longer of the two. So the score, the
// number of points, is a lower bound on the kissing number of that dimension, without rounding.

export const MAX_POINTS = 3000;
export const MAX_DIGITS = 40;

function kissing([dim], answer) {
  const points = list(answer.points, "points");
  if (points.length > MAX_POINTS) throw new Invalid("too_many", `more than ${MAX_POINTS} points`);
  if (!points.length) throw new Invalid("bad_point", "no points");
  const digits = new RegExp(`^-?\\d{1,${MAX_DIGITS}}$`);
  const at = points.map((p) => {
    if (!Array.isArray(p) || p.length !== dim) throw new Invalid("bad_point", `a point is ${dim} numbers`);
    return p.map((x) => {
      if (Number.isSafeInteger(x)) return BigInt(x);
      if (typeof x === "string" && digits.test(x)) return BigInt(x);
      throw new Invalid("bad_point", `a coordinate is a whole number, or one of up to ${MAX_DIGITS} digits in quotes`);
    });
  });
  const norm = at.map((p) => p.reduce((s, x) => s + x * x, 0n));
  let far = 0n;
  for (const n of norm) {
    if (n === 0n) throw new Invalid("bad_point", "a point is the origin");
    if (n > far) far = n;
  }
  for (let i = 0; i < at.length; i++) {
    const a = at[i];
    for (let j = 0; j < i; j++) {
      const b = at[j];
      let dot = 0n;
      for (let c = 0; c < dim; c++) dot += a[c] * b[c];
      if (norm[i] + norm[j] - 2n * dot < far) throw new Invalid("too_close", `points ${j + 1} and ${i + 1} are closer than the farthest point is from the origin`);
    }
  }
  return { score: points.length };
}

// ---------------------------------------------------------------------------

// What a task of each problem fixes in "params", and which way its score counts.
export const PROBLEMS = {
  sorting: { // [n]: the number of wires
    goal: "min", unit: "comparator", check: sorting,
    params: ([n]) => whole(n, 2, MAX_WIRES), count: 1,
  },
  covering: { // [v, k, t]
    goal: "min", unit: "block", check: covering,
    params: ([v, k, t]) => whole(v, 3, 99) && whole(k, 2, 25) && whole(t, 1, 8) && t < k && k < v && choose(v, t) <= MAX_SUBSETS, count: 3,
  },
  kissing: { // [dim]
    goal: "max", unit: "point", check: kissing,
    params: ([dim]) => whole(dim, 2, 24), count: 1,
  },
};

export function checkTask(task) {
  const problem = isObject(task) && typeof task.problem === "string" && Object.hasOwn(PROBLEMS, task.problem) ? PROBLEMS[task.problem] : null;
  const ok = problem && Object.keys(task).length === 7
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && Array.isArray(task.params) && task.params.length === problem.count && problem.params(task.params)
    && task.goal === problem.goal
    && whole(task.baseline, 1, 1e9)
    && typeof task.source === "string" && /^https:\/\/[\x21-\x7e]{1,300}$/.test(task.source)
    && typeof task.as_of === "string" && /^20\d\d-[01]\d-[0-3]\d$/.test(task.as_of);
  if (!ok) throw new TypeError("invalid task file");
}

// The score of an answer, which is parsed JSON. Throws Invalid if it is no answer to the task.
export function check(task, answer) {
  checkTask(task);
  if (!isObject(answer)) throw new Invalid("bad_format", "the answer must be a JSON object");
  return PROBLEMS[task.problem].check(task.params, answer);
}

// Is score `a` better than score `b` for this task?
export const better = (task, a, b) => (task.goal === "min" ? a < b : a > b);
