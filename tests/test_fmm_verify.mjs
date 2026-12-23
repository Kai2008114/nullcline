// node --test tests/test_fmm_verify.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_EXPAND, MAX_WORK, Rejected, canonicalJson, checkTask, measure, verdictOf, verify } from "../causes/fmm/verify.mjs";
import { verifyApart } from "../causes/fmm/run-verify.mjs";
import { naive, perminovFull222, perminovReduced222, perminovReduced223, product, strassen } from "./fmm_fixture.mjs";
import { FIGURES, STRASSEN } from "../worker/figures.mjs";

const VERIFY = fileURLToPath(new URL("../causes/fmm/verify.mjs", import.meta.url));
const TASKS = fileURLToPath(new URL("../causes/fmm/tasks/", import.meta.url));
const bytes = (scheme) => Buffer.from(JSON.stringify(scheme));
const task = (over = {}) => ({
  id: "fixture-2x2x2", n: [2, 2, 2], ring: "ZT", baseline_rank: 8, baseline_additions: null,
  source: "https://example.org/", ...over,
});
const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof Rejected && e.code === code);
const clone = (x) => structuredClone(x);

test("the picture on the page shows a correct scheme with 7 multiplications", () => {
  assert.deepEqual(measure(STRASSEN, "ZT"), measure(strassen(), "ZT"));
  assert.match(FIGURES.fmm, /M1 = \(A11 \+ A22\) \u00d7 \(B11 \+ B22\)/);
  assert.match(FIGURES.fmm, /C12 = M3 \+ M5\nC21 = M2 \+ M4\n/);
});

test("accepts Strassen and counts its 18 additions", () => {
  assert.deepEqual(measure(strassen(), "ZT"),
    { format: "full", n: [2, 2, 2], rank: 7, additions: 18, scalar_multiplications: 0 });
});

test("reads the catalogue's full format, with w over C transposed", () => {
  assert.equal(measure(perminovFull222(), "ZT").rank, 7);
});

test("reads the catalogue's reduced format and matches its published addition counts", () => {
  assert.deepEqual(measure(perminovReduced222(), "ZT"),
    { format: "reduced", n: [2, 2, 2], rank: 7, additions: 15, scalar_multiplications: 0 });
  const r = measure(perminovReduced223(), "ZT");
  assert.equal(r.rank, 11);
  assert.equal(r.additions, 17);
});

test("the schoolbook algorithm and products of schemes are exact", () => {
  assert.equal(measure(naive([3, 4, 5]), "ZT").rank, 60);
  assert.equal(measure(product(strassen(), naive([1, 2, 3])), "ZT").rank, 42);
  assert.equal(measure(product(naive([3, 1, 2]), strassen()), "ZT").rank, 42);
  assert.equal(measure(product(strassen(), strassen()), "ZT").rank, 49);
});

test("rejects every change of one coefficient", () => {
  for (const make of [strassen, () => naive([2, 3, 2])]) {
    const base = make();
    for (const key of ["u", "v", "w"]) {
      base[key].forEach((row, r) => row.forEach((value, i) => {
        for (const other of [-1, 0, 1]) {
          if (other === value) continue;
          const s = clone(base);
          s[key][r][i] = other;
          rejects(() => measure(s, "Z"), "not_a_product");
        }
      }));
    }
  }
});

test("rejects every change of one coefficient in a reduced program", () => {
  const base = perminovReduced223();
  for (const key of ["u", "v", "w", "u_fresh", "v_fresh", "w_fresh"]) {
    base[key].forEach((row, r) => row.forEach((_, t) => {
      const s = clone(base);
      s[key][r][t].value = -s[key][r][t].value;
      rejects(() => measure(s, "ZT"), "not_a_product");
    }));
  }
});

test("dropping a multiplication or changing the declared rank is caught", () => {
  const s = strassen();
  for (const key of ["u", "v", "w"]) s[key].pop();
  rejects(() => measure(s, "ZT"), "bad_shape");
  s.m = 6;
  rejects(() => measure(s, "ZT"), "not_a_product");
  rejects(() => measure({ ...strassen(), m: 8 }, "ZT"), "bad_shape");
  rejects(() => measure({ ...naive([1, 1, 2]), m: 3 }, "ZT"), "bad_rank");
});

