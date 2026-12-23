// Verifier for tasks with an error bound: a decoder and blob restore a weight matrix of Qwen3, not
// exactly, but close enough on real inputs. See README.md in this folder.
//
//   node causes/quantize/verify.mjs --task causes/quantize/tasks/ID.json --decoder d.wasm --blob b.bin
//
// The decoder runs as for Hutter L1 tasks (causes/hutter/verify.mjs). Its output is the matrix as
// bfloat16, row by row. The error is measured twice, on two sets of inputs that the model saw, and
// both have to stay within the task's bound. Sizes, hashes and errors are always computed here.
// Exit code: 0 improves, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Rejected, canonicalJson, checkLimits, runDecoder, sha256 } from "../hutter/verify.mjs";

export { Rejected };
export const VERIFIER_VERSION = "bounded/1"; // also in worker/src/hutter.js
const PAGE = 65536;
const HEX = /^[0-9a-f]{64}$/;
const FIELDS = ["baseline_bytes", "cols", "copies", "id", "max_error", "max_memory_mib", "max_seconds",
  "moments_sha256", "reference_sha256", "rows", "target_bytes"];

// The Desk stores a task with canonicalJson of causes/hutter/verify.mjs, which writes an array as an
// object, so the judge gets moments_sha256 as {"0": ..., "1": ...}. Both forms have the same hash.
function momentHashes(task) {
  const m = task.moments_sha256;
  if (Array.isArray(m)) return m;
  if (m !== null && typeof m === "object" && Object.keys(m).sort().join() === "0,1") return [m[0], m[1]];
  return null;
}

// A task has two moment files. Both describe the same layer, so they share the reference.
export function checkTask(task) {
  const count = (v, max) => Number.isSafeInteger(v) && v > 0 && v <= max;
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).sort().join() === FIELDS.join()
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && count(task.rows, 65536) && count(task.cols, 4096) && task.target_bytes === task.rows * task.cols * 2
    && HEX.test(task.reference_sha256)
    && momentHashes(task)?.length === 2 && momentHashes(task).every((h) => HEX.test(h))
    && typeof task.max_error === "number" && task.max_error > 0 && task.max_error < 1
    && count(task.baseline_bytes, 2 ** 30) && count(task.copies, 2)
    && count(task.max_memory_mib, 2048) && count(task.max_seconds, 3600);
  if (!ok) throw new TypeError("invalid task file");
}

const file = (name) => readFileSync(new URL(`data/${name}`, import.meta.url));

// bfloat16 is the high half of a float32.
function bf16(bytes, count) {
  const bits = new Uint32Array(count);
  for (let i = 0; i < count; i++) bits[i] = (bytes[2 * i] | bytes[2 * i + 1] << 8) << 16;
  return new Float32Array(bits.buffer);
}

// The reference is the whole matrix; a task may ask for its first rows.
export function reference(task) {
  const bytes = file("reference.bin");
  if (sha256(bytes) !== task.reference_sha256) throw new Error("data/reference.bin does not match the task");
  return bf16(bytes, task.rows * task.cols);
}

// The upper triangle, row by row, as float32: the mean of x x^T over the inputs x of the layer.
export function moments(task) {
  const n = task.cols;
  return momentHashes(task).map((hash, k) => {
    const bytes = file(`moments-${"ab"[k]}.bin`);
    if (sha256(bytes) !== hash || bytes.length !== 2 * n * (n + 1)) throw new Error(`data/moments-${"ab"[k]}.bin does not match the task`);
    const upper = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const full = new Float64Array(n * n);
    for (let i = 0, at = 0; i < n; i++) for (let j = i; j < n; j++, at++) full[i * n + j] = full[j * n + i] = upper[at];
    return full;
  });
}

