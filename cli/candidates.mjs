#!/usr/bin/env node
// The candidate problems on this computer: get a starting point, check an answer.
// Nothing is sent anywhere. Needs Node 22.13 or later.
//   node cli/candidates.mjs list                     the problems and the numbers to beat
//   node cli/candidates.mjs example PROBLEM          prints a small valid answer
//   node cli/candidates.mjs start PROBLEM            prints an answer that a search can start from
//   node cli/candidates.mjs check PROBLEM FILE       checks an answer
import { readFileSync } from "node:fs";
import { AS_OF, BEST, CHECKS } from "../worker/public/candidates/check.js";
import { EXAMPLES, STARTS } from "../worker/public/candidates/examples.js";

const [command, problem, path] = process.argv.slice(2);
try {
  if (command === "list") console.log(JSON.stringify({ as_of: AS_OF, ...BEST }, null, 1));
  else if (!Object.hasOwn(CHECKS, problem ?? "")) throw new Error(`usage: node cli/candidates.mjs list | example PROBLEM | start PROBLEM | check PROBLEM FILE\nproblems: ${Object.keys(CHECKS).join(", ")}`);
  else if (command === "example" || command === "start") console.log(JSON.stringify((command === "start" ? STARTS : EXAMPLES)[problem]()));
  else if (command === "check" && path) {
    let answer;
    // PowerShell 5 writes ">" as UTF-16, so read that too.
    const raw = readFileSync(path), text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString("utf16le") : raw.toString("utf8");
    try { answer = JSON.parse(text.replace(/^\ufeff/, "")); } catch { throw new Error("the file is not JSON"); }
    if (answer === null || typeof answer !== "object") throw new Error("the file must hold a JSON object");
    console.log(JSON.stringify({ problem, valid: true, ...CHECKS[problem](answer) }, null, 1));
  } else throw new Error("say example, start or check, and for check also a file");
} catch (err) {
  console.error(command === "check" && path ? `Not valid: ${err.message}` : err.message);
  process.exitCode = 1;
}