test("checks the ring of the scheme, not only of what is written", () => {
  const s = strassen();
  s.u[0] = [2, 0, 0, 2];
  s.w[0] = ["1/2", 0, 0, "1/2"];
  assert.equal(measure(s, "Q").rank, 7);
  assert.equal(measure(s, "Q").scalar_multiplications, 4);
  rejects(() => measure(s, "Z"), "wrong_ring");
  const t = strassen();
  t.u[0] = [2, 0, 0, 2];
  rejects(() => measure(t, "ZT"), "wrong_ring");
  // +1 coefficients in the program that expand to 2 in the scheme.
  const r = perminovReduced222();
  r.u[4].push({ index: 4, value: 1 });
  rejects(() => measure(r, "ZT"), "wrong_ring");
});

test("exact rationals: large denominators take the BigInt path", () => {
  const s = strassen();
  const big = 2 ** 52; // past 2^53 once summed
  s.u = s.u.map((row) => row.map((x) => (x ? `${x}/${big}` : 0)));
  s.w = s.w.map((row) => row.map((x) => x * big));
  assert.equal(measure(s, "Q").rank, 7);
  s.w[3][0] = big + 1;
  rejects(() => measure(s, "Q"), "not_a_product");
});

test("reduced programs over Q, and integers past 2^52, are rewritten exactly", () => {
  const r = perminovReduced222();
  r.u[0][0].value = "1/2"; // M_0 halves, so every use of it doubles
  for (const row of [...r.w, ...r.w_fresh]) for (const t of row) if (t.index === 0) t.value *= 2;
  assert.equal(measure(r, "Q").rank, 7);
  rejects(() => measure(r, "Z"), "wrong_ring");
  const big = 2 ** 20;
  const chain = {
    n: [1, 1, 1], m: 1, v_fresh: [], w_fresh: [],
    u_fresh: [[{ index: 0, value: big }], [{ index: 1, value: big }], [{ index: 2, value: big }]],
    u: [[{ index: 3, value: 1 }]], v: [[{ index: 0, value: 1 }]],
    w: [[{ index: 0, value: `1/${2n ** 60n}` }]],
  };
  assert.equal(measure(chain, "Q").rank, 1);
  chain.w[0][0].value = `1/${2n ** 60n + 1n}`;
  rejects(() => measure(chain, "Q"), "not_a_product");
});

// Found in review: doubles rounded 3G = 2^53 + 1, which made D = A0 compute as 0.
test("the fast path never rounds: a scheme for 2AB is not taken for AB", () => {
  const t = (index, value) => ({ index, value });
  const G = 3002399751580331n;
  const p20 = 2 ** 20;
  const s = {
    n: [1, 1, 1], m: 1, v_fresh: [], w_fresh: [],
    u_fresh: [[t(0, p20)], [t(1, p20)], [t(2, 2 ** 12)], [t(0, Number(G >> 40n))],
      [t(4, p20), t(0, Number((G >> 20n) & 0xfffffn))], [t(5, p20), t(0, Number(G & 0xfffffn))],
      [t(3, -1), t(0, -p20), t(6, 3)], [t(3, 1), t(0, -p20)], [t(7, 1), t(8, -1)]],
    u: [[t(0, 1), t(9, 1)]], v: [[t(0, 1)]], w: [[t(0, 1)]],
  };
  for (const ring of ["Z", "Q", "Z2"]) rejects(() => measure(s, ring), "not_a_product");
  s.u = [[t(9, 1)]]; // D really is A0
  assert.equal(measure(s, "Z").rank, 1);
});

test("values cannot grow without bound", () => {
  // Fibonacci with +1 coefficients: the values double every 1.44 rows.
  const t = (index, value) => ({ index, value });
  const uf = [[t(0, 1)], [t(0, 1)]];
  for (let r = 2; r < 160_000; r++) uf.push([t(r, 1), t(r - 1, 1)]);
  const s = { n: [1, 1, 1], m: 1, u_fresh: uf, v_fresh: [], w_fresh: [], u: [[t(0, 1)]], v: [[t(0, 1)]], w: [[t(0, 1)]] };
  rejects(() => measure(s, "ZT"), "coefficient_too_large");
  const w = strassen();
  w.w[0][0] = "18446744073709551616"; // 2^64
  rejects(() => measure(w, "Q"), "coefficient_too_large");
  w.w[0][0] = "18446744073709551615";
  rejects(() => measure(w, "Q"), "not_a_product");
});

