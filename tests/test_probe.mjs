// The probe cause: the files in the repository rebuild the target, both baselines pass their
// verifier with the sizes that the README publishes, and the bound is really checked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256, verify } from "../causes/hutter/verify.mjs";
import { VERIFIER_VERSION, checkTask, largestDifference, verify as verifyNear } from "../causes/probe/verify.mjs";

const read = (path) => readFileSync(new URL(`../causes/probe/${path}`, import.meta.url));
const task = (id) => JSON.parse(read(`tasks/${id}.json`));
const number = (n) => n.toLocaleString("en-US");
const decoder = read("baseline/decoder.wasm"), readme = read("README.md").toString();
const line = (blob, t) => `${number(decoder.length)} decoder + ${number(blob.length)} blob | ${number(t.baseline_bytes)}`;

test("the exact baseline restores the target and has the published size", async () => {
  const t = task("probe-exact-1"), blob = read("baseline/exact.bin");
  const { result } = await verify(t, decoder, blob);
  assert.equal(result.saved_bytes, 0);
  assert.ok(readme.includes(line(blob, t)));
});

test("the other baseline stays within the bound, and a tighter bound rejects it", async () => {
  const t = task("probe-near-1"), blob = read("baseline/within-2.bin");
  const { result } = await verifyNear(t, decoder, blob);
  assert.deepEqual([result.saved_bytes, result.largest_difference, result.verifier_version], [0, t.max_difference, VERIFIER_VERSION]);
  assert.ok(result.largest_difference === 2 && readme.includes(line(blob, t)));
  await assert.rejects(verifyNear({ ...t, max_difference: 1 }, decoder, blob), (e) => e.code === "over_bound");
  // The exact blob is within any bound, and too large to gain anything.
  const exact = await verifyNear(t, decoder, read("baseline/exact.bin"));
  assert.ok(exact.result.largest_difference === 0 && exact.result.saved_bytes < 0);
});

test("the reference of the second task is the target of the first", () => {
  const exact = task("probe-exact-1"), near = task("probe-near-1");
  assert.deepEqual([near.reference_sha256, near.target_bytes], [exact.target_sha256, exact.target_bytes]);
  assert.throws(() => checkTask({ ...near, target_sha256: exact.target_sha256 }), TypeError);
  assert.throws(() => checkTask({ ...near, max_difference: 0 }), TypeError);
  assert.throws(() => checkTask({ ...near, max_difference: 1.5 }), TypeError);
});

test("differences are counted on whole 16-bit numbers", () => {
  const file = (...n) => Buffer.from(new Int16Array(n).buffer);
  assert.equal(largestDifference(file(0, 5, -3), file(0, 5, -3)), 0);
  assert.equal(largestDifference(file(1, -7, 100), file(-1, -4, 100)), 3);
  assert.equal(largestDifference(file(-32768), file(32767)), 65535); // no wrap-around
  assert.equal(largestDifference(file(256), file(0)), 256); // not byte by byte
  // A file that starts at an odd address, as a part of a larger buffer can.
  const odd = (n) => Buffer.concat([Buffer.alloc(1), file(n)]).subarray(1);
  assert.equal(largestDifference(odd(-300), odd(7)), 307);
});

test("the warm-up is the beginning of the target, as the README describes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  const rebuild = (id) => {
    const out = join(dir, id), t = task(id);
    execFileSync(process.execPath, [fileURLToPath(new URL("../causes/probe/rebuild.mjs", import.meta.url)), out, id]);
    const data = readFileSync(out);
    assert.deepEqual([data.length, sha256(data)], [t.target_bytes, t.target_sha256]);
    return data;
  };
  try {
    const main = rebuild("probe-exact-1"), start = rebuild("warmup-probe-1k");
    assert.ok(main.subarray(0, start.length).equals(start));
    const rows = new Int16Array(main.buffer, main.byteOffset, main.length / 2);
    let low = 0, high = 0, jump = 0;
    for (let i = 0; i < rows.length; i++) {
      low = Math.min(low, rows[i]);
      high = Math.max(high, rows[i]);
      if (i >= 384 && i < start.length / 2) jump = Math.max(jump, Math.abs(rows[i] - rows[i - 384]));
    }
    assert.ok(readme.includes(`between ${low} and ${high}`));
    // One byte per number is enough for the warm-up, as the README says.
    const first = Math.max(...Array.from(rows.subarray(0, 384), Math.abs));
    assert.ok(jump <= 127 && first <= 127, `${jump} ${first}`);
    assert.ok(task("warmup-probe-1k").baseline_bytes - 1 - start.length / 2 === 5999 && readme.includes("5,999"));
  } finally {
    rmSync(dir, { recursive: true });
  }
});
