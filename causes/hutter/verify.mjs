// Verifier for Hutter L1 tasks: reproduce a fixed target file exactly from a
// smaller blob plus the decoder that unpacks it. See README.md in this folder.
//
//   node causes/hutter/verify.mjs --task task.json --decoder d.wasm --blob b.bin
//
// Sizes and hashes are always computed from the submitted bytes, never taken
// from the submitter. Exit code: 0 improves, 1 rejected or no gain, 2 usage.
// --max-seconds N gives a slow computer more time than the task allows. It changes neither the
// result nor its hash, and the judge never uses it.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const VERIFIER_VERSION = "hutter-l1/1";
const RUNNER = fileURLToPath(new URL("./run-decoder.mjs", import.meta.url));
const PAGE = 65536;
const MAX_TABLE_ENTRIES = 65536;
const RUNNER_ERRORS = { 20: "bad_module", 21: "bad_abi", 22: "decoder_trap", 23: "bad_pointer" };

export class Rejected extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Sorted keys and no spaces, as in sim/engine.py: equal results hash equally.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function checkTask(task) {
  const count = (v, max) => Number.isSafeInteger(v) && v > 0 && v <= max;
  const ok = task !== null && typeof task === "object"
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && /^[0-9a-f]{64}$/.test(task.target_sha256)
    && count(task.target_bytes, 2 ** 30)
    && count(task.baseline_bytes, 2 ** 30)
    && count(task.copies, 2)
    && count(task.max_memory_mib, 2048)
    && count(task.max_seconds, 3600);
  if (!ok) throw new TypeError("invalid task file");
}

// Reads the declared limits from the binary, before anything is compiled. The
// engine itself would let a module grow to 4 GiB or define several memories.
export function checkLimits(bytes, maxPages) {
  let at = 8;
  const byte = () => {
    if (at >= bytes.length) throw new Rejected("bad_module");
    return bytes[at++];
  };
  const u32 = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = byte();
      value += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) return value;
    }
    throw new Rejected("bad_module");
  };
  if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0x6d736100 || bytes.readUInt32LE(4) !== 1) {
    throw new Rejected("bad_module");
  }
  let memories = 0;
  while (at < bytes.length) {
    const id = byte();
    const size = u32();
    const end = at + size;
    if (end > bytes.length) throw new Rejected("bad_module");
    if (id === 2 && u32() !== 0) throw new Rejected("has_imports");
    if (id === 4) {
      const tables = u32();
      if (tables > 1) throw new Rejected("table_limit");
      if (tables === 1) {
        // Plain funcref with a declared maximum, which is what compilers emit.
        if (byte() !== 0x70 || byte() !== 1) throw new Rejected("table_limit");
        u32();
        if (u32() > MAX_TABLE_ENTRIES) throw new Rejected("table_limit");
      }
    }
    if (id === 5) {
      memories = u32();
      // Flag 1 = unshared 32-bit memory with a maximum.
      if (memories !== 1 || byte() !== 1) throw new Rejected("memory_limit");
      u32();
      if (u32() > maxPages) throw new Rejected("memory_limit");
    }
    at = end;
  }
  if (memories !== 1) throw new Rejected("memory_limit");
}

// Resolves to the sha256 of the output, and with `keep` also to the output itself.
export function runDecoder(task, decoder, blob, seconds, keep = false) {
  const header = Buffer.alloc(12);
  header.writeUInt32LE(decoder.length, 0);
  header.writeUInt32LE(blob.length, 4);
  header.writeUInt32LE(task.target_bytes, 8);

  return new Promise((resolve, reject) => {
    // No inherited environment: it may hold tokens. Windows needs SystemRoot.
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(process.execPath,
      ["--permission", `--allow-fs-read=${RUNNER}`, "--max-old-space-size=256", RUNNER],
      { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const hash = createHash("sha256");
    const kept = keep ? Buffer.alloc(task.target_bytes) : null;
    let received = 0;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, seconds * 1000);

    child.stdout.on("data", (chunk) => {
      if (kept && received + chunk.length <= kept.length) chunk.copy(kept, received);
      received += chunk.length;
      hash.update(chunk);
    });
    child.stdin.on("error", () => {}); // the child may exit before reading it all
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Rejected("timeout"));
      else if (code !== 0) reject(new Rejected(RUNNER_ERRORS[code] ?? "decoder_crash"));
      else if (received !== task.target_bytes) reject(new Rejected("wrong_output"));
      else resolve(keep ? { hash: hash.digest("hex"), output: kept } : hash.digest("hex"));
    });
    child.stdin.write(header);
    child.stdin.write(decoder);
    child.stdin.end(blob);
  });
}

// Resolves to { result, result_json, state_hash }, the form the Desk hashes.
// Throws Rejected when the submission does not reproduce the target.
export async function verify(task, decoder, blob, seconds = task.max_seconds) {
  checkTask(task);
  // Nothing larger than the target can be an improvement worth running.
  if (decoder.length + blob.length > task.target_bytes + 2 ** 20) throw new Rejected("too_large");
  checkLimits(decoder, Math.floor((task.max_memory_mib * 2 ** 20) / PAGE));
  if (await runDecoder(task, decoder, blob, seconds) !== task.target_sha256) {
    throw new Rejected("wrong_output");
  }
  const total = decoder.length + blob.length;
  const result = {
    blob_bytes: blob.length,
    blob_sha256: sha256(blob),
    decoder_bytes: decoder.length,
    decoder_sha256: sha256(decoder),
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
  // Without this flag every decoder would seem to crash.
  if (!process.allowedNodeEnvironmentFlags.has("--permission")) {
    console.error(`Node 22.13 or later is needed to run a decoder safely; this is ${process.version}`);
    return 2;
  }
  let task, decoder, blob, seconds;
  try {
    const { values } = parseArgs({
      options: { task: { type: "string" }, decoder: { type: "string" }, blob: { type: "string" },
        "max-seconds": { type: "string" } },
    });
    if (!values.task || !values.decoder || !values.blob) {
      throw new TypeError("usage: verify.mjs --task task.json --decoder d.wasm --blob b.bin [--max-seconds N]");
    }
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    seconds = Number(values["max-seconds"] ?? task.max_seconds);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new TypeError("--max-seconds must be 1 to 3600");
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
  const started = performance.now();
  try {
    const verified = await verify(task, decoder, blob, seconds);
    const took = Math.ceil((performance.now() - started) / 1000);
    if (took > task.max_seconds) {
      console.error(`This took ${took} s here. The judge allows ${task.max_seconds} s on its own computer.`);
    }
    const improves = verified.result.saved_bytes > 0;
    console.log(JSON.stringify({ verdict: improves ? "improves" : "no_gain", ...verified }, null, 2));
    return improves ? 0 : 1;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
    if (err.code === "timeout") {
      console.error(`Stopped after ${seconds} s. This computer may only be slow or busy: to check the bytes anyway, run verify.mjs with --max-seconds 900.`);
    }
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
