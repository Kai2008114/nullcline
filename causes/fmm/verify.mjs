// Verifier for fast matrix multiplication schemes. See README.md in this folder.
//
//   node causes/fmm/verify.mjs --task causes/fmm/tasks/ID.json --scheme s.json
//   node causes/fmm/verify.mjs --ring ZT --scheme s.json          (measure only)
//
// A scheme is accepted only if it computes the matrix product exactly: the check
// expands it into the full trilinear form with integer arithmetic and compares
// every coefficient. Rank and additions are counted from the submitted file and
// never taken from it. Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Rejected, sha256 } from "../hutter/verify.mjs";

export { Rejected };
export const VERIFIER_VERSION = "fmm/2"; // also in worker/src/schemes.js
export const RINGS = ["ZT", "Z", "Q", "Z2"];
export const MAX_DIM = 32;
export const MAX_SCHEME_BYTES = 64 * 2 ** 20;
export const MAX_FRESH = 1_000_000;
export const MAX_WORK = 4e9; // products of one coefficient of u, v and w, summed over the rank
export const MAX_EXPAND = 4e6; // terms copied while rewriting fresh variables
export const MAX_WORK_BIG = 5e8; // the same with BigInts of up to 64 bits; less for longer ones
export const MAX_COEFFICIENT = 2n ** 64n; // numerators and denominators stay below it
const MAX_FACTOR = 2n ** 256n; // common denominator of one matrix

// Sorted keys and no spaces. The one in ../hutter/verify.mjs writes an array as an object, and
// the hashes of other causes depend on that. Tasks and results here hold no nested objects.
export const canonicalJson = (value) => JSON.stringify(value, Object.keys(value).sort());

export function checkTask(task) {
  const dim = (v) => Number.isSafeInteger(v) && v >= 1 && v <= MAX_DIM;
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).length === 6
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && Array.isArray(task.n) && task.n.length === 3 && task.n.every(dim)
    && RINGS.includes(task.ring)
    && Number.isSafeInteger(task.baseline_rank) && task.baseline_rank >= 1
    && task.baseline_rank <= task.n[0] * task.n[1] * task.n[2]
    && (task.baseline_additions === null
      || (Number.isSafeInteger(task.baseline_additions) && task.baseline_additions >= 0))
    && typeof task.source === "string" && /^https:\/\/[\x21-\x7e]{1,300}$/.test(task.source);
  if (!ok) throw new TypeError("invalid task file");
}

// ---- exact rationals, as [numerator, denominator] BigInts with denominator > 0
const gcd = (a, b) => { a = a < 0n ? -a : a; while (b) [a, b] = [b, a % b]; return a; };
function rat(n, d = 1n) {
  if (d === 1n) return [n, 1n];
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  return [n / g, d / g];
}
// Integers skip the gcd: most schemes have no other coefficients.
const add = ([a, b], [c, d]) => (b === 1n && d === 1n ? [a + c, 1n] : rat(a * d + c * b, b * d));
const mul = ([a, b], [c, d]) => (b === 1n && d === 1n ? [a * c, 1n] : rat(a * c, b * d));
// Bounds the size of every number, so that no file can make them grow without limit.
function small(x) {
  const [n, d] = x;
  if (n >= MAX_COEFFICIENT || -n >= MAX_COEFFICIENT || d >= MAX_COEFFICIENT) throw new Rejected("coefficient_too_large");
  return x;
}

function coefficient(raw) {
  if (Number.isSafeInteger(raw)) return [BigInt(raw), 1n];
  const m = typeof raw === "string" && /^(-?\d{1,20})(?:\/(\d{1,20}))?$/.exec(raw);
  if (!m) throw new Rejected("bad_coefficient");
  const d = m[2] === undefined ? 1n : BigInt(m[2]);
  if (d === 0n) throw new Rejected("bad_coefficient");
  return small(rat(BigInt(m[1]), d));
}

function inRing([n, d], ring) {
  if (ring === "Q") return true;
  if (d !== 1n) return false;
  return ring !== "ZT" || n === 1n || n === -1n;
}

// ---- parsing into a straight-line program
// Rows are Maps from a variable index to a nonzero rational. Program rows are the
// ones written in the file; additions are counted on them.
function denseRows(rows, count, width) {
  if (!Array.isArray(rows) || rows.length !== count) throw new Rejected("bad_shape");
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length !== width) throw new Rejected("bad_shape");
    const out = new Map();
    row.forEach((raw, i) => {
      if (raw === 0) return;
      const c = coefficient(raw);
      if (c[0] !== 0n) out.set(i, c);
    });
    return out;
  });
}

