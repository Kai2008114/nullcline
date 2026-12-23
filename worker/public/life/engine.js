// Conway's Game of Life on an unlimited plane, and the measurement of a spaceship. The judge, the
// page and the tests import this file. A change to what fly() accepts or reports needs a new
// VERIFIER_VERSION in causes/life/verify.mjs.

export const MAX_START = 20000; // cells
export const MAX_SIDE = 100000;
export const MAX_WORK = 2e6;    // living cells, added up over all generations until the shape is back

// A cell is one number, so that a Set can hold it. Within MAX_WORK nothing gets as far as HALF.
const SIDE = 2 ** 25, HALF = 2 ** 24;
export const cell = (x, y) => (y + HALF) * SIDE + x + HALF;
export const place = (c) => [c % SIDE - HALF, Math.floor(c / SIDE) - HALF];
const AROUND = [-SIDE - 1, -SIDE, -SIDE + 1, -1, 1, SIDE - 1, SIDE, SIDE + 1];

export class NoShip extends Error {
  constructor(code, text) {
    super(text);
    this.code = code;
  }
}

const LIFE = /^(b3\/s23|s23\/b3|23\/3|life)$/i;

// RLE as Golly writes it. Outside of comments only plain ASCII counts, so that every way of decoding
// the file gives the same ship, and whatever Golly would read as something else is turned away.
export function parseRle(text) {
  const cells = new Set(), lines = [];
  for (const line of String(text).split("\n")) {
    if (/^[ \t]*#/.test(line)) continue;
    if (!/^[ \t]*x[ \t]*=/.test(line)) { lines.push(line); continue; }
    const rule = /rule[ \t]*=[ \t]*([^ \t\r,]*)/i.exec(line);
    if (rule && !LIFE.test(rule[1])) throw new NoShip("other_rule", "the file names a rule other than B3/S23");
  }
  const body = lines.join("").replace(/[ \t\r]/g, "");
  let x = 0, y = 0, count = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c >= "0" && c <= "9" && count.length < 7) { count += c; continue; }
    if (c === "!" && !count) break; // the end; whatever follows is a comment
    if (c !== "b" && c !== "o" && c !== "$") throw new NoShip("bad_rle", "this is not an RLE pattern with two states");
    const n = count === "" ? 1 : Number(count);
    if (!n) throw new NoShip("bad_rle", "a number in the pattern is zero");
    count = "";
    if (c === "$") { y += n; x = 0; } else if (c === "b") x += n;
    if (x > MAX_SIDE || y > MAX_SIDE || n > MAX_SIDE) throw new NoShip("too_wide", "the pattern is too wide");
    if (c === "o") {
      if (cells.size + n > MAX_START) throw new NoShip("too_many_cells", `the pattern has more than ${MAX_START} cells`);
      for (let k = 0; k < n; k++) cells.add(cell(x++, y));
    }
  }
  if (count) throw new NoShip("bad_rle", "the pattern ends with a number");
  return cells;
}

export function step(cells) {
  const near = new Map(), next = new Set();
  for (const c of cells) for (const d of AROUND) near.set(c + d, (near.get(c + d) || 0) + 1);
  for (const [c, n] of near) if (n === 3 || (n === 2 && cells.has(c))) next.add(c);
  return next;
}

export function box(cells) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const c of cells) {
    const [x, y] = place(c);
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

// Runs a pattern until its first shape is back somewhere else. `cells` is the size of its smallest
// generation, which is how spaceships are compared.
export function fly(first, work = MAX_WORK) {
  if (!first.size) throw new NoShip("empty", "the pattern has no living cell");
  const from = box(first);
  let now = first, cells = first.size, done = 0;
  for (let period = 1; ; period++) {
    now = step(now);
    if (!now.size) throw new NoShip("dies", `the pattern dies in generation ${period}`);
    if ((done += now.size) > work) throw new NoShip("not_back", `the first shape is not back after ${period} generations, where this check stops`);
    if (now.size === first.size) {
      const to = box(now), dx = to.left - from.left, dy = to.top - from.top, shift = dy * SIDE + dx;
      let same = true;
      for (const c of first) if (!now.has(c + shift)) { same = false; break; }
      if (same) {
        if (!dx && !dy) throw new NoShip("stays", `the pattern repeats after ${period} generations but stays where it is`);
        return { cells, period, dx, dy };
      }
    }
    cells = Math.min(cells, now.size);
  }
}

// The smallest whole step in the direction of flight, long side first: [3, 1], [1, 1] or [1, 0].
export function direction({ dx, dy }) {
  let a = Math.max(Math.abs(dx), Math.abs(dy)), b = Math.min(Math.abs(dx), Math.abs(dy));
  const pair = [a, b];
  while (b) [a, b] = [b, a % b];
  return pair.map((v) => v / a);
}

// The usual way to write a speed: (12,4)c/62.
export function speed({ dx, dy, period }) {
  const [a, b] = [Math.abs(dx), Math.abs(dy)].sort((s, t) => t - s);
  return b ? `(${a},${b})c/${period}` : `${a === 1 ? "" : a}c/${period}`;
}

// A small ship, found in 2016, for the page. A test checks these numbers.
export const COPPERHEAD = { rle: "b2o2b2o$3b2o$3b2o$obo2bobo$o6bo2$o6bo$b2o2b2o$2b4o2$3b2o$3b2o!", cells: 28, period: 10, dx: 0, dy: -1 };
