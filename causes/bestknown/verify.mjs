// Verifier for records that other people's tables keep. See README.md in this folder.
//
//   node causes/bestknown/verify.mjs --task causes/bestknown/tasks/ID.json --answer answer.json
//
// The score is measured by worker/public/bestknown/engine.js and never taken from the file.
// Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Invalid, VERSION, better, check, checkTask } from "../../worker/public/bestknown/engine.js";
import { canonicalJson } from "../fmm/verify.mjs";
import { Rejected, sha256 } from "../hutter/verify.mjs";

export { Rejected, canonicalJson, checkTask };
export const VERIFIER_VERSION = VERSION; // also in worker/src/bestknown.js
export const MAX_BYTES = 1024 * 1024;

export function verify(task, bytes) {
  checkTask(task);
  if (bytes.length > MAX_BYTES) throw new Rejected("too_large");
  let answer;
  try {
    answer = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Rejected("bad_json");
  }
  let measured;
  try {
    measured = check(task, answer);
  } catch (err) {
    if (err instanceof Invalid) throw new Rejected(err.code);
    throw err;
  }
  const result = {
    answer_bytes: bytes.length,
    answer_sha256: sha256(bytes),
    score: measured.score,
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result) };
}

// A warm-up asks for a known score, a record for a better one than the table has.
export function verdictOf(task, { score }) {
  if (task.id.startsWith("warmup-")) return score === task.baseline || better(task, score, task.baseline) ? "reached" : "no_gain";
  return better(task, score, task.baseline) ? "improves" : "no_gain";
}

function main() {
  let task;
  let bytes;
  try {
    const { values } = parseArgs({ options: { task: { type: "string" }, answer: { type: "string" } } });
    if (!values.task || !values.answer) throw new TypeError("usage: verify.mjs --task task.json --answer answer.json");
    task = JSON.parse(readFileSync(values.task, "utf8"));
    checkTask(task);
    if (statSync(values.answer).size > MAX_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(values.answer);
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
