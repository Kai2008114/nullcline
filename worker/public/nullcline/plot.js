// The plot on /nullcline: two formulas and a window in, nullclines, arrows, equilibria and paths out.
import { $, el, svg } from "/common.js";
import { MOST, equilibria, parse, path, zeroCurve } from "/nullcline/system.js";

const EXAMPLES = {
  competition: ["x(3 - x - 2y)", "y(2 - x - y)", 0, 4, 0, 3],
  predator: ["x(1 - x/4) - x y/(1 + x)", "y(0.5x/(1 + x) - 0.25)", 0, 4.5, 0, 2.7],
  neuron: ["x - x^3/3 - y + 0.5", "0.08(x + 0.7 - 0.8y)", -3, 3, -2, 3],
  pendulum: ["y", "-sin(x) - 0.3y", -7, 7, -3, 3],
};
const WIDTH = 640, HEIGHT = 480, LEFT = 44, TOP = 12, RIGHT = 12, BOTTOM = 34;
const plot = $("plot"), note = $("plot-note"), rows = $("equilibria"), empty = $("no-equilibria");
const inputs = ["f", "g", "x0", "x1", "y0", "y1"].map($);
let now = null, starts = [];

const X = (x) => LEFT + ((x - now.view.x0) / (now.view.x1 - now.view.x0)) * (WIDTH - LEFT - RIGHT);
const Y = (y) => HEIGHT - BOTTOM - ((y - now.view.y0) / (now.view.y1 - now.view.y0)) * (HEIGHT - TOP - BOTTOM);
const short = (n) => String(Number(n.toFixed(3)) + 0).replace("-", "−");
const points = (list) => list.map(([x, y], i) => `${i ? "L" : "M"}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join("");

function ticks(from, to) {
  const rough = (to - from) / 6, unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= rough), list = [];
  for (let k = Math.ceil(from / step - 1e-9); k * step <= to + 1e-9 * step; k++) list.push(k * step);
  return list;
}

function arrows() {
  const { f, g, view } = now, across = 18, down = 14, group = svg("g", { class: "arrows" });
  for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) {
    const x = view.x0 + ((i + 0.5) / across) * (view.x1 - view.x0), y = view.y0 + ((j + 0.5) / down) * (view.y1 - view.y0);
    const u = X(view.x0 + f(x, y)) - X(view.x0), v = Y(view.y0 + g(x, y)) - Y(view.y0), size = Math.hypot(u, v);
    if (!(size > 0) || !Number.isFinite(size)) continue;
    const turn = (Math.atan2(v, u) * 180) / Math.PI;
    group.append(svg("path", { d: "M-8 0H7M3 -3.5L7 0L3 3.5", transform: `translate(${X(x).toFixed(1)} ${Y(y).toFixed(1)}) rotate(${turn.toFixed(1)})` }));
  }
  return group;
}

function walk([x, y]) {
  const list = path(now.f, now.g, now.view, x, y);
  return [svg("path", { class: "walk", d: points(list) }), svg("circle", { class: "walk-start", cx: X(x), cy: Y(y), r: 4 })];
}

function draw() {
  const { view, curves, rest } = now, axes = svg("g", { class: "axes" });
  for (const t of ticks(view.x0, view.x1)) {
    axes.append(svg("path", { d: `M${X(t)} ${TOP}V${HEIGHT - BOTTOM}` }), svg("text", { x: X(t), y: HEIGHT - BOTTOM + 20, "text-anchor": "middle" }, short(t)));
  }
  for (const t of ticks(view.y0, view.y1)) {
    axes.append(svg("path", { d: `M${LEFT} ${Y(t)}H${WIDTH - RIGHT}` }), svg("text", { x: LEFT - 8, y: Y(t) + 4, "text-anchor": "end" }, short(t)));
  }
  const inside = svg("g", { "clip-path": "url(#plot-area)" });
  inside.append(arrows(), ...curves.map((pieces, i) => svg("path", {
    class: i ? "y-still" : "x-still", d: pieces.map(([a, b, c, d]) => points([[a, b], [c, d]])).join(""),
  })), ...starts.flatMap(walk));
  const clip = svg("clipPath", { id: "plot-area" });
  clip.append(svg("rect", { x: LEFT - 3, y: TOP - 3, width: WIDTH - LEFT - RIGHT + 6, height: HEIGHT - TOP - BOTTOM + 6 }));
  plot.replaceChildren(clip, axes, inside, ...(rest ?? []).map((e) => svg("circle", {
    class: e.stable ? "rest stable" : "rest", cx: X(e.x), cy: Y(e.y), r: 6.5,
  })));
}

function table() {
  const { rest } = now, word = (e) => (e.stable === null ? e.kind : e.kind === "saddle" ? "saddle, unstable" : `${e.stable ? "stable" : "unstable"} ${e.kind}`);
  rows.replaceChildren(...(rest ?? []).map((e) => el("tr", {}, el("td", { textContent: short(e.x) }), el("td", { textContent: short(e.y) }), el("td", { textContent: word(e) }))));
  $("equilibria-table").hidden = !rest?.length;
  empty.hidden = Boolean(rest?.length);
  empty.textContent = rest ? "No equilibrium in this window." : `More than ${MOST} equilibria in this window, or a whole curve of them. Choose a smaller window to list them.`;
}

function read() {
  const wrong = (input, text) => { input.setAttribute("aria-invalid", "true"); note.textContent = text; };
  for (const input of inputs) input.removeAttribute("aria-invalid");
  const rates = [];
  for (const input of inputs.slice(0, 2)) {
    try { rates.push(parse(input.value)); } catch (error) { return wrong(input, `d${input.id === "f" ? "x" : "y"}/dt: ${error.message}`); }
  }
  const [x0, x1, y0, y1] = inputs.slice(2).map((input) => (input.value.trim() ? Number(input.value.replace("−", "-")) : NaN));
  for (const [from, to, name, input] of [[x0, x1, "x", $("x0")], [y0, y1, "y", $("y0")]]) {
    if (!(to - from >= 1e-6 && to - from <= 1e6 && Math.abs(from) <= 1e6)) return wrong(input, `The window for ${name} needs two numbers, the smaller one first.`);
  }
  const [f, g] = rates, view = { x0, x1, y0, y1 };
  now = { f, g, view, curves: [zeroCurve(f, view), zeroCurve(g, view)], rest: equilibria(f, g, view) };
  starts = starts.filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  const missing = now.curves.flatMap((c, i) => (c.length ? [] : [i ? "y" : "x"]));
  note.textContent = missing.length ? `No ${missing.join("- and no ")}-nullcline in this window.` : "Click the plot to follow one starting point forward in time.";
  draw();
  table();
}

function example(name) {
  EXAMPLES[name].forEach((value, i) => { inputs[i].value = value; });
  starts = [];
  read();
}

let wait;
for (const input of inputs) input.addEventListener("input", () => { clearTimeout(wait); $("example").value = ""; wait = setTimeout(read, 250); });
$("example").addEventListener("change", (event) => event.target.value && example(event.target.value));
$("clear").addEventListener("click", () => { starts = []; draw(); });
function add(x, y) { starts = [...starts.slice(-7), [x, y]]; draw(); }
$("add").addEventListener("click", () => {
  const { x0, x1, y0, y1 } = now.view;
  add(x0 + Math.random() * (x1 - x0), y0 + Math.random() * (y1 - y0));
});
plot.addEventListener("click", (event) => {
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(plot.getScreenCTM().inverse()), { x0, x1, y0, y1 } = now.view;
  const x = x0 + ((p.x - LEFT) / (WIDTH - LEFT - RIGHT)) * (x1 - x0), y = y0 + ((HEIGHT - BOTTOM - p.y) / (HEIGHT - TOP - BOTTOM)) * (y1 - y0);
  if (x >= x0 && x <= x1 && y >= y0 && y <= y1) add(x, y);
});
$("example").value = "competition"; // a browser may have kept other values from the last visit
example("competition");
add(0.4, 0.2);
add(3.6, 2.6);
