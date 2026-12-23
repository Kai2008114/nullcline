// Draws an answer to each candidate problem and checks it with the code that would judge a real one.
import { $, agentCard, bytes, el, onEnter, svg } from "/common.js";
import { CHECKS, primes } from "./check.js";
import { EXAMPLES, HUNDRED, K4, POINTS, THIRTEEN } from "./examples.js";

const SIZE = 400; // of every picture, in its own units
const TILT = 5.2, LOW = -58, HIGH = 26; // of the primes' picture

// The n-th part of a picture to appear
const nth = (node, n) => { node.style.setProperty("--i", n); return node; };

const draw = {
  hadamard(plate) {
    const { rows } = EXAMPLES.hadamard(), a = SIZE / rows.length;
    rows.forEach((row, y) => {
      const d = [...row.matchAll(/\++/g)].map((m) => `M${m.index * a} ${y * a}h${m[0].length * a}v${a}h${-m[0].length * a}z`).join("");
      plate.append(nth(svg("path", { class: "fill appears", d, "shape-rendering": "crispEdges" }), y));
    });
  },
  primes(plate) {
    // Tilted, or the dots would crowd along the diagonal. A tilt keeps straight lines straight.
    const p = primes(100).map((v, k) => v - TILT * (k + 1)), x = (k) => (k / 101) * SIZE, y = (v) => ((HIGH - v) / (HIGH - LOW)) * SIZE;
    for (const [n, [i, j]] of HUNDRED.entries()) { // from edge to edge of the picture
      const slope = (p[j - 1] - p[i - 1]) / (j - i), at = (k) => p[i - 1] + slope * (k - i), when = (v) => i + (v - p[i - 1]) / slope;
      const [a, b] = [when(LOW), when(HIGH)].sort((s, t) => s - t), from = Math.max(0, a), to = Math.min(101, b);
      plate.append(nth(svg("path", { class: "thin drawn", pathLength: 1, d: `M${x(from)} ${y(at(from))}L${x(to)} ${y(at(to))}` }), n));
    }
    p.forEach((v, k) => plate.append(svg("circle", { class: "dot", cx: x(k + 1), cy: y(v), r: 2.6 })));
  },
  sorting(plate) {
    // Bars of one layer that would overlap stand side by side.
    const layers = THIRTEEN.map((layer) => layer.reduce((columns, [i, j]) => {
      const free = columns.find((c) => c.every(([a, b]) => j < a || i > b));
      if (free) free.push([i, j]); else columns.push([[i, j]]);
      return columns;
    }, []));
    const gaps = layers.reduce((n, l) => n + l.length + 1, 0), dx = SIZE / gaps, y = (i) => 6 + (i * (SIZE - 80)) / 12; // room below for the button
    for (let i = 0; i < 13; i++) plate.append(svg("path", { class: "wire", d: `M0 ${y(i)}H${SIZE}` }));
    const values = svg("g", {}), bars = []; // bars: [x, i, j], from left to right
    plate.append(values);
    let x = dx;
    for (const layer of layers) {
      for (const column of layer) {
        for (const [i, j] of column) {
          bars.push([x, i, j]);
          plate.append(svg("path", { class: "bar", d: `M${x} ${y(i)}V${y(j)}` }));
          for (const k of [i, j]) plate.append(svg("circle", { class: "fill", cx: x, cy: y(k), r: 3.5 }));
        }
        x += dx;
      }
      x += dx;
    }
    // Thirteen numbers in random order run through the bars. A darker wire carries a larger number.
    const sort = () => {
      const row = Array.from({ length: 13 }, (_, v) => v), since = Array(13).fill(0), parts = [];
      for (let i = 12; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [row[i], row[j]] = [row[j], row[i]]; }
      const until = (i, end) => {
        const part = svg("path", { class: "value", pathLength: 1, d: `M${since[i]} ${y(i)}H${end}` });
        part.style.setProperty("--from", since[i] / SIZE);
        part.style.setProperty("--long", (end - since[i]) / SIZE);
        part.style.strokeOpacity = 0.08 + (0.92 * row[i]) / 12;
        parts.push(part);
        since[i] = end;
      };
      for (const [at, i, j] of bars) {
        until(i, at);
        until(j, at);
        if (row[i] > row[j]) [row[i], row[j]] = [row[j], row[i]];
      }
      for (let i = 0; i < 13; i++) until(i, SIZE);
      values.replaceChildren(...parts);
    };
    sort();
    const button = el("button", { type: "button", textContent: "Sort new numbers" });
    button.addEventListener("click", sort);
    $("sorting-plate").after(button);
  },
  circles(plate) {
    const { distance } = CHECKS.circles({ points: POINTS }), m = distance / 1e15, r = m / (2 + 2 * m), side = SIZE - 2;
    plate.append(svg("rect", { class: "edge", x: 1, y: 1, width: side, height: side }));
    for (const [n, [a, b]] of POINTS.entries()) {
      const at = (v) => 1 + side * (r + (v / 1e15) * (1 - 2 * r));
      plate.append(nth(svg("circle", { class: "ring grows", cx: at(a), cy: at(b), r: side * r }), n));
    }
  },
  magic(plate) {
    // Bremner's square: the seven squares are filled and written as squares.
    const { rows } = EXAMPLES.magic(), a = SIZE / 3, root = (x) => Math.round(Math.sqrt(x));
    rows.flat().forEach((x, k) => {
      const square = root(x) ** 2 === x, cx = (k % 3) * a, cy = Math.floor(k / 3) * a;
      const cell = svg("g", { class: square ? "cell square appears" : "cell appears" });
      cell.append(svg("rect", { x: cx + 3, y: cy + 3, width: a - 6, height: a - 6 }));
      const text = svg("text", { x: cx + a / 2, y: cy + a / 2, "text-anchor": "middle", "dominant-baseline": "central" });
      text.textContent = square ? `${root(x)}²` : String(x);
      cell.append(text);
      plate.append(nth(cell, k));
    });
  },
  krenn(plate) {
    // K4 with one colour for each of its three perfect matchings: solid, dark and dashed.
    const at = [[60, 60], [340, 60], [340, 340], [60, 340]], style = ["one", "two", "three"];
    for (const [n, [u, v, colour]] of K4.entries()) {
      plate.append(nth(svg("path", { class: `edge-${style[colour]} appears`, d: `M${at[u]}L${at[v]}` }), n));
    }
    for (const [x, y] of at) plate.append(svg("circle", { class: "vertex", cx: x, cy: y, r: 14 }));
  },
};