test("the BigInt check has a smaller budget", () => {
  const s = naive([10, 10, 10]);
  for (const key of ["u", "v", "w"]) s[key] = s[key].map((row) => row.fill(1));
  s.u[0][0] = 2 ** 40;
  s.w[0][0] = `1/${2 ** 40}`;
  rejects(() => measure(s, "Q"), "too_much_work");
  s.u[0][0] = 1;
  s.w[0][0] = 1;
  rejects(() => measure(s, "Q"), "not_a_product"); // the same work in doubles is allowed
});

test("Z2 accepts schemes that are exact only modulo 2", () => {
  const s = strassen();
  for (const key of ["u", "v", "w"]) s[key] = s[key].map((row) => row.map(Math.abs));
  assert.equal(measure(s, "Z2").rank, 7);
  rejects(() => measure(s, "Z"), "not_a_product");
});

test("rejects malformed input", () => {
  const cases = [
    [{ ...strassen(), extra: 1 }, "unknown_field"],
    [{ ...strassen(), n: [2, 2] }, "bad_shape"],
    [{ ...strassen(), n: [33, 1, 1] }, "bad_shape"],
    [{ ...strassen(), u: strassen().u.map((r) => r.slice(1)) }, "bad_shape"],
    [{ ...strassen(), u: [[0.5, 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...strassen(), u: [["1/0", 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...strassen(), u: [["1e3", 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...strassen(), u: [[2 ** 60, 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...perminovReduced222(), v_fresh: undefined }, "bad_shape"],
    [{ ...strassen(), u: [["+1", 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...strassen(), u: [["1/-2", 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
    [{ ...strassen(), u: [["123456789012345678901", 0, 0, 1], ...strassen().u.slice(1)] }, "bad_coefficient"],
  ];
  for (const [s, code] of cases) rejects(() => measure(JSON.parse(JSON.stringify(s)), "Q"), code);
  const r = perminovReduced222();
  r.u_fresh[0][0].index = 5; // a fresh variable that uses itself
  rejects(() => measure(r, "ZT"), "bad_index");
  const d = perminovReduced222();
  d.u[4].push({ index: 0, value: 1 }); // the same variable twice
  rejects(() => measure(d, "ZT"), "bad_index");
  const z = perminovReduced222();
  z.u[0][0].value = 0;
  rejects(() => measure(z, "ZT"), "bad_coefficient");
  rejects(() => verify(task(), Buffer.from("{")), "bad_json");
});

test("refuses work over the budget before doing it", () => {
  const s = naive([16, 16, 16]);
  for (const key of ["u", "v", "w"]) s[key] = s[key].map((row) => row.fill(1));
  assert.ok(4096 * 256 ** 3 > MAX_WORK);
  rejects(() => measure(s, "Z"), "too_much_work");
});

test("refuses a program whose expansion is over the budget", () => {
  // Every fresh row adds up all earlier ones: small to write, costly to expand.
  const m = 4096;
  const all = Array.from({ length: m }, (_, i) => ({ index: i, value: 1 }));
  const s = {
    n: [16, 16, 16], m, u_fresh: [], v_fresh: [],
    u: Array.from({ length: m }, () => [{ index: 0, value: 1 }]),
    v: Array.from({ length: m }, () => [{ index: 0, value: 1 }]),
    w_fresh: Array.from({ length: 3000 }, (_, r) => (r ? [{ index: m + r - 1, value: 1 }, { index: 0, value: 1 }] : all)),
    w: Array.from({ length: 256 }, () => [{ index: m + 2999, value: 1 }]),
  };
  assert.ok(3000 * m > MAX_EXPAND);
  const start = performance.now();
  rejects(() => measure(s, "Z"), "too_much_work");
  assert.ok(performance.now() - start < 30_000);
});

test("verdicts: rank first, then additions where the task counts them", () => {
  const b = bytes(strassen());
  assert.equal(verify(task(), b).verdict, "improves");
  assert.equal(verify(task({ baseline_rank: 7 }), b).verdict, "no_gain");
  assert.equal(verify(task({ baseline_rank: 7, baseline_additions: 19 }), b).verdict, "improves");
  assert.equal(verify(task({ baseline_rank: 7, baseline_additions: 18 }), b).verdict, "no_gain");
  assert.equal(verdictOf(task({ id: "warmup-x", baseline_rank: 7 }), { rank: 7, additions: 99 }), "reached");
  assert.equal(verdictOf(task({ id: "warmup-x", baseline_rank: 6 }), { rank: 7, additions: 0 }), "no_gain");
  rejects(() => verify(task({ n: [2, 2, 3], baseline_rank: 12 }), b), "wrong_format");
});

test("ignores what the catalogue writes for information, and nothing else", () => {
  const extra = { complexity: 1, multiplications: [], elements: [], invariant_f: "", invariant_g: "", type: "" };
  assert.equal(measure({ ...strassen(), ...extra }, "ZT").rank, 7);
  rejects(() => measure({ ...strassen(), rank: 6 }, "ZT"), "unknown_field");
});

test("a canonical result is JSON that reads back the same", () => {
  assert.equal(canonicalJson({ n: [2, 10, 3], a: null }), '{"a":null,"n":[2,10,3]}');
  const { result, result_json } = verify(task(), bytes(strassen()));
  assert.deepEqual(JSON.parse(result_json), result);
});

test("the judge's own process gives the same verdict, and stops slow and large files", async () => {
  const b = bytes(strassen());
  assert.deepEqual(await verifyApart(task(), b), verify(task(), b));
  const code = (c) => (e) => e instanceof Rejected && e.code === c;
  await assert.rejects(verifyApart(task(), bytes({ ...strassen(), m: 6 })), code("bad_shape"));
  // Shorter than starting a process takes, so that no computer is fast enough to finish.
  await assert.rejects(verifyApart(task(), b, { seconds: 0.001 }), code("timeout"));
  const wide = Buffer.from(`[${"[],".repeat(3e6)}[]]`);
  await assert.rejects(verifyApart(task(), wide, { mib: 16 }), code("out_of_memory"));
  await assert.rejects(verifyApart({ ...task(), n: "x" }, b), /the verifier failed/); // our own fault, not the sender's
});

test("the result hash depends on the task and the bytes, not on key order", () => {
  const b = bytes(strassen());
  const base = verify(task(), b);
  const shuffled = Object.fromEntries(Object.entries(task()).reverse());
  assert.equal(verify(shuffled, b).state_hash, base.state_hash);
  assert.equal(verify(task(), b).state_hash, base.state_hash);
  assert.notEqual(verify(task({ baseline_additions: 5 }), b).state_hash, base.state_hash);
  assert.notEqual(verify(task(), Buffer.from(JSON.stringify(strassen(), null, 1))).state_hash, base.state_hash);
});

test("published task files are valid, named after their id, and new", () => {
  const ids = new Set();
  for (const file of readdirSync(TASKS)) {
    const t = JSON.parse(readFileSync(join(TASKS, file), "utf8"));
    checkTask(t);
    assert.equal(file, `${t.id}.json`);
    assert.ok(!ids.has(t.id));
    ids.add(t.id);
  }
  assert.ok(ids.size >= 2);
});

test("a 16x16x16 scheme of rank 2401 is checked in seconds", () => {
  let s = strassen();
  for (let i = 0; i < 3; i++) s = product(s, strassen());
  const start = performance.now();
  assert.equal(measure(s, "ZT").rank, 2401);
  assert.ok(performance.now() - start < 20_000);
});

const dir = mkdtempSync(join(tmpdir(), "fmm-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("command line: exit codes and output", () => {
  const run = (...args) => spawnSync(process.execPath, [VERIFY, ...args], { encoding: "utf8" });
  const scheme = join(dir, "s.json");
  writeFileSync(scheme, JSON.stringify(strassen()));
  const t = join(dir, "t.json");
  writeFileSync(t, JSON.stringify(task()));
  let out = run("--task", t, "--scheme", scheme);
  assert.equal(out.status, 0);
  assert.equal(JSON.parse(out.stdout).verdict, "improves");
  writeFileSync(t, JSON.stringify(task({ baseline_rank: 7 })));
  assert.equal(run("--task", t, "--scheme", scheme).status, 1);
  out = run("--ring", "ZT", "--scheme", scheme);
  assert.equal(out.status, 0);
  assert.equal(JSON.parse(out.stdout).additions, 18);
  writeFileSync(scheme, JSON.stringify({ ...strassen(), m: 6 }));
  out = run("--ring", "ZT", "--scheme", scheme);
  assert.equal(out.status, 1);
  assert.equal(JSON.parse(out.stdout).reason, "bad_shape");
  assert.equal(run("--scheme", scheme).status, 2);
  assert.equal(run("--ring", "R", "--scheme", scheme).status, 2);
  assert.equal(run("--ring", "ZT", "--task", t, "--scheme", scheme).status, 2);
});
