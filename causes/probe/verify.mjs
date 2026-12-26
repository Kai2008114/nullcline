// Verifier for tasks that allow a small difference: a decoder and blob restore a recording of
// 16-bit numbers, and every number may differ from the reference by at most the task's
// max_difference. See README.md in this folder.
//
//   node causes/probe/verify.mjs --task causes/probe/tasks/ID.json --decoder d.wasm --blob b.bin
//
// The decoder runs as for Hutter L1 tasks (causes/hutter/verify.mjs). The reference is what the
// baseline of the exact task in this folder decodes to. Sizes, hashes and the largest difference
// are always computed here. Exit code: 0 improves, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Rejected, canonicalJson, checkLimits, runDecoder, sha256 } from "../hutter/verify.mjs";

export { Rejected };
export const VERIFIER_VERSION = "near/1"; // also in worker/src/hutter.js
const PAGE = 65536;
const FIELDS = ["baseline_bytes", "copies", "id", "max_difference", "max_memory_mib", "max_seconds",
  "reference_sha256", "target_bytes"];

export function checkTask(task) {
  const count = (v, max) => Number.isSafeInteger(v) && v > 0 && v <= max;
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).sort().join() === FIELDS.join()
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && count(task.target_bytes, 2 ** 30) && task.target_bytes % 2 === 0
    && /^[0-9a-f]{64}$/.test(task.reference_sha256)
    && count(task.max_difference, 32767)
    && count(task.baseline_bytes, 2 ** 30) && count(task.copies, 2)
    && count(task.max_memory_mib, 2048) && count(task.max_seconds, 3600);
  if (!ok) throw new TypeError("invalid task file");
}

const file = (name) => readFileSync(new URL(`baseline/${name}`, import.meta.url));
const known = new Map();

// The reference is the beginning of what our own baseline decodes to. It is our file, so it runs here.
export function reference(task) {
  if (!known.has(task.reference_sha256)) {
    const blob = file("exact.bin");
    const { memory, alloc, decode } = new WebAssembly.Instance(new WebAssembly.Module(file("decoder.wasm"))).exports;
    const input = alloc(blob.length);
    new Uint8Array(memory.buffer, input, blob.length).set(blob);
    const bytes = Buffer.from(new Uint8Array(memory.buffer, decode(input, blob.length, task.target_bytes), task.target_bytes));
    if (sha256(bytes) !== task.reference_sha256) throw new Error("baseline/exact.bin does not decode to the task's reference");
    known.set(task.reference_sha256, bytes);
  }
  return known.get(task.reference_sha256);
}

// The largest difference between two files of 16-bit numbers, low byte first.
export function largestDifference(output, ref) {
  // Read byte by byte: a view of whole numbers needs an even address and the judge's byte order.
  const a = new DataView(output.buffer, output.byteOffset, output.length);
  const b = new DataView(ref.buffer, ref.byteOffset, ref.length);
  let max = 0;
  for (let i = 0; i + 1 < output.length; i += 2) {
    const d = Math.abs(a.getInt16(i, true) - b.getInt16(i, true));
    if (d > max) max = d;
  }
  return max;
}

// Resolves to { result, result_json, state_hash }, as causes/hutter/verify.mjs does.
export async function verify(task, decoder, blob, seconds = task.max_seconds) {
  checkTask(task);
  const ref = reference(task); // before any time is spent on the decoder
  if (decoder.length + blob.length > task.target_bytes + 2 ** 20) throw new Rejected("too_large");
  checkLimits(decoder, Math.floor((task.max_memory_mib * 2 ** 20) / PAGE));
  const { hash, output } = await runDecoder(task, decoder, blob, seconds, true);
  const largest = largestDifference(output, ref);
  if (largest > task.max_difference) throw new Rejected("over_bound");
  const total = decoder.length + blob.length;
  const result = {
    blob_bytes: blob.length,
    blob_sha256: sha256(blob),
    decoder_bytes: decoder.length,
    decoder_sha256: sha256(decoder),
    largest_difference: largest,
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
