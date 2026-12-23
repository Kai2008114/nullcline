// Draws an answer to each candidate problem and checks it with the code that would judge a real one.
import { $, agentCard, bytes, el, svg } from "/common.js";
import { CHECKS, parseRle, place, primes, step } from "./check.js";
import { COPPERHEAD, EXAMPLES, HUNDRED, POINTS, THIRTEEN } from "./examples.js";

const SIZE = 400; // of every picture, in its own units
const TILT = 5.2, LOW = -58, HIGH = 26; // of the primes' picture

const draw = {
  hadamard(plate) {
    const { rows } = EXAMPLES.hadamard(), a = SIZE / rows.length;
    const d = rows.flatMap((row, y) => [...row.matchAll(/\++/g)].map((m) => `M${m.index * a} ${y * a}h${m[0].length * a}v${a}h${-m[0].length * a}z`)).join("");
    plate.append(svg("path", { class: "fill", d, "shape-rendering": "crispEdges" }));
  },
  primes(plate) {
    // Tilted, or the dots would crowd along the diagonal. A tilt keeps straight lines straight.
    const p = primes(100).map((v, k) => v - TILT * (k + 1)), x = (k) => (k / 101) * SIZE, y = (v) => ((HIGH - v) / (HIGH - LOW)) * SIZE;
    for (const [i, j] of HUNDRED) { // from edge to edge of the picture
      const slope = (p[j - 1] - p[i - 1]) / (j - i), at = (k) => p[i - 1] + slope * (k - i), when = (v) => i + (v - p[i - 1]) / slope;
      const [a, b] = [when(LOW), when(HIGH)].sort((s, t) => s - t), from = Math.max(0, a), to = Math.min(101, b);
      plate.append(svg("path", { class: "thin", d: `M${x(from)} ${y(at(from))}L${x(to)} ${y(at(to))}` }));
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
    const gaps = layers.reduce((n, l) => n + l.length + 1, 0), dx = SIZE / gaps, y = (i) => 10 + (i * (SIZE - 20)) / 12;
    for (let i = 0; i < 13; i++) plate.append(svg("path", { class: "wire", d: `M0 ${y(i)}H${SIZE}` }));
    let x = dx;
    for (const layer of layers) {
      for (const column of layer) {
        for (const [i, j] of column) {
          plate.append(svg("path", { class: "bar", d: `M${x} ${y(i)}V${y(j)}` }));
          for (const k of [i, j]) plate.append(svg("circle", { class: "fill", cx: x, cy: y(k), r: 3.5 }));
        }
        x += dx;
      }
      x += dx;
    }
  },
  circles(plate) {
    const { distance } = CHECKS.circles({ points: POINTS }), m = distance / 1e15, r = m / (2 + 2 * m), side = SIZE - 2;
    plate.append(svg("rect", { class: "edge", x: 1, y: 1, width: side, height: side }));
    for (const [a, b] of POINTS) {
      const at = (v) => 1 + side * (r + (v / 1e15) * (1 - 2 * r));
      plate.append(svg("circle", { class: "ring", cx: at(a), cy: at(b), r: side * r }));
    }
  },
  life(plate) {
    const WIDE = 36, a = SIZE / WIDE, path = svg("path", { class: "fill" });
    let cells = parseRle(COPPERHEAD), timer;
    const show = () => path.setAttribute("d", [...cells].map((c) => {
      const [x, y] = place(c), at = (v) => (((v + 14) % WIDE) + WIDE) % WIDE; // leaves at one edge, comes back at the other
      return `M${at(x) * a + 0.5} ${at(y) * a + 0.5}h${a - 1}v${a - 1}h${1 - a}z`;
    }).join(""));
    plate.append(path);
    show();
    const button = el("button", { type: "button" });
    const run = (on) => {
      clearInterval(timer);
      timer = on && setInterval(() => { if (!document.hidden) { cells = step(cells); show(); } }, 120);
      button.textContent = on ? "Pause" : "Play";
    };
    button.addEventListener("click", () => run(!timer));
    run(!matchMedia("(prefers-reduced-motion: reduce)").matches);
    $("life-plate").after(button); // not inside, because the picture is one image to a screen reader
  },
};

const say = {
  hadamard: (r) => `${r.order} by ${r.order}: all ${bytes(r.pairs)} pairs of rows agree in half of their places.`,
  life: (r) => `${r.cells} cells: the same shape one cell further after ${r.period} generations.`,
  primes: (r) => `All ${r.n} dots lie on ${r.lines} lines.`,
  sorting: (r) => `${r.size} bars sort all ${bytes(r.inputs)} rows of 0 and 1.`,
  circles: (r) => `${r.n} circles of radius ${(Math.floor(r.radius / 1000) / 1e12).toFixed(12)}, none overlapping.`,
};

for (const key of Object.keys(CHECKS)) {
  const picture = svg("svg", { viewBox: `0 0 ${SIZE} ${SIZE}` });
  $(`${key}-plate`).append(picture);
  draw[key](picture);
  const line = $(`${key}-checked`);
  try {
    line.textContent = `Checked: ${say[key](CHECKS[key](EXAMPLES[key]()))}`;
  } catch (err) {
    line.classList.add("failed");
    line.textContent = `The check failed: ${err.message}.`;
  }
}
agentCard($("agent"));