function sparseRows(rows, count, limitOf) {
  if (!Array.isArray(rows) || (count !== null && rows.length !== count)) throw new Rejected("bad_shape");
  return rows.map((row, r) => {
    if (!Array.isArray(row)) throw new Rejected("bad_shape");
    const out = new Map();
    for (const item of row) {
      if (item === null || typeof item !== "object" || Object.keys(item).length !== 2) throw new Rejected("bad_shape");
      const { index, value } = item;
      if (!Number.isSafeInteger(index) || index < 0 || index >= limitOf(r)) throw new Rejected("bad_index");
      if (out.has(index)) throw new Rejected("bad_index");
      const c = coefficient(value);
      if (c[0] === 0n) throw new Rejected("bad_coefficient");
      out.set(index, c);
    }
    return out;
  });
}

const KNOWN = new Set(["n", "m", "z2", "u", "v", "w", "u_fresh", "v_fresh", "w_fresh",
  // Informational, as is z2: the catalogue writes them, and they are ignored.
  "complexity", "multiplications", "elements", "invariant_f", "invariant_g", "type"]);

function parse(scheme) {
  if (scheme === null || typeof scheme !== "object" || Array.isArray(scheme)) throw new Rejected("bad_shape");
  if (Object.keys(scheme).some((k) => !KNOWN.has(k))) throw new Rejected("unknown_field");
  const { n, m } = scheme;
  if (!Array.isArray(n) || n.length !== 3 || !n.every((d) => Number.isSafeInteger(d) && d >= 1 && d <= MAX_DIM)) {
    throw new Rejected("bad_shape");
  }
  const [a, b, c] = n;
  if (!Number.isSafeInteger(m) || m < 1 || m > a * b * c) throw new Rejected("bad_rank");
  const fresh = ["u_fresh", "v_fresh", "w_fresh"].filter((k) => k in scheme);
  if (fresh.length === 0) {
    // The budget is checked on the raw rows first, so an oversized file costs little.
    const nonzero = (rows, k) => (Array.isArray(rows?.[k]) ? rows[k].filter((x) => x !== 0).length : 0);
    let work = 0;
    for (let k = 0; k < m; k++) work += nonzero(scheme.u, k) * nonzero(scheme.v, k) * nonzero(scheme.w, k);
    if (work > MAX_WORK) throw new Rejected("too_much_work");
    const u = denseRows(scheme.u, m, a * b);
    const v = denseRows(scheme.v, m, b * c);
    const wByProduct = denseRows(scheme.w, m, c * a);
    // Each entry of C (as C transposed) sums the products whose w row names it.
    const w = Array.from({ length: c * a }, () => new Map());
    wByProduct.forEach((row, k) => row.forEach((coef, z) => w[z].set(k, coef)));
    return { n, m, format: "full", u, v, w, uf: [], vf: [], wf: [] };
  }
  if (fresh.length !== 3) throw new Rejected("bad_shape");
  for (const k of fresh) if (!Array.isArray(scheme[k]) || scheme[k].length > MAX_FRESH) throw new Rejected("bad_shape");
  // A fresh variable may use the inputs and earlier fresh variables only, so the
  // program has no cycles.
  const uf = sparseRows(scheme.u_fresh, null, (r) => a * b + r);
  const vf = sparseRows(scheme.v_fresh, null, (r) => b * c + r);
  const wf = sparseRows(scheme.w_fresh, null, (r) => m + r);
  const u = sparseRows(scheme.u, m, () => a * b + uf.length);
  const v = sparseRows(scheme.v, m, () => b * c + vf.length);
  const w = sparseRows(scheme.w, c * a, () => m + wf.length);
  return { n, m, format: "reduced", u, v, w, uf, vf, wf };
}

// Rewrites rows over inputs and fresh variables as rows over the inputs alone.
// Each fresh row can copy every earlier one, so the copying has its own budget.
// Integer programs are rewritten with plain numbers, about 30 times faster; one
// whose values leave the range where that is exact is done again with rationals,
// which cost four times as much budget.
function expand(rows, freshRows, base, budget) {
  if (freshRows.length === 0) return rows;
  const start = budget.left;
  const fast = expandWith(rows, freshRows, base, budget, true);
  if (fast) return fast;
  budget.left = start;
  return expandWith(rows, freshRows, base, budget, false);
}

