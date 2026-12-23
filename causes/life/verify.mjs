// Verifier for spaceships in Conway's Game of Life. See README.md in this folder.
//
//   node causes/life/verify.mjs --task causes/life/tasks/ID.json --pattern ship.rle
//
// The pattern is run on an unlimited plane until its first shape is back somewhere else. Size,
// period and direction are measured and never taken from the file.
// Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NoShip, direction, fly, parseRle } from "../../worker/public/life/engine.js";
import { canonicalJson } from "../fmm/verify.mjs";
import { Rejected, sha256 } from "../hutter/verify.mjs";

export { Rejected, canonicalJson };
export const VERIFIER_VERSION = "life/1"; // also in worker/src/life.js
export const MAX_BYTES = 128 * 1024;
export const STEPS = ["1,0", "1,1", "2,1", "3,1"];

export function checkTask(task) {
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).length === 4
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && Array.isArray(task.step) && task.step.every(Number.isInteger) && STEPS.includes(task.step.join())
    && Number.isSafeInteger(task.baseline_cells) && task.baseline_cells >= 1
    && typeof task.source === "string" && /^https:\/\/[\x21-\x7e]{1,300}$/.test(task.source);
  if (!ok) throw new TypeError("invalid task file");
}

export function verify(task, bytes) {
  checkTask(task);
  if (bytes.length > MAX_BYTES) throw new Rejected("too_large");
  let ship;
  try {
    ship = fly(parseRle(bytes.toString("latin1")));
  } catch (err) {
    if (err instanceof NoShip) throw new Rejected(err.code);
    throw err;
  }
  if (direction(ship).join() !== task.step.join()) throw new Rejected("wrong_direction");
  const result = {
    ...ship,
    pattern_bytes: bytes.length,
    pattern_sha256: sha256(bytes),
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result) };
}

// A warm-up asks for a known size, a record for a smaller one.
export function verdictOf(task, { cells }) {
  if (task.id.startsWith("warmup-")) return cells <= task.baseline_cells ? "reached" : "no_gain";
  return cells < task.baseline_cells ? "improves" : "no_gain";
}

function main() {
  let task;
  let bytes;
  try {
    const { values } = parseArgs({ options: { task: { type: "string" }, pattern: { type: "string" } } });
    if (!values.task || !values.pattern) throw new TypeError("usage: verify.mjs --task task.json --pattern ship.rle");
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    if (statSync(values.pattern).size > MAX_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(values.pattern);
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  try {
    const out = verify(task, bytes);
    console.log(JSON.stringify({ verdict: out.verdict, result: out.result, state_hash: out.state_hash }, null, 2));
    return out.verdict === "no_gain" ? 1 : 0;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
