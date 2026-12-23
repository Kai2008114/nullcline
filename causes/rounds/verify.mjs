// Verifier for service rounds. See README.md in this folder.
//
//   node causes/rounds/verify.mjs --task causes/rounds/tasks/ID.json --plan plan.json
//
// Every length is computed here and never taken from the file.
// Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NoPlan, measure, parseSites } from "../../worker/public/rounds/engine.js";
import { canonicalJson } from "../fmm/verify.mjs";
import { Rejected, sha256 } from "../hutter/verify.mjs";

export { Rejected, canonicalJson };
export const VERIFIER_VERSION = "rounds/1"; // also in worker/src/rounds.js
export const MAX_BYTES = 256 * 1024;
export const MIN_GAIN = 100; // metres, so one saving cannot be split into many entries; also in worker/src/rounds.js
export const SITES = new URL("../../worker/public/rounds/", import.meta.url);

export function checkTask(task) {
  const whole = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max;
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).length === 6
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && typeof task.sites === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(task.sites)
    && typeof task.sites_sha256 === "string" && /^[0-9a-f]{64}$/.test(task.sites_sha256)
    && whole(task.bases, 100) && whole(task.max_stops, 1000) && whole(task.baseline_metres, 1e12);
  if (!ok) throw new TypeError("invalid task file");
}

export function readSites(task) {
  const text = readFileSync(new URL(`${task.sites}.txt`, SITES));
  if (sha256(text) !== task.sites_sha256) throw new Error(`${task.sites}.txt is not the file that the task names`);
  return parseSites(text.toString("latin1"));
}

export function verify(task, bytes) {
  checkTask(task);
  if (bytes.length > MAX_BYTES) throw new Rejected("too_large");
  const sites = readSites(task);
  let plan;
  try {
    plan = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Rejected("bad_json");
  }
  let measured;
  try {
    measured = measure(plan, sites, task);
  } catch (err) {
    if (err instanceof NoPlan) throw new Rejected(err.code);
    throw err;
  }
  const result = {
    metres: measured.metres,
    rounds: measured.rounds,
    longest: measured.longest,
    plan_bytes: bytes.length,
    plan_sha256: sha256(bytes),
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result) };
}

// A warm-up asks for a known length, a main task for one that is shorter by MIN_GAIN.
export function verdictOf(task, { metres }) {
  if (task.id.startsWith("warmup-")) return metres <= task.baseline_metres ? "reached" : "no_gain";
  return metres <= task.baseline_metres - MIN_GAIN ? "improves" : "no_gain";
}

function main() {
  let task;
  let bytes;
  try {
    const { values } = parseArgs({ options: { task: { type: "string" }, plan: { type: "string" } } });
    if (!values.task || !values.plan) throw new TypeError("usage: verify.mjs --task task.json --plan plan.json");
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    if (statSync(values.plan).size > MAX_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(values.plan);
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