// With |coefficient| <= 2^20 and |value| <= 2^32, each product is at most 2^52 and
// each sum below 2^53, so doubles hold them exactly. A value past 2^32 falls back.
const LIMIT = 2 ** 32;
// Finished fresh rows are kept as two typed arrays (fast) or a list of pairs.
function expandWith(rows, freshRows, base, budget, fast) {
  if (fast && [rows, freshRows].some((list) => list.some((row) => [...row.values()]
    .some(([n, d]) => d !== 1n || n > 2n ** 20n || n < -(2n ** 20n))))) return null;
  const cost = fast ? 1 : 4;
  const doneAt = [];
  const doneValue = [];
  const over = (row) => {
    const out = new Map();
    for (const [i, c] of row) {
      if (i < base) {
        budget.left -= cost;
        const sum = fast ? (out.get(i) ?? 0) + Number(c[0]) : small(add(out.get(i) ?? [0n, 1n], c));
        if (fast && (sum > LIMIT || sum < -LIMIT)) return null;
        if (fast ? sum === 0 : sum[0] === 0n) out.delete(i);
        else out.set(i, sum);
        continue;
      }
      const at = doneAt[i - base];
      const values = doneValue[i - base];
      budget.left -= at.length * cost;
      if (budget.left < 0) throw new Rejected("too_much_work");
      const cv = fast ? Number(c[0]) : c;
      for (let t = 0; t < at.length; t++) {
        const j = at[t];
        const sum = fast ? (out.get(j) ?? 0) + cv * values[t] : small(add(out.get(j) ?? [0n, 1n], mul(cv, values[t])));
        if (fast && (sum > LIMIT || sum < -LIMIT)) return null;
        if (fast ? sum === 0 : sum[0] === 0n) out.delete(j);
        else out.set(j, sum);
      }
    }
    if (budget.left < 0) throw new Rejected("too_much_work");
    return out;
  };
  for (const row of freshRows) {
    const r = over(row);
    if (r === null) return null;
    doneAt.push(Int32Array.from(r.keys()));
    doneValue.push(fast ? Float64Array.from(r.values()) : [...r.values()]);
  }
  const out = [];
  for (const row of rows) {
    const r = over(row);
    if (r === null) return null;
    out.push(fast ? new Map([...r].map(([j, x]) => [j, [BigInt(x), 1n]])) : r);
  }
  return out;
}

// ---- the check
function scaled(rows, ring) {
  // Clears denominators: an integer row times one common factor per matrix.
  let lcm = 1n;
  for (const row of rows) {
    for (const [, [, d]] of row) {
      lcm = (lcm / gcd(lcm, d)) * d;
      if (lcm > MAX_FACTOR) throw new Rejected("coefficient_too_large");
    }
  }
  let max = 0n;
  const out = rows.map((row) => [...row].flatMap(([i, [num, d]]) => {
    let x = num * (lcm / d);
    if (ring === "Z2") x = ((x % 2n) + 2n) % 2n;
    if (x === 0n) return [];
    if ((x < 0n ? -x : x) > max) max = x < 0n ? -x : x;
    return [[i, x]];
  }));
  return { rows: out, factor: lcm, max };
}

function tensorIsExact(n, m, U, V, W, ring, work) {
  const [a, b, c] = n;
  const bc = b * c;
  const ca = c * a;
  const expected = U.factor * V.factor * W.factor;
  // Plain doubles are exact while every partial sum stays below 2^53.
  const bound = U.max * V.max * W.max * BigInt(m) + expected;
  const big = bound >= 2n ** 53n;
  // A product of BigInts costs about as much as their length.
  if (big && work * Math.max(64, bound.toString(2).length) > MAX_WORK_BIG * 64) throw new Rejected("too_much_work");
  const cast = big ? (x) => x : Number;
  const zero = big ? 0n : 0;
  const two = big ? 2n : 2;
  const E = cast(expected);
  const byInput = Array.from({ length: a * b }, () => []);
  U.rows.forEach((row, k) => row.forEach(([x, p]) => byInput[x].push([k, cast(p)])));
  const Vr = V.rows.map((row) => row.map(([y, q]) => [y, cast(q)]));
  const Wr = W.rows.map((row) => row.map(([z, s]) => [z, cast(s)]));
  const T = big ? new Array(bc * ca).fill(0n) : new Float64Array(bc * ca);
  const stamp = new Int32Array(bc * ca);
  const touched = [];
  const touch = (at, round) => {
    if (stamp[at] !== round) {
      stamp[at] = round;
      T[at] = zero;
      touched.push(at);
    }
  };
  // One slice of the tensor per entry A[i][j]: it must equal sum_k B[j][k] C^T[k][i].
  for (let x = 0; x < a * b; x++) {
    const round = x + 1;
    const i = Math.floor(x / b);
    const j = x % b;
    for (const [k, p] of byInput[x]) {
      for (const [y, q] of Vr[k]) {
        const pq = p * q;
        for (const [z, s] of Wr[k]) {
          const at = y * ca + z;
          touch(at, round);
          T[at] += pq * s;
        }
      }
    }
    for (let kk = 0; kk < c; kk++) {
      const at = (j * c + kk) * ca + kk * a + i;
      touch(at, round);
      T[at] -= E;
    }
    for (const at of touched) {
      if (ring === "Z2" ? T[at] % two !== zero : T[at] !== zero) return false;
    }
    touched.length = 0;
  }
  return true;
}

