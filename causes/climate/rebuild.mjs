// Writes the target of climate-ushcn-1 by running the baseline decoder.
//   node causes/climate/rebuild.mjs OUT_FILE
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "../hutter/verify.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const [out] = process.argv.slice(2);
if (!out) {
  console.error("usage: rebuild.mjs OUT_FILE");
  process.exit(2);
}
const task = JSON.parse(read("tasks/climate-ushcn-1.json"));
const blob = read("baseline/blob.bin");
const { instance } = await WebAssembly.instantiate(read("baseline/decoder.wasm"));
const { memory, alloc, decode } = instance.exports;
const input = alloc(blob.length);
new Uint8Array(memory.buffer, input, blob.length).set(blob);
const start = decode(input, blob.length, task.target_bytes);
const data = Buffer.from(memory.buffer, start, task.target_bytes);
if (sha256(data) !== task.target_sha256) throw new Error("the decoder's output does not match the task");
writeFileSync(out, data);
console.log(`${out}  ${data.length} bytes`);
