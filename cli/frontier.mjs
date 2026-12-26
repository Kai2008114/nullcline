#!/usr/bin/env node
// The Frontier problems on this computer. Nothing is sent anywhere. Needs Node 22.13 or later.
//   node cli/frontier.mjs list                       the problems, their versions and starting scores
//   node cli/frontier.mjs baseline ID                prints the starting strategy of a problem
//   node cli/frontier.mjs score ID strategy.json     plays every run and prints the score
import { readFileSync } from "node:fs";
import { NoStrategy, PROBLEMS, VERSIONS, beats, evaluate } from "../worker/public/frontier/engine.js";

const task = (id) => JSON.parse(readFileSync(new URL(`../causes/frontier/tasks/${id}-1.json`, import.meta.url), "utf8"));

function main([command, id, file, ...rest]) {
  if (command === "list" && id === undefined) {
    for (const [name, p] of Object.entries(PROBLEMS)) {
      console.log(`${name}  ${VERSIONS[name]}  ${p.runs} runs, ${p.better} is better, start ${task(name).baseline_score}\n  ${p.title}`);
    }
    return;
  }
  if (!Object.hasOwn(PROBLEMS, id ?? "")) throw new TypeError(`usage: frontier.mjs list | baseline ID | score ID strategy.json\nID is one of: ${Object.keys(PROBLEMS).join(", ")}`);
  if (command === "baseline" && file === undefined) return console.log(JSON.stringify(PROBLEMS[id].baseline));
  if (command !== "score" || file === undefined || rest.length) throw new TypeError("usage: frontier.mjs score ID strategy.json");
  let strategy;
  try {
    strategy = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new TypeError(`cannot read ${file}: ${err.message}`);
  }
  const { outcomes, ...result } = evaluate(id, strategy), start = task(id).baseline_score;
  console.log(JSON.stringify(result));
  console.log(beats(id, result.score, start) ? `Better than the start of ${start}.` : `Not better than the start of ${start} (${PROBLEMS[id].better} is better).`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof TypeError || err instanceof NoStrategy)) throw err;
  console.error(err instanceof NoStrategy ? `not a strategy for this problem: ${err.code}` : err.message);
  process.exitCode = 1;
}