// Measures a scheme. Throws Rejected unless it is an exact scheme over the ring.
export function measure(scheme, ring) {
  if (!RINGS.includes(ring)) throw new TypeError("unknown ring");
  const p = parse(scheme);
  const [a, b, c] = p.n;
  let additions = 0;
  let scalar = 0;
  for (const row of [p.u, p.v, p.w, p.uf, p.vf, p.wf].flat()) {
    additions += Math.max(0, row.size - 1);
    for (const coef of row.values()) {
      if (!inRing(coef, ring === "Z2" ? "Z" : ring)) throw new Rejected("wrong_ring");
      if (!(coef[1] === 1n && (coef[0] === 1n || coef[0] === -1n))) scalar++;
    }
  }
  const budget = { left: MAX_EXPAND };
  const u = expand(p.u, p.uf, a * b, budget);
  const v = expand(p.v, p.vf, b * c, budget);
  const wOut = expand(p.w, p.wf, p.m, budget);
  const w = Array.from({ length: p.m }, () => new Map());
  wOut.forEach((row, z) => row.forEach((coef, k) => w[k].set(z, coef)));
  let work = 0;
  for (let k = 0; k < p.m; k++) work += u[k].size * v[k].size * w[k].size;
  if (work > MAX_WORK) throw new Rejected("too_much_work");
  if (ring !== "Z2") {
    for (const row of [u, v, w].flat()) {
      for (const coef of row.values()) if (!inRing(coef, ring)) throw new Rejected("wrong_ring");
    }
  }
  if (!tensorIsExact(p.n, p.m, scaled(u, ring), scaled(v, ring), scaled(w, ring), ring, work)) {
    throw new Rejected("not_a_product");
  }
  return { format: p.format, n: p.n, rank: p.m, additions, scalar_multiplications: scalar };
}

// Resolves to { result, result_json, state_hash, verdict }, the form the Desk hashes.
export function verify(task, bytes) {
  checkTask(task);
  if (bytes.length > MAX_SCHEME_BYTES) throw new Rejected("too_large");
  let scheme;
  try {
    scheme = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Rejected("bad_json");
  }
  const measured = measure(scheme, task.ring);
  if (measured.n.some((d, i) => d !== task.n[i])) throw new Rejected("wrong_format");
  const result = {
    ...measured,
    ring: task.ring,
    scheme_bytes: bytes.length,
    scheme_sha256: sha256(bytes),
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result) };
}

// Fewer multiplications win; at equal rank, fewer additions win where the task counts them.
export function verdictOf(task, { rank, additions }) {
  if (task.id.startsWith("warmup-")) return rank <= task.baseline_rank ? "reached" : "no_gain";
  if (rank < task.baseline_rank) return "improves";
  if (rank === task.baseline_rank && task.baseline_additions !== null && additions < task.baseline_additions) {
    return "improves";
  }
  return "no_gain";
}

function main() {
  let values;
  let bytes;
  try {
    ({ values } = parseArgs({ options: { task: { type: "string" }, scheme: { type: "string" }, ring: { type: "string" } } }));
    if (!values.scheme || !values.task === !values.ring) {
      throw new TypeError("usage: verify.mjs --task task.json --scheme s.json | --ring ZT|Z|Q|Z2 --scheme s.json");
    }
    if (values.ring && !RINGS.includes(values.ring)) throw new TypeError(`ring must be one of ${RINGS.join(", ")}`);
    if (statSync(values.scheme).size > MAX_SCHEME_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(values.scheme);
    if (values.task) checkTask(JSON.parse(readFileSync(values.task, "utf8")));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  try {
    if (values.ring) {
      let scheme;
      try { scheme = JSON.parse(bytes.toString("utf8")); } catch { throw new Rejected("bad_json"); }
      console.log(JSON.stringify({ verdict: "valid", ring: values.ring, ...measure(scheme, values.ring) }));
      return 0;
    }
    const out = verify(JSON.parse(readFileSync(values.task, "utf8")), bytes);
    console.log(JSON.stringify({ verdict: out.verdict, result: out.result, state_hash: out.state_hash }, null, 2));
    return out.verdict === "no_gain" ? 1 : 0;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