// sum over rows of d S d^T, in float64 and in a fixed order, so every computer gets the same number.
function quadratic(s, rows, n, row) {
  let total = 0;
  const d = new Float64Array(n);
  for (let r = 0; r < rows; r++) {
    if (!row(r, d)) continue;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      if (d[i] === 0) continue;
      let t = 0;
      const base = i * n;
      for (let j = 0; j < n; j++) t += s[base + j] * d[j];
      sum += d[i] * t;
    }
    total += sum;
  }
  return total;
}

// ||X W^T||^2 depends on the task alone, so the judge works it out once for all entries.
const weights = new WeakMap();

// The relative squared error of the layer's output, ||X (W' - W)^T||^2 / ||X W^T||^2, on each set of inputs.
export function errors(task, output, w = reference(task), sets = moments(task)) {
  const { rows, cols: n } = task;
  const v = bf16(output, rows * n);
  for (let i = 0; i < v.length; i++) if (!Number.isFinite(v[i])) throw new Rejected("not_finite");
  return sets.map((s) => {
    const known = weights.get(s);
    const weight = known?.w === w && known.rows === rows ? known.weight : quadratic(s, rows, n, (r, d) => {
      for (let j = 0; j < n; j++) d[j] = w[r * n + j];
      return true;
    });
    weights.set(s, { w, rows, weight });
    // Moments are positive semidefinite, so neither can be negative. If rounding in a moments file ever
    // made one so, a large step along that direction would look like no error at all.
    if (!(weight > 0)) throw new Error("the moments give the reference no weight");
    const error = quadratic(s, rows, n, (r, d) => {
      let any = false;
      for (let j = 0; j < n; j++) any = (d[j] = v[r * n + j] - w[r * n + j]) !== 0 || any;
      return any;
    });
    if (!(error >= 0)) throw new Rejected("over_bound");
    return error / weight;
  });
}

// Resolves to { result, result_json, state_hash }, as causes/hutter/verify.mjs does.
export async function verify(task, decoder, blob, seconds = task.max_seconds) {
  checkTask(task);
  const w = reference(task), sets = moments(task); // before any time is spent on the decoder
  if (decoder.length + blob.length > task.target_bytes + 2 ** 20) throw new Rejected("too_large");
  checkLimits(decoder, Math.floor((task.max_memory_mib * 2 ** 20) / PAGE));
  const { hash, output } = await runDecoder(task, decoder, blob, seconds, true);
  const [errorA, errorB] = errors(task, output, w, sets);
  if (!(errorA <= task.max_error && errorB <= task.max_error)) throw new Rejected("over_bound");
  const total = decoder.length + blob.length;
  const result = {
    blob_bytes: blob.length,
    blob_sha256: sha256(blob),
    decoder_bytes: decoder.length,
    decoder_sha256: sha256(decoder),
    error_a: errorA,
    error_b: errorB,
    output_sha256: hash,
    saved_bytes: (task.baseline_bytes - total) * task.copies,
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    total_bytes: total,
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson) };
}

async function main() {
  if (!process.allowedNodeEnvironmentFlags.has("--permission")) {
    console.error(`Node 22.13 or later is needed to run a decoder safely; this is ${process.version}`);
    return 2;
  }
  let task, decoder, blob;
  try {
    const { values } = parseArgs({ options: { task: { type: "string" }, decoder: { type: "string" }, blob: { type: "string" } } });
    if (!values.task || !values.decoder || !values.blob) throw new TypeError("usage: verify.mjs --task task.json --decoder d.wasm --blob b.bin");
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    for (const path of [values.decoder, values.blob]) {
      if (statSync(path).size > task.target_bytes + 2 ** 20) throw new Rejected("too_large");
    }
    decoder = readFileSync(values.decoder);
    blob = readFileSync(values.blob);
  } catch (err) {
    if (err instanceof Rejected) {
      console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
      return 1;
    }
    console.error(err.message);
    return 2;
  }
  try {
    const verified = await verify(task, decoder, blob);
    const improves = verified.result.saved_bytes > 0;
    console.log(JSON.stringify({ verdict: improves ? "improves" : "no_gain", ...verified }, null, 2));
    return improves ? 0 : 1;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
