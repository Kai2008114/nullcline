// Writes the target of a task by running the baseline decoder.
//   node causes/probe/rebuild.mjs OUT_FILE [TASK_ID]
// Without an id it is probe-exact-1. The target of the warm-up is the beginning of it, and the reference of probe-near-1 is all of it.
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "../hutter/verify.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const [out, id = "probe-exact-1"] = process.argv.slice(2);
if (!out || !["probe-exact-1", "warmup-probe-1k"].includes(id)) {
  console.error("usage: rebuild.mjs OUT_FILE [probe-exact-1|warmup-probe-1k]");
  process.exit(2);
}
const task = JSON.parse(read(`tasks/${id}.json`));
const blob = read("baseline/exact.bin");
const { instance } = await WebAssembly.instantiate(read("baseline/decoder.wasm"));
const { memory, alloc, decode } = instance.exports;
const input = alloc(blob.length);
new Uint8Array(memory.buffer, input, blob.length).set(blob);
const start = decode(input, blob.length, task.target_bytes);
const data = Buffer.from(memory.buffer, start, task.target_bytes);
if (sha256(data) !== task.target_sha256) throw new Error("the decoder's output does not match the task");
writeFileSync(out, data);
console.log(`${out}  ${data.length} bytes`);
