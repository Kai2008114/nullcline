// Writes the target of a task by running the baseline decoder.
//   node causes/climate/rebuild.mjs OUT_FILE [TASK_ID]
// Without an id it is climate-ushcn-1. The target of the warm-up is one station's lines from it.
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "../hutter/verify.mjs";

const LINE = 125, STATIONS = { "warmup-ushcn-station": "USH00381549" };
const read = (path) => readFileSync(new URL(path, import.meta.url));
const load = (id) => JSON.parse(read(`tasks/${id}.json`));
const [out, id = "climate-ushcn-1"] = process.argv.slice(2);
if (!out || !(id === "climate-ushcn-1" || Object.hasOwn(STATIONS, id))) {
  console.error(`usage: rebuild.mjs OUT_FILE [${Object.keys(STATIONS).join("|")}]`);
  process.exit(2);
}
const size = load("climate-ushcn-1").target_bytes;
const blob = read("baseline/blob.bin");
const { instance } = await WebAssembly.instantiate(read("baseline/decoder.wasm"));
const { memory, alloc, decode } = instance.exports;
const input = alloc(blob.length);
new Uint8Array(memory.buffer, input, blob.length).set(blob);
const start = decode(input, blob.length, size);
let data = Buffer.from(memory.buffer, start, size);
if (STATIONS[id]) {
  const lines = Array.from({ length: size / LINE }, (_, i) => data.subarray(i * LINE, (i + 1) * LINE));
  data = Buffer.concat(lines.filter((line) => line.toString("latin1", 0, 11) === STATIONS[id]));
}
if (sha256(data) !== load(id).target_sha256) throw new Error("the decoder's output does not match the task");
writeFileSync(out, data);
console.log(`${out}  ${data.length} bytes`);
