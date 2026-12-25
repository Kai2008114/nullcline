// Verifier for the Frontier problems. See README.md in this folder.
//
//   node causes/frontier/verify.mjs --task causes/frontier/tasks/ID.json --strategy strategy.json
//
// Every run is played here, by worker/public/frontier/engine.js, and no number is taken from the file.
// Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NoStrategy, PROBLEMS, VERSIONS, beats, evaluate } from "../../worker/public/frontier/engine.js";
import { canonicalJson } from "../fmm/verify.mjs";
import { Rejected, sha256 } from "../hutter/verify.mjs";

export { Rejected, canonicalJson };
export const VERIFIER_VERSION = "frontier/1";
export const MAX_BYTES = 64 * 1024;

export function checkTask(task) {
  const ok = task !== null && typeof task === "object" && !Array.isArray(task)
    && Object.keys(task).length === 4
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && typeof task.problem === "string" && Object.hasOwn(PROBLEMS, task.problem)
    && task.problem_version === VERSIONS[task.problem]
    && Number.isSafeInteger(task.baseline_score) && task.baseline_score >= 0;
  if (!ok) throw new TypeError("invalid task file");
}

export function verify(task, bytes) {
  checkTask(task);
  if (bytes.length > MAX_BYTES) throw new Rejected("too_large");
  let strategy;
  try {
    strategy = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Rejected("bad_json");
  }
  let played;
  try {
    played = evaluate(task.problem, strategy);
  } catch (err) {
    if (err instanceof NoStrategy) throw new Rejected(err.code);
    throw err;
  }
  const { outcomes, ...numbers } = played;
  const result = {
    ...numbers,
    runs: outcomes.length,
    outcomes_sha256: sha256(JSON.stringify(outcomes)), // every run, so two verifiers agree on more than the sum
    strategy_bytes: bytes.length,
    strategy_sha256: sha256(bytes),
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    problem_version: task.problem_version,
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result) };
}

// A warm-up asks for the starting score, a main task for a better one.
export function verdictOf(task, { score }) {
  if (task.id.startsWith("warmup-")) return score === task.baseline_score || beats(task.problem, score, task.baseline_score) ? "reached" : "no_gain";
  return beats(task.problem, score, task.baseline_score) ? "improves" : "no_gain";
}

function main() {
  let task;
  let bytes;
  try {
    const { values } = parseArgs({ options: { task: { type: "string" }, strategy: { type: "string" } } });
    if (!values.task || !values.strategy) throw new TypeError("usage: verify.mjs --task task.json --strategy strategy.json");
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    if (statSync(values.strategy).size > MAX_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(values.strategy);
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
