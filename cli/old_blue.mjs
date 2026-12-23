#!/usr/bin/env node
// Old Blue on this computer: check a cell of the published map, or try an animal of your own.
// Nothing is sent anywhere. Needs Node 22.13 or later.
//   node cli/old_blue.mjs show                          the published map as text
//   node cli/old_blue.mjs check FOUNDERS YOUNG LOAD     computes a cell again and compares every run
//   node cli/old_blue.mjs try --founders 2 --young 4.5 --load 5 [--room 200] [--runs 100]
//   node cli/old_blue.mjs map                           computes all of map.json again (15 minutes or more)
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { CELLS, FOUNDERS, GENERATIONS, LOADS, ROOM, RUNS, VERSION, YOUNG, simulate } from "../worker/public/old-blue/engine.js";

const FILE = new URL("../worker/public/old-blue/map.json", import.meta.url);

if (!isMainThread) {
  parentPort.on("message", (job) => parentPort.postMessage({ ...job, end: simulate(job.settings) }));
} else {
  try {
    await main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

// Plays the runs 0 to `runs` - 1 of every cell, on some of the processor's cores.
async function play(cells, runs, tell = () => {}) {
  const jobs = cells.flatMap((settings, cell) => Array.from({ length: runs }, (_, seed) => ({ cell, settings: { ...settings, seed } })));
  const ends = cells.map(() => Array(runs)), count = Math.max(1, Math.min(4, availableParallelism() - 1, jobs.length));
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url));
    const give = () => (next < jobs.length ? worker.postMessage(jobs[next++]) : worker.terminate().then(resolve));
    worker.on("error", reject);
    worker.on("message", ({ cell, settings, end }) => { ends[cell][settings.seed] = end; tell(++done, jobs.length); give(); });
    give();
  })));
  return ends;
}

function report(ends) {
  const died = ends.filter(Boolean).sort((a, b) => a - b), n = ends.length, p = (n - died.length) / n;
  console.log(`${n - died.length} of ${n} populations lasted ${GENERATIONS} generations (${Math.round(100 * p)}%).`);
  if (died.length) console.log(`Of the others, half were gone after ${died[Math.floor((died.length - 1) / 2)]} generations, the last one after ${died.at(-1)}.`);
  console.log(`With this many runs, chance alone moves the share by up to about ${Math.ceil(100 / Math.sqrt(n))} points.`);
}

function published() {
  const map = JSON.parse(readFileSync(FILE, "utf8"));
  if (map.version !== VERSION) throw new Error(`map.json is from ${map.version}, the engine is ${VERSION}`);
  return map;
}

async function main() {
  const { positionals: [command, ...rest], values: v } = parseArgs({ allowPositionals: true, options: {
    founders: { type: "string" }, young: { type: "string" }, load: { type: "string" },
    room: { type: "string", default: String(ROOM) }, runs: { type: "string", default: "100" } } });
  if (command === "show") {
    const { cells } = published();
    for (const load of LOADS) {
      console.log(`\nHidden load ${load}. Share of populations that last, by founders (across) and young per pair (down):`);
      console.log(`${"".padStart(5)}${FOUNDERS.map((n) => String(n).padStart(6)).join("")}`);
      for (const young of [...YOUNG].reverse()) {
        console.log(`${String(young).padStart(5)}${FOUNDERS.map((founders) => {
          const { ends } = cells.find((c) => c.load === load && c.young === young && c.founders === founders);
          return `${Math.round(100 * ends.filter((e) => !e).length / ends.length)}%`.padStart(6);
        }).join("")}`);
      }
    }
  } else if (command === "check") {
    const [founders, young, load] = rest.map(Number);
    const cell = published().cells.find((c) => c.founders === founders && c.young === young && c.load === load);
    if (!cell) throw new Error(`no such cell. founders: ${FOUNDERS.join(", ")}; young: ${YOUNG.join(", ")}; load: ${LOADS.join(", ")}`);
    const [ends] = await play([{ founders, young, load }], cell.ends.length);
    const wrong = ends.flatMap((end, seed) => (end === cell.ends[seed] ? [] : [seed]));
    report(ends);
    if (wrong.length) throw new Error(`DIFFERENT from the published map in runs ${wrong.slice(0, 10).join(", ")}${wrong.length > 10 ? " and more" : ""}`);
    console.log(`All ${ends.length} runs are the same as in the published map.`);
  } else if (command === "try") {
    const number = (name, low, high, whole) => {
      const x = Number(v[name]);
      if (v[name] === undefined || !(x >= low && x <= high) || (whole && !Number.isInteger(x))) throw new Error(`--${name} must be a ${whole ? "whole " : ""}number from ${low} to ${high}`);
      return x;
    };
    const room = number("room", 2, 2000, true);
    const settings = { founders: number("founders", 2, room, true), young: number("young", 0.1, 20), load: number("load", 0, 20), room };
    report((await play([settings], number("runs", 1, 2000, true)))[0]);
  } else if (command === "map") {
    const start = Date.now(), ends = await play(CELLS, RUNS, (done, all) => {
      if (done % 1000 === 0 || done === all) console.log(`${done} of ${all} runs, ${Math.round((Date.now() - start) / 1000)} s`);
    });
    const lines = CELLS.map((cell, i) => JSON.stringify({ ...cell, ends: ends[i] })); // the generation of the end, 0 if it lasted
    writeFileSync(FILE, `{"version":"${VERSION}","generations":${GENERATIONS},"room":${ROOM},"runs":${RUNS},"cells":[\n${lines.join(",\n")}\n]}\n`);
  } else {
    throw new Error("usage: node cli/old_blue.mjs show | check FOUNDERS YOUNG LOAD | try --founders N --young N --load N [--room N] [--runs N] | map");
  }
}