const say = {
  hadamard: (r) => `${r.order} by ${r.order}: all ${bytes(r.pairs)} pairs of rows agree in half of their places.`,
  primes: (r) => `All ${r.n} dots lie on ${r.lines} lines.`,
  sorting: (r) => `${r.size} bars sort all ${bytes(r.inputs)} rows of 0 and 1.`,
  circles: (r) => `${r.n} circles of radius ${(Math.floor(r.radius / 1000) / 1e12).toFixed(12)}, none overlapping.`,
  magic: (r) => `all ${r.of} lines have one sum, and ${r.squares} of the 9 numbers are squares. It is Bremner's square, so it wins nothing.`,
  krenn: (r) => `every one of the ${r.colourings} colourings has one colour, so ${r.n} vertices give dimension ${r.d}.`,
};

for (const key of Object.keys(CHECKS)) {
  const picture = svg("svg", { viewBox: `0 0 ${SIZE} ${SIZE}` });
  $(`${key}-plate`).append(picture);
  draw[key](picture);
  onEnter($(`${key}-plate`));
  const line = $(`${key}-checked`);
  try {
    line.textContent = `Checked: ${say[key](CHECKS[key](EXAMPLES[key]()))}`;
  } catch (err) {
    line.classList.add("failed");
    line.textContent = `The check failed: ${err.message}.`;
  }
}
agentCard($("agent"));
