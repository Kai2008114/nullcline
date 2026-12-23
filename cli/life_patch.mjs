#!/usr/bin/env node
// Work on one part of a spaceship (causes/life). Nothing is sent anywhere. Needs Node 22.13 or later.
//   node cli/life_patch.mjs cut   --base ship.rle --box X,Y,W,H --out piece.rle
//   node cli/life_patch.mjs paste --base ship.rle --box X,Y,W,H --piece piece.rle --task TASKFILE --out new.rle
//
// X,Y is the top left cell of the box, counted from 0,0, where the pattern in the file begins.
// `cut` copies what is in the box. `paste` empties the box, puts the piece in, writes the whole ship
// and runs it through the verifier, so new.rle is the file to submit. A piece need not be of the
// size of the box; its file begins at the top left cell of the box.
// Exit code: 0 the ship improves or reaches, 1 it does not, 2 usage.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MAX_BYTES, Rejected, checkTask, verify } from "../causes/life/verify.mjs";
import { MAX_WORK, NoShip, box as around, cell, fly, parseRle, place, step } from "../worker/public/life/engine.js";

export function parseBox(text) {
  const m = /^(\d{1,6}),(\d{1,6}),(\d{1,6}),(\d{1,6})$/.exec(text ?? "");
  const [x, y, w, h] = m ? m.slice(1).map(Number) : [];
  if (!w || !h) throw new TypeError("--box is X,Y,W,H: the top left cell, the width and the height");
  return { x, y, w, h };
}

const inside = ({ x, y, w, h }, [a, b]) => a >= x && a < x + w && b >= y && b < y + h;

// The part of a pattern in the box, moved so that the corner of the box is 0,0.
export const cut = (cells, box) => new Set([...cells].map(place).filter((p) => inside(box, p)).map(([a, b]) => cell(a - box.x, b - box.y)));

export function paste(base, box, piece) {
  const out = new Set([...base].filter((c) => !inside(box, place(c))));
  for (const [a, b] of [...piece].map(place)) {
    if (a >= box.w || b >= box.h) throw new TypeError(`the piece has a cell at ${a},${b}, outside of the box of ${box.w} x ${box.h}`);
    out.add(cell(a + box.x, b + box.y));
  }
  return out;
}

// Blank rows and columns at the start are written too, so a piece keeps its place in the box.
export function toRle(cells) {
  const rows = new Map(), runs = [];
  let width = 0, height = 0, y = 0;
  for (const [a, b] of [...cells].map(place)) {
    rows.set(b, [...(rows.get(b) ?? []), a]);
    width = Math.max(width, a + 1);
    height = Math.max(height, b + 1);
  }
  const add = (n, letter) => { if (n) runs.push(`${n > 1 ? n : ""}${letter}`); };
  for (const [row, xs] of [...rows].sort(([a], [b]) => a - b)) {
    add(row - y, "$");
    y = row;
    let x = 0, length = 0;
    for (const a of xs.sort((s, t) => s - t)) {
      if (a !== x + length) { add(length, "o"); add(a - x - length, "b"); x = a; length = 0; }
      length++;
    }
    add(length, "o");
  }
  const lines = [""];
  for (const run of [...runs, "!"]) {
    if (lines.at(-1).length + run.length > 70) lines.push("");
    lines[lines.length - 1] += run;
  }
  return `x = ${width}, y = ${height}, rule = B3/S23\n${lines.join("\n")}\n`;
}

// Where a changed ship is not back after the period of the ship it was made from, in the
// coordinates of the file: `missing` cells should be alive then, `extra` ones should not.
export function misfit(cells, { period, dx, dy }) {
  let now = cells, done = 0;
  for (let i = 0; i < period; i++) {
    now = step(now);
    if ((done += now.size) > MAX_WORK) return null; // where the verifier stops, too
  }
  const back = new Set([...now].map(place).map(([a, b]) => cell(a - dx, b - dy)));
  const missing = [...cells].filter((c) => !back.has(c)), extra = [...back].filter((c) => !cells.has(c));
  const { left: x, top: y, width: w, height: h } = missing.length + extra.length ? around([...missing, ...extra]) : {};
  return { generation: period, missing: missing.length, extra: extra.length, box: w ? [x, y, w, h] : null };
}

function named(path, run) {
  try {
    return run();
  } catch (err) {
    throw err instanceof NoShip ? new TypeError(`${path}: ${err.message}`) : err;
  }
}

function read(path) {
  if (statSync(path).size > MAX_BYTES) throw new TypeError(`${path} is larger than ${MAX_BYTES} bytes`);
  return named(path, () => parseRle(readFileSync(path, "latin1")));
}

function main() {
  let base, box, ship, task, values;
  try {
    const { positionals: [command, ...rest], values: v } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(["base", "box", "piece", "task", "out"].map((name) => [name, { type: "string" }])),
    });
    values = v;
    if (rest.length || !v.base || !v.out || (command === "cut" ? v.piece || v.task : command !== "paste" || !v.piece || !v.task))
      throw new TypeError("usage: life_patch.mjs cut --base ship.rle --box X,Y,W,H --out piece.rle\n"
        + "       life_patch.mjs paste --base ship.rle --box X,Y,W,H --piece piece.rle --task TASKFILE --out new.rle");
    if ([v.base, v.piece, v.task].some((path) => path && resolve(path) === resolve(v.out))) throw new TypeError("--out would overwrite a file that is read");
    box = parseBox(v.box);
    base = read(v.base);
    if (command === "cut") {
      const piece = cut(base, box);
      writeFileSync(v.out, toRle(piece));
      console.log(JSON.stringify({ cells_in_box: piece.size, cells_outside: base.size - piece.size }));
      return 0;
    }
    task = JSON.parse(readFileSync(v.task, "utf8"));
    checkTask(task);
    ship = named(values.base, () => fly(base));
    base = paste(base, box, read(v.piece));
    writeFileSync(v.out, toRle(base));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  try {
    const { verdict, result } = verify(task, readFileSync(values.out));
    console.log(JSON.stringify({ verdict, base_cells: ship.cells, saved_against_base: ship.cells - result.cells, result }, null, 2));
    return verdict === "no_gain" ? 1 : 0;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code, misfit: base.size ? misfit(base, ship) : null }, null, 2));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
