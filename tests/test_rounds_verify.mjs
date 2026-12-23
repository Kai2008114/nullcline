// Service rounds: the shared engine, the verifier and the starting plans.
// node --test tests/test_rounds_verify.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyApart } from "../causes/fmm/run-verify.mjs";
import { start } from "../causes/rounds/start.mjs";
import { MAX_BYTES, MIN_GAIN, Rejected, VERIFIER_VERSION, checkTask, readSites, verify } from "../causes/rounds/verify.mjs";
import { measure, metres } from "../worker/public/rounds/engine.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(file(path), "utf8");
const TASKS = Object.fromEntries(readdirSync(file("causes/rounds/tasks")).map((n) => JSON.parse(read(`causes/rounds/tasks/${n}`))).map((t) => [t.id, t]));
const small = { ...TASKS["warmup-rounds-hsinchu"], id: "t", baseline_metres: 100_000 };
const sites = readSites(small), plan = start(sites, 2, 8);
const code = (value, t = small) => {
  try { verify(t, Buffer.from(typeof value === "string" ? value : JSON.stringify(value))); } catch (err) { assert.ok(err instanceof Rejected, err.stack); return err.code; }
  return null;
};
const change = (edit) => { const copy = structuredClone(plan); edit(copy); return copy; };

test("a distance is the nearest whole metre", () => {
  assert.equal(metres([0, 0], [3, 4]), 5);
  assert.equal(metres([7, 7], [7, 7]), 0);
  assert.equal(metres([0, 0], [1, 1]), 1); // 1.414
  assert.equal(metres([0, 0], [1, 2]), 2); // 2.236
  assert.equal(metres([0, 0], [2, 3]), 4); // 3.606
  // The same as with integers of any size, also right next to a half.
  const exact = (n) => { let r = BigInt(Math.floor(Math.sqrt(Number(n)))); while (r * r > n) r--; while ((r + 1n) ** 2n <= n) r++; return Number(n - r * r > r ? r + 1n : r); };
  let seed = 7;
  const random = (max) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % max;
  for (let i = 0; i < 20_000; i++) {
    const a = [140000 + random(220000), 2420000 + random(380000)], b = i % 2 ? [140000 + random(220000), 2420000 + random(380000)] : [a[0] + random(40), a[1] + random(40)];
    assert.equal(metres(a, b), exact(BigInt(a[0] - b[0]) ** 2n + BigInt(a[1] - b[1]) ** 2n));
  }
});

test("a plan is measured by hand", () => {
  const four = [[0, 0], [0, 10], [100, 0], [100, 10]], limits = { bases: 2, max_stops: 2 };
  assert.deepEqual(measure({ bases: [1], rounds: [[1, 2], [3, 4]] }, four, limits), { metres: 20 + 210, rounds: 2, longest: 210, from: [0, 0] });
  // The second base is nearer to the second round, although the plan does not say so.
  assert.deepEqual(measure({ bases: [1, 4], rounds: [[1, 2], [3, 4]] }, four, limits), { metres: 40, rounds: 2, longest: 20, from: [0, 1] });
  assert.deepEqual(measure({ rounds: [[1], [2], [3], [4]], bases: [1, 3] }, four, limits), { metres: 40, rounds: 4, longest: 20, from: [0, 0, 1, 1] });
});

test("a wrong plan is turned away for the right reason", () => {
  assert.equal(code(plan), null);
  for (const [value, want] of [
    ["", "bad_json"], ["{", "bad_json"], ["null", "bad_plan"], ["[]", "bad_plan"], ["7", "bad_plan"], ["{}", "bad_plan"], [`${JSON.stringify(plan)}x`, "bad_json"],
    [{ ...plan, metres: 5 }, "bad_plan"], [{ bases: plan.bases }, "bad_plan"], [{ ...plan, rounds: [] }, "bad_plan"], [{ ...plan, rounds: "1" }, "bad_plan"],
    [{ ...plan, bases: [] }, "bad_plan"], [{ ...plan, bases: [1, 2, 3] }, "bad_plan"], [{ ...plan, bases: [1, 1] }, "bad_base"], [{ ...plan, bases: [0] }, "bad_base"],
    [{ ...plan, bases: [sites.length + 1] }, "bad_base"], [{ ...plan, bases: ["1"] }, "bad_base"], [{ ...plan, bases: [1.5] }, "bad_base"], [{ ...plan, bases: [null] }, "bad_base"],
    [change((p) => p.rounds.push([])), "bad_plan"], [change((p) => p.rounds.push(5)), "bad_plan"], [change((p) => { p.rounds[0][0] = 0; }), "bad_site"],
    [change((p) => { p.rounds[0][0] = -1; }), "bad_site"], [change((p) => { p.rounds[0][0] = String(p.rounds[0][0]); }), "bad_site"], [change((p) => { p.rounds[0][0] += 0.5; }), "bad_site"],
    [change((p) => { p.rounds[0][0] = [p.rounds[0][0]]; }), "bad_site"], [change((p) => { p.rounds[0][0] = 1e9; }), "bad_site"],
    [change((p) => { p.rounds[0][0] = p.rounds[1][0]; }), "visited_twice"], [change((p) => p.rounds.push([p.rounds[0][0]])), "visited_twice"],
    [change((p) => p.rounds.pop()), "site_missing"], [change((p) => p.rounds.find((r) => r.length > 1).pop()), "site_missing"],
    [{ ...plan, rounds: [plan.rounds.flat()] }, "too_many_stops"], ['{"bases":[1],"rounds":[[1]],"__proto__":1}', "bad_plan"], [" ".repeat(MAX_BYTES + 1), "too_large"],
  ]) assert.equal(code(value), want, JSON.stringify(value).slice(0, 80));
});

