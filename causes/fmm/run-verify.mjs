// Runs the verifier of a scheme, a spaceship, a plan of rounds or an answer to a record table in a process of its own, for the judge. The verifier
// runs no submitted code, but a file made to be slow or to fill the memory must cost its sender a rejection
// and not the judge its job. A thread is not enough: V8 ends the whole process when a
// large JSON text does not fit.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Rejected } from "../hutter/verify.mjs";

const VERIFIERS = { scheme: "./verify.mjs", life: "../life/verify.mjs", rounds: "../rounds/verify.mjs", bestknown: "../bestknown/verify.mjs" };

// Real schemes take seconds. A file made to be slow could take minutes within the verifier's own
// limits, so it has to end as a timeout: an account may have two of those a day.
export const MAX_SECONDS = 90;
export const MAX_MIB = 3072;
const SELF = fileURLToPath(import.meta.url);
const OUR_FAULT = 70; // exit code after an error that says nothing about the file
const FROM_OUTSIDE = ["SIGKILL", "SIGTERM", "SIGINT", "SIGHUP"]; // V8 itself ends with SIGABRT or SIGTRAP

// Resolves like verify(), or throws Rejected. Any other error is our own fault.
export function verifyApart(task, bytes, { kind = "scheme", seconds = MAX_SECONDS, mib = MAX_MIB } = {}) {
  return new Promise((resolve, reject) => {
    // No inherited environment: it holds the judge's token. Windows needs SystemRoot.
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(process.execPath, [`--max-old-space-size=${mib}`, SELF, JSON.stringify(task), kind],
      { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, seconds * 1000);
    child.stdout.setEncoding("utf8").on("data", (text) => { output += text; });
    child.stdin.on("error", () => {}); // the child may end before reading it all
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(new Rejected("timeout"));
      else if (code === OUR_FAULT || FROM_OUTSIDE.includes(signal)) reject(new Error("the verifier failed"));
      else if (code !== 0) reject(new Rejected("out_of_memory"));
      else {
        const { rejected, ...out } = JSON.parse(output);
        if (rejected) reject(new Rejected(rejected));
        else resolve(out);
      }
    });
    child.stdin.end(bytes);
  });
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let out;
  try {
    const { verify } = await import(VERIFIERS[process.argv[3]]);
    out = verify(JSON.parse(process.argv[2]), Buffer.concat(chunks));
  } catch (err) {
    if (!(err instanceof Rejected)) return OUR_FAULT;
    out = { rejected: err.code };
  }
  process.stdout.write(JSON.stringify(out));
  return 0;
}

if (process.argv[1] === SELF) process.exitCode = await main();
