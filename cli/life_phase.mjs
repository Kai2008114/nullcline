#!/usr/bin/env node
// Runs one part of a spaceship earlier or later than the rest (causes/life). Nothing is sent anywhere. Needs Node 22.13 or later.
//   node cli/life_phase.mjs --base ship.rle --box X,Y,W,H [--task TASKFILE --out new.rle]
//
// A large ship can consist of groups of reactions that only hand still lifes to each other. Such a group
// may run some generations behind the others, and the ship stays a ship: only the generation with the
// fewest cells changes. This tool tries every delay from 1 to period - 1 for what is in the box.
// X,Y is the top left cell of the box, counted from 0,0, where the pattern in the file begins.
// The part that is delayed is every group of cells that reaches into the box in the generation of the file
// and is not at rest,
// followed from there: blocks, other still lifes and blinkers that it takes in or leaves behind are sorted
// out, gliders and other ships are not. So put two groups that send ships to each other into one box.
// It prints one line for each delay that still gives a ship, then the best one. With --out it writes the
// best ship and runs it through the verifier, so new.rle is the file to submit.
// Exit code: 0 a delay gives a smaller ship than the base, 1 none does, 2 usage.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MAX_BYTES, checkTask, verify } from "../causes/life/verify.mjs";
import { NoShip, cell, fly, parseRle, place, step } from "../worker/public/life/engine.js";
import { parseBox, toRle } from "./life_patch.mjs";

const inside = ({ x, y, w, h }, [a, b]) => a >= x && a < x + w && b >= y && b < y + h;
const moved = (cells, dx, dy) => [...cells].map(place).map(([a, b]) => cell(a + dx, b + dy));

// Groups of cells that are at most 2 apart, as lists.
function groups(cells) {
  const seen = new Set(), out = [];
  for (const first of cells) {
    if (seen.has(first)) continue;
    const group = [], queue = [first];
    seen.add(first);
    while (queue.length) {
      const c = queue.pop(), [x, y] = place(c);
      group.push(c);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const n = cell(x + dx, y + dy);
        if (cells.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
      }
    }
    out.push(group);
  }
  return out;
}

// A block, another still life or a blinker: something that can wait for a reaction.
function rests(group) {
  const two = step(step(new Set(group)));
  return two.size === group.length && group.every((c) => two.has(c));
}

// Follows the part of the ship that begins in the box through two periods. A group of the next generation
// belongs to the part if the groups it comes from do. Where the part meets something else, a resting
// object changes hands: the part takes in one that it reaches, and gives up one of its own that is reached.
// Returns the cells of the part in every generation, and the objects it took in, each with the generation.
export function follow(base, ship, box) {
  // Whatever rests in the box in the first generation is waiting for the part, or was left by it: not the part itself.
  let cells = base, list = groups(base), mine = list.map((group) => !rests(group) && group.some((c) => inside(box, place(c))));
  const part = [new Set(list.flatMap((group, i) => (mine[i] ? group : [])))], taken = [];
  for (let t = 1; t <= 2 * ship.period; t++) {
    const owner = new Map();
    list.forEach((group, i) => { for (const c of group) owner.set(c, i); });
    const next = step(cells), after = groups(next), still = list.map(rests);
    const theirs = after.map((group) => {
      const from = new Set();
      for (const c of group) {
        const [x, y] = place(c);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const i = owner.get(cell(x + dx, y + dy));
          if (i !== undefined) from.add(i);
        }
      }
      const inPart = [...from].filter((i) => mine[i]), others = [...from].filter((i) => !mine[i]);
      if (!inPart.length || !others.length) return inPart.length > 0;
      if (inPart.every((i) => still[i]) && !others.every((i) => still[i])) return false;
      for (const i of others) if (still[i]) taken.push({ at: t - 1, cells: list[i] });
      return true;
    });
    [cells, list, mine] = [next, after, theirs];
    part.push(new Set(list.flatMap((group, i) => (mine[i] ? group : []))));
  }
  return { part, taken };
}

// The ship with that part as it was `delay` generations ago. What the part took in during those
// generations is put back, because the delayed part has not reached it yet.
export function delayed(base, ship, { part, taken }, delay) {
  const { period, dx, dy } = ship, then = 2 * period - delay;
  const now = new Set(moved(part[period], -dx, -dy));
  const cells = new Set([...base].filter((c) => !now.has(c)));
  for (const c of moved(part[then], -2 * dx, -2 * dy)) cells.add(c);
  for (const object of taken) {
    if (object.at < then || object.at >= 2 * period) continue;
    let waiting = new Set(object.cells);
    if ((object.at - then) % 2) waiting = step(waiting); // a blinker, in its other phase
    for (const c of moved(waiting, -2 * dx, -2 * dy)) cells.add(c);
  }
  return cells;
}

// Every delay that gives a ship with the period and step of the base, with the smallest generation of each.
export function scan(base, box) {
  const ship = fly(base), followed = follow(base, ship, box), found = [];
  // A changed ship that is not back after about one period of the base will not be: stop early.
  let work = 0, now = base;
  for (let i = 0; i < ship.period; i++) { now = step(now); work += now.size; }
  for (let delay = 1; delay < ship.period; delay++) {
    const cells = delayed(base, ship, followed, delay);
    try {
      const got = fly(cells, work * 2);
      if (got.period === ship.period && got.dx === ship.dx && got.dy === ship.dy) found.push({ delay, cells: got.cells, pattern: cells });
    } catch (err) {
      if (!(err instanceof NoShip)) throw err;
    }
  }
  return { ship, part: followed.part[0].size, found };
}

function main() {
  let base, box, task, v;
  try {
    ({ values: v } = parseArgs({ options: Object.fromEntries(["base", "box", "task", "out"].map((name) => [name, { type: "string" }])) }));
    if (!v.base || !v.box || !v.out !== !v.task) throw new TypeError("usage: life_phase.mjs --base ship.rle --box X,Y,W,H [--task TASKFILE --out new.rle]");
    if ([v.base, v.task].some((path) => v.out && path && resolve(path) === resolve(v.out))) throw new TypeError("--out would overwrite a file that is read");
    box = parseBox(v.box);
    if (statSync(v.base).size > MAX_BYTES) throw new TypeError(`${v.base} is larger than ${MAX_BYTES} bytes`);
    base = parseRle(readFileSync(v.base, "latin1"));
    if (v.task) checkTask(task = JSON.parse(readFileSync(v.task, "utf8")));
    fly(base);
  } catch (err) {
    console.error(err instanceof NoShip ? `${v?.base}: ${err.message}` : err.message);
    return 2;
  }
  const { ship, part, found } = scan(base, box);
  for (const { delay, cells } of found) console.log(JSON.stringify({ delay, cells }));
  const best = found.toSorted((a, b) => a.cells - b.cells)[0];
  const summary = { base_cells: ship.cells, cells_in_part: part, delays_tried: ship.period - 1, ships: found.length, best: best ? { delay: best.delay, cells: best.cells } : null };
  if (v.out && best) {
    // A delayed part can reach left of or above the first cell of the base, and a file begins at 0,0.
    const places = [...best.pattern].map(place), left = Math.min(...places.map((p) => p[0])), top = Math.min(...places.map((p) => p[1]));
    writeFileSync(v.out, toRle(new Set(places.map(([a, b]) => cell(a - left, b - top)))));
    summary.verdict = verify(task, readFileSync(v.out)).verdict;
  }
  console.log(JSON.stringify(summary, null, 2));
  return best && best.cells < ship.cells ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
