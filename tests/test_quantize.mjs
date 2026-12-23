// The quantize cause: the verifier measures the error the way its README says, the baselines pass
// with the published sizes, and an output that is not a real number is rejected.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonicalJson } from "../causes/hutter/verify.mjs";
import { Rejected, errors, moments, reference, verify } from "../causes/quantize/verify.mjs";

const read = (path) => readFileSync(new URL(`../causes/quantize/${path}`, import.meta.url));
const task = (id) => JSON.parse(read(`tasks/${id}.json`));
const number = (n) => n.toLocaleString("en-US");
const readme = read("README.md").toString();

test("the reference itself has no error, and nothing at all has all of it", () => {
  const t = task("warmup-quantize-16"), w = reference(t), sets = moments(t);
  const exact = read("data/reference.bin").subarray(0, t.target_bytes);
  assert.deepEqual(errors(t, exact, w, sets), [0, 0]);
  assert.deepEqual(errors(t, Buffer.alloc(t.target_bytes), w, sets), [1, 1]);
  const broken = Buffer.from(exact);
  broken.writeUInt16LE(0x7fc0, 10); // a NaN
  assert.throws(() => errors(t, broken, w, sets), (err) => err instanceof Rejected && err.code === "not_finite");
});

test("the baselines pass with the published sizes and errors", async () => {
  for (const id of ["quantize-up-13", "warmup-quantize-16"]) {
    const t = task(id), decoder = read("baseline/decoder.wasm"), blob = read(`baseline/${id}.bin`);
    const { result } = await verify(t, decoder, blob);
    assert.ok(result.error_a <= t.max_error && result.error_b <= t.max_error, id);
    if (id.startsWith("warmup-")) { // the baseline is a first run through every step
      for (const n of [result.total_bytes, t.baseline_bytes - 1]) assert.ok(readme.includes(number(n)), number(n));
    } else {
      assert.equal(result.total_bytes, t.baseline_bytes, id);
      assert.ok(readme.includes(`${number(decoder.length)} decoder + ${number(blob.length)} blob | ${number(t.baseline_bytes)}`));
      for (const e of [result.error_a, result.error_b]) assert.ok(readme.includes(e.toExponential(3)), e.toExponential(3));
    }
  }
});

test("a task as the Desk stores it, with its array written as an object, has the same hash and passes", async () => {
  const t = task("warmup-quantize-16"), stored = JSON.parse(canonicalJson(t));
  assert.ok(!Array.isArray(stored.moments_sha256));
  const decoder = read("baseline/decoder.wasm"), blob = read("baseline/warmup-quantize-16.bin");
  const [plain, desk] = [await verify(t, decoder, blob), await verify(stored, decoder, blob)];
  assert.equal(desk.result_json, plain.result_json);
});

test("an output just over the bound is rejected", async () => {
  const t = { ...task("quantize-up-13") }, decoder = read("baseline/decoder.wasm"), blob = read("baseline/quantize-up-13.bin");
  const { result } = await verify(t, decoder, blob);
  t.max_error = Math.max(result.error_a, result.error_b) * 0.999;
  await assert.rejects(verify(t, decoder, blob), (err) => err instanceof Rejected && err.code === "over_bound");
});