test("the verdict asks for a gain of 100 metres, and a warm-up only has to be reached", () => {
  const { metres: length } = measure(plan, sites, small), bytes = Buffer.from(JSON.stringify(plan));
  const of = (baseline, id = "t") => verify({ ...small, id, baseline_metres: baseline }, bytes).verdict;
  assert.equal(of(length + MIN_GAIN), "improves");
  assert.equal(of(length + MIN_GAIN - 1), "no_gain");
  assert.equal(of(length, "warmup-t"), "reached");
  assert.equal(of(length - 1, "warmup-t"), "no_gain");
  const { result } = verify(small, bytes);
  assert.deepEqual([result.metres, result.rounds, result.plan_bytes, result.verifier_version], [length, plan.rounds.length, bytes.length, VERIFIER_VERSION]);
});

test("the published tasks, sites and starts belong together", () => {
  assert.deepEqual(Object.keys(TASKS).sort(), ["rounds-electronics", "rounds-taiwan", "warmup-rounds-hsinchu"]);
  for (const t of Object.values(TASKS)) {
    checkTask(t);
    const text = read(`worker/public/rounds/${t.sites}.txt`);
    assert.match(text, /^(\d{6} \d{7}\n)+$/); // positions and nothing else
    const lines = text.trimEnd().split("\n");
    assert.equal(new Set(lines).size, lines.length);
    assert.ok(read("causes/rounds/README.md").includes(`| ${lines.length.toLocaleString("en-US")} |`));
  }
  for (const id of ["rounds-electronics", "rounds-taiwan"]) {
    const t = TASKS[id], text = read(`worker/public/rounds/start-${t.sites}.json`);
    assert.equal(verify(t, Buffer.from(text)).result.metres, t.baseline_metres);
  }
  const t = TASKS["rounds-electronics"];
  assert.deepEqual(start(readSites(t), t.bases, t.max_stops), JSON.parse(read("worker/public/rounds/start-electronics.json")));
  // The warm-up needs a little more than the script gives.
  const { baseline_metres: goal } = TASKS["warmup-rounds-hsinchu"], { metres: length } = measure(plan, sites, small);
  assert.ok(length > goal && length < goal * 1.01);
  for (const bad of [{ bases: 0 }, { bases: 1.5 }, { max_stops: "8" }, { baseline_metres: 0 }, { sites: "../x" }, { sites_sha256: "0" }, { id: "A" }, { extra: 1 }])
    assert.throws(() => checkTask({ ...t, ...bad }), TypeError, JSON.stringify(bad));
  assert.throws(() => verify({ ...small, sites_sha256: "0".repeat(64) }, Buffer.from("{}")), (err) => !(err instanceof Rejected)); // our fault, not the sender's
});

test("page and guide name the source and the licence of the sites", () => {
  for (const path of ["worker/public/rounds.html", "causes/rounds/README.md"]) {
    const text = read(path);
    for (const part of ["https://data.gov.tw/dataset/118447", "https://data.gov.tw/dataset/6569", "https://data.gov.tw/license", "Resource Circulation Administration", "Industrial Development Administration", "2026"]) assert.ok(text.includes(part), `${path}: ${part}`);
  }
});

test("the Desk and the submit script expect this verifier and these limits", () => {
  const desk = read("worker/src/rounds.js");
  assert.ok(desk.includes(`const VERIFIER_VERSION = "${VERIFIER_VERSION}";`));
  assert.ok(desk.includes("const MAX_BYTES = 256 * 1024;") && MAX_BYTES === 256 * 1024);
  assert.ok(desk.includes(`ROUNDS_MIN_GAIN = ${MIN_GAIN};`));
  assert.ok(read("cli/hutter_submit.py").includes(`ROUNDS_MIN_GAIN = ${MIN_GAIN} `));
});

test("the judge runs it in a process of its own", async () => {
  const bytes = Buffer.from(JSON.stringify(plan));
  assert.deepEqual(await verifyApart(small, bytes, { kind: "rounds" }), verify(small, bytes));
  await assert.rejects(verifyApart(small, Buffer.from("{}"), { kind: "rounds" }), (err) => err instanceof Rejected && err.code === "bad_plan");
});

test("the largest files end long before the judge's time limit", () => {
  const begin = performance.now(), t = TASKS["rounds-taiwan"];
  assert.equal(code(`{"bases":[1],"rounds":[${"[1],".repeat(4000)}[1]]}`, t), "visited_twice");
  code("[".repeat(MAX_BYTES), t);
  code(`{"bases":[1],"rounds":[[${"1,".repeat(MAX_BYTES / 2 - 20)}1]]}`, t);
  assert.ok(performance.now() - begin < 10_000);
});

test("the command line says what it found", () => {
  const dir = mkdtempSync(join(tmpdir(), "rounds-")), taskFile = file("causes/rounds/tasks/rounds-electronics.json"), path = join(dir, "plan.json");
  const cli = (...args) => spawnSync(process.execPath, [file("causes/rounds/verify.mjs"), ...args], { encoding: "utf8" });
  try {
    for (const [text, status, want] of [[read("worker/public/rounds/start-electronics.json"), 1, "no_gain"], ["{}", 1, "rejected"], [" ".repeat(MAX_BYTES + 1), 1, "rejected"]]) {
      writeFileSync(path, text);
      const r = cli("--task", taskFile, "--plan", path);
      assert.deepEqual([r.status, JSON.parse(r.stdout).verdict], [status, want], r.stderr);
    }
    for (const args of [[], ["--task", taskFile], ["--task", path, "--plan", path], ["--task", taskFile, "--plan", join(dir, "none")]]) assert.equal(cli(...args).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
