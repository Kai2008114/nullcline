#!/usr/bin/env node
// A small search for covering designs to start from: simulated annealing over a fixed number of
// blocks, after Nurmela and Östergård (1993). The same file for the same task, blocks, steps and seed.
//
//   node cli/bestknown_cover.mjs --task causes/bestknown/tasks/covering-34-12-5.json --blocks 805 --steps 2000000 --seed 1 --out answer.json
//
// It moves one point of one block at a time and counts the sets of t points that no block covers.
// At 0 it writes the covering, which causes/bestknown/verify.mjs then has to accept. It sends nothing.
// Exit code: 0 a covering was written, 1 none was found, 2 usage.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, checkTask, choose, schonheim } from "../worker/public/bestknown/engine.js";

// xorshift32: the same numbers everywhere.
function rng(seed) {
  let x = (seed >>> 0) || 1;
  return (n) => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x % n;
  };
}

// Returns { uncovered, blocks, steps }: blocks are lists of points from 1, and uncovered is 0 for a covering.
// `start` may hold blocks to begin with; missing ones are random, extra ones are dropped.
export function search([v, k, t], { blocks: b, steps, seed = 1, start = [], hot = 0.6, cold = 0.05, until = Infinity }) {
  const pick = rng(seed);
  const C = Array.from({ length: t }, (_, i) => Float64Array.from({ length: v }, (_, c) => choose(c, i + 1)));
  const count = new Uint16Array(choose(v, t));
  const member = new Uint8Array(b * v);
  const others = new Int32Array(k - 1), at = new Int32Array(t);
  let uncovered = count.length;

  // Adds `by` to every set of t points of block `block` that holds point p; the block's other points are `others`.
  function touch(block, p, by) {
    let m = 0;
    for (let q = 0; q < v; q++) if (q !== p && member[block * v + q]) others[m++] = q;
    const need = t - 1;
    if (need === 0) return bump(C[0][p], by);
    let depth = 0;
    at[0] = 0;
    while (depth >= 0) {
      if (at[depth] > m - need + depth) { depth--; if (depth >= 0) at[depth]++; continue; }
      if (depth < need - 1) { at[depth + 1] = at[depth] + 1; depth++; continue; }
      let rank = 0, placed = 0;
      for (let i = 0; i < need; i++) {
        const q = others[at[i]];
        if (!placed && q > p) { rank += C[i][p]; placed = 1; }
        rank += C[i + placed][q];
      }
      if (!placed) rank += C[need][p];
      bump(rank, by);
      at[depth]++;
    }
  }
  function bump(rank, by) {
    if (by > 0) { if (count[rank]++ === 0) uncovered--; } else if (--count[rank] === 0) uncovered++;
  }
  // A block joins point by point: the sets counted for its last point are all sets of the block that hold it, and so on down.
  function place(block, points) {
    const set = new Set();
    for (const p of points) if (Number.isInteger(p) && p >= 1 && p <= v) set.add(p - 1);
    while (set.size < k) set.add(pick(v));
    const sorted = [...set].slice(0, k).sort((x, y) => x - y);
    for (const p of sorted) member[block * v + p] = 1;
    // Every set of t points of the block once: count the sets whose largest point is p.
    const saved = sorted.slice();
    for (let i = k - 1; i >= t - 1; i--) {
      touch(block, saved[i], 1);
      member[block * v + saved[i]] = 0; // so that later points see only smaller ones
    }
    for (const p of saved) member[block * v + p] = 1;
  }
  for (let i = 0; i < b; i++) place(i, start[i] ?? []);

  let best = uncovered, done = 0;
  const cool = steps > 1 ? (cold / hot) ** (1 / (steps - 1)) : 1;
  let temperature = hot;
  for (; done < steps && uncovered > 0; done++, temperature *= cool) {
    if ((done & 4095) === 0 && Date.now() > until) break;
    const block = pick(b);
    let p = pick(v), q = pick(v);
    while (!member[block * v + p]) p = pick(v);
    while (member[block * v + q]) q = pick(v);
    const before = uncovered;
    touch(block, p, -1);
    member[block * v + p] = 0;
    member[block * v + q] = 1;
    touch(block, q, 1);
    const worse = uncovered - before;
    // Whole numbers decide: a move that is worse by d passes with probability exp(-d / temperature).
    if (worse > 0 && pick(1 << 24) >= Math.exp(-worse / temperature) * (1 << 24)) {
      touch(block, q, -1);
      member[block * v + q] = 0;
      member[block * v + p] = 1;
      touch(block, p, 1);
    } else if (uncovered < best) best = uncovered;
  }
  const blocks = Array.from({ length: b }, (_, i) => {
    const points = [];
    for (let p = 0; p < v; p++) if (member[i * v + p]) points.push(p + 1);
    return points;
  });
  return { uncovered, best, blocks, steps: done };
}

// Drops blocks that a covering does not need, last ones first.
export function prune(task, blocks) {
  let kept = blocks;
  for (let i = kept.length - 1; i >= 0; i--) {
    const fewer = kept.toSpliced(i, 1);
    try { check(task, { blocks: fewer }); kept = fewer; } catch { /* needed */ }
  }
  return kept;
}

function main() {
  let task, a;
  try {
    ({ values: a } = parseArgs({ options: {
      task: { type: "string" }, blocks: { type: "string" }, steps: { type: "string", default: "1000000" },
      seed: { type: "string", default: "1" }, seconds: { type: "string" }, start: { type: "string" }, out: { type: "string" },
    } }));
    if (!a.task) throw new TypeError("usage: bestknown_cover.mjs --task task.json [--blocks B] [--steps N] [--seed S] [--seconds T] [--start answer.json] [--out answer.json]");
    task = JSON.parse(readFileSync(a.task, "utf8"));
    checkTask(task);
    if (task.problem !== "covering") throw new TypeError("the task is not a covering design");
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const warmup = task.id.startsWith("warmup-");
  const blocks = Number(a.blocks ?? task.baseline - (warmup ? 0 : 1));
  const [v, k, t] = task.params;
  const began = Date.now();
  const found = search(task.params, {
    blocks, steps: Number(a.steps), seed: Number(a.seed),
    start: a.start ? JSON.parse(readFileSync(a.start, "utf8")).blocks : [],
    until: a.seconds ? began + Number(a.seconds) * 1000 : Infinity,
  });
  const report = {
    task: task.id, to_beat: task.baseline, lower_bound: schonheim(v, k, t), blocks, seed: Number(a.seed),
    steps: found.steps, seconds: (Date.now() - began) / 1000, sets: choose(v, t), uncovered: found.uncovered, fewest_uncovered: found.best,
  };
  if (found.uncovered === 0) {
    const kept = prune(task, found.blocks);
    report.covering = kept.length;
    if (a.out) writeFileSync(a.out, `${JSON.stringify({ blocks: kept })}\n`);
  }
  console.log(JSON.stringify(report));
  return found.uncovered === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
