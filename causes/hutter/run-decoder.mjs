// Child process that runs one untrusted decoder. Started only by verify.mjs.
// stdin:  u32le module length, u32le blob length, u32le output length, module, blob
// stdout: the decoded bytes. The exit code says what went wrong.
//
// A WebAssembly module without imports can compute on its own memory and nothing
// else: no files, network, clock or randomness. verify.mjs limits time and memory.
import { readFileSync, writeSync } from "node:fs";

const EXIT = { compile: 20, abi: 21, trap: 22, range: 23 };

const input = readFileSync(0);
const moduleLen = input.readUInt32LE(0);
const blobLen = input.readUInt32LE(4);
const outLen = input.readUInt32LE(8);
const moduleBytes = input.subarray(12, 12 + moduleLen);
const blob = input.subarray(12 + moduleLen, 12 + moduleLen + blobLen);

let module;
try {
  module = new WebAssembly.Module(moduleBytes);
} catch {
  process.exit(EXIT.compile);
}
if (WebAssembly.Module.imports(module).length !== 0) process.exit(EXIT.abi);

let out;
try {
  const { memory, alloc, decode } = new WebAssembly.Instance(module, {}).exports;
  if (!(memory instanceof WebAssembly.Memory)
      || typeof alloc !== "function" || typeof decode !== "function") process.exit(EXIT.abi);

  const inPtr = alloc(blobLen) >>> 0;
  if (inPtr + blobLen > memory.buffer.byteLength) process.exit(EXIT.range);
  new Uint8Array(memory.buffer, inPtr, blobLen).set(blob);

  const outPtr = decode(inPtr, blobLen, outLen) >>> 0;
  if (outPtr + outLen > memory.buffer.byteLength) process.exit(EXIT.range);
  out = new Uint8Array(memory.buffer, outPtr, outLen);
} catch {
  process.exit(EXIT.trap);
}
for (let done = 0; done < out.length;) done += writeSync(1, out, done);
