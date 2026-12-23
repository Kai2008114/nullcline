// The survival map of Old Blue. map.json holds the end of every run; the page draws it, plays the
// first runs of the picked cell live, and can compute all of a cell again to compare.
import { $, agentCard, badge, el, getJson, svg, tabs } from "/common.js";
import { FOUNDERS, GENERATIONS, YOUNG, VERSION } from "./engine.js";

const SHOWN = 20, SPAN = 50; // runs in a chart, and its generations
const LAST = 0;               // the end of a run that lasted
const percent = (cell) => 100 * cell.ends.filter((e) => e === LAST).length / cell.ends.length;
const shade = (p) => Math.min(4, Math.floor(p / 20));
const middle = (list) => list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) / 2)];

let map, load = 7, picked = { young: 8, founders: 2 };
const find = (young, founders) => map.cells.find((c) => c.load === load && c.young === young && c.founders === founders);

// ---------------------------------------------------------------------------
// Runs in workers. A new job ends the one before it.

function player() {
  let workers = [];
  const stop = () => { for (const w of workers) w.terminate(); workers = []; };
  return { stop, play(settings, runs, { until, traced, onrun, onerror }) {
    stop();
    const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1, runs));
    let next = 0, done = 0;
    const mine = workers = Array.from({ length: count }, () => new Worker("/old-blue/worker.js", { type: "module" }));
    for (const w of mine) {
      const give = () => { if (next < runs) w.postMessage({ settings: { ...settings, seed: next++ }, until, traced }); };
      w.onerror = () => { if (workers === mine) { stop(); onerror(); } };
      w.onmessage = ({ data }) => {
        if (workers !== mine) return;
        done++;
        give();
        if (done === runs) stop();
        onrun(data, done);
      };
      give();
    }
  } };
}
const live = player(), checker = player(), own = player();

// ---------------------------------------------------------------------------
// Population size over time, one line for each run.

function chart(box, room, label) {
  const W = Math.max(220, box.clientWidth), H = 170, left = 34, bottom = 36, top = 8;
  const x = (g) => left + g / SPAN * (W - left - 8), y = (n) => H - bottom - n / room * (H - bottom - top);
  const plot = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
  for (const n of [0, room / 2, room]) plot.append(svg("line", { class: "axis", x1: left, x2: W - 8, y1: y(n), y2: y(n) }), svg("text", { x: left - 6, y: y(n) + 4, "text-anchor": "end" }, String(n)));
  for (const g of [0, SPAN / 2, SPAN]) plot.append(svg("text", { x: x(g), y: H - bottom + 16, "text-anchor": g === SPAN ? "end" : g ? "middle" : "start" }, String(g)));
  plot.append(svg("text", { x: (left + W) / 2, y: H - 3, "text-anchor": "middle" }, "Generation"));
  box.replaceChildren(plot);
  return (sizes, end) => {
    const gone = end !== LAST;
    plot.append(svg("polyline", { class: `run${gone ? " gone" : ""}`, points: sizes.map((n, g) => `${x(g).toFixed(1)},${y(n).toFixed(1)}`).join(" ") }));
    if (gone) { const a = x(sizes.length - 1), b = y(sizes.at(-1)); plot.append(svg("path", { class: "cross", d: `M${a - 3} ${b - 3}l6 6m0 -6l-6 6` })); }
  };
}

// ---------------------------------------------------------------------------

let nodes = [];
function drawMap() {
  const box = $("map"), W = box.clientWidth, left = 34, top = 24, gap = 2;
  const w = (W - left) / FOUNDERS.length, h = Math.min(56, Math.max(38, w * 0.72)), H = top + h * YOUNG.length + 42;
  const rows = [...YOUNG].reverse(), plot = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": "Share of populations that last, by founders and young per pair" });
  plot.append(svg("text", { x: 0, y: 12 }, "Young per pair that grow up without harm"));
  plot.append(svg("text", { x: left + (W - left) / 2, y: H - 6, "text-anchor": "middle" }, "Founders"));
  FOUNDERS.forEach((n, c) => plot.append(svg("text", { x: left + (c + 0.5) * w, y: top + h * rows.length + 17, "text-anchor": "middle" }, String(n))));
  nodes = [];
  rows.forEach((young, row) => {
    plot.append(svg("text", { x: left - 8, y: top + (row + 0.5) * h + 4, "text-anchor": "end" }, String(young)));
    FOUNDERS.forEach((founders, column) => {
      const p = Math.round(percent(find(young, founders))), node = svg("g", { class: `shade s${shade(p)}`, role: "button",
        "aria-label": `${founders} founders, ${young} young per pair: ${p}% last` });
      node.append(svg("rect", { x: left + column * w + gap, y: top + row * h + gap, width: w - 2 * gap, height: h - 2 * gap, rx: 3 }),
        svg("text", { x: left + (column + 0.5) * w, y: top + (row + 0.5) * h + 5 }, `${p}${W > 420 ? "%" : ""}`));
      node.addEventListener("click", () => pick(young, founders));
      node.addEventListener("focus", () => pick(young, founders));
      node.style.setProperty("--i", column + rows.length - 1 - row); // a wave from the lower left
      plot.append(node);
      nodes.push({ node, young, founders, row, column, p });
    });
  });
  // The endling line runs between neighbours of which one mostly lasts and the other does not.
  const lasts = (row, column) => nodes[row * FOUNDERS.length + column].p >= 50;
  let line = "";
  for (let row = 0; row < rows.length; row++) for (let column = 0; column < FOUNDERS.length; column++) {
    const a = left + column * w, b = top + row * h;
    if (column + 1 < FOUNDERS.length && lasts(row, column) !== lasts(row, column + 1)) line += `M${a + w} ${b}v${h}`;
    if (row + 1 < rows.length && lasts(row, column) !== lasts(row + 1, column)) line += `M${a} ${b + h}h${w}`;
  }
  plot.append(svg("path", { class: "endling", d: line || "M0 0" }));
  box.replaceChildren(plot);
  mark();
}

function mark() {
  for (const { node, young, founders } of nodes) {
    const on = young === picked.young && founders === picked.founders;
    node.setAttribute("aria-pressed", String(on));
    node.setAttribute("tabindex", on ? 0 : -1);
  }
}

function drawTable() {
  $("table").tHead.rows[0].replaceChildren(el("th", { textContent: "Young per pair" }), ...FOUNDERS.map((n) => el("th", { className: "num", textContent: `${n} founders` })));
  $("table").tBodies[0].replaceChildren(...[...YOUNG].reverse().map((young) => el("tr", {}, el("td", { textContent: young }),
    ...FOUNDERS.map((n) => el("td", { className: "num", textContent: `${Math.round(percent(find(young, n)))}%` })))));
}

const fact = (name, value) => el("div", {}, el("dt", { textContent: name }), el("dd", { textContent: value }));

function inspect() {
  const { young, founders } = picked, cell = find(young, founders), gone = cell.ends.filter((e) => e !== LAST);
  $("cell-title").textContent = `${founders} founders, ${young} young per pair`;
  $("cell-facts").replaceChildren(
    fact(`Last ${GENERATIONS} generations`, `${cell.ends.length - gone.length} of ${cell.ends.length}`),
    ...(gone.length ? [fact("Half of the others are gone after", middle(gone) === 1 ? "1 generation" : `${middle(gone)} generations`)] : []));
  $("check").disabled = false;
  $("check").textContent = `Run all ${cell.ends.length} again and compare`;
  $("check-note").textContent = "";
  checker.stop();
  $("runs-note").textContent = `${SHOWN} of the runs, played now in your browser: population size over the first ${SPAN} generations. A cross is an end.`;
  const add = chart($("runs"), map.room, `Population size over ${SPAN} generations in ${SHOWN} runs`);
  live.play({ load, young, founders }, SHOWN, { until: SPAN, traced: true, onrun: ({ sizes, end }) => add(sizes, end),
    onerror: () => { $("runs-note").textContent = "The runs could not be played in this browser."; } });
}

function pick(young, founders) {
  if (picked.young === young && picked.founders === founders) return;
  picked = { young, founders };
  mark();
  inspect();
}

$("map").addEventListener("keydown", (event) => {
  const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key];
  const from = nodes.find((n) => n.node === document.activeElement);
  if (!step || !from) return;
  event.preventDefault();
  nodes.find((n) => n.column === from.column + step[0] && n.row === from.row + step[1])?.node.focus();
});

$("check").addEventListener("click", () => {
  const { young, founders } = picked, cell = find(young, founders), note = $("check-note"), different = [];
  $("check").disabled = true;
  note.textContent = "Starting…";
  checker.play({ load, young, founders }, cell.ends.length, {
    onrun({ seed, end }, done) {
      if (end !== cell.ends[seed]) different.push(seed);
      if (done < cell.ends.length) note.textContent = `${done} of ${cell.ends.length} runs done, ${different.length ? `${different.length} different` : "all the same so far"}.`;
      else {
        note.textContent = different.length ? `${different.length} runs differ from the published map. Please report this on GitHub.` : `Checked. All ${cell.ends.length} runs end exactly as published.`;
        $("check").disabled = false;
      }
    },
    onerror() { note.textContent = "The runs could not be played in this browser."; $("check").disabled = false; },
  });
});

function drawLegend() {
  const item = (className, text) => el("li", {}, el("i", { className }), text);
  $("legend").replaceChildren(...["0–19%", "20–39%", "40–59%", "60–79%", "80–100%"].map((text, i) => item(`s${i}`, text)),
    item("endling-key", "Endling line: half of the populations last"));
}

// ---------------------------------------------------------------------------
// An animal of one's own.

const FIELDS = { founders: "", young: "", load: "", room: " animals" };
const value = (name) => Number($(`own-${name}`).value);
function readOwn() {
  if (value("founders") > value("room")) $("own-founders").value = value("room");
  for (const [name, unit] of Object.entries(FIELDS)) $(`own-${name}-value`).textContent = `${value(name)}${unit}`;
}
$("own").addEventListener("input", readOwn);
$("own-run").addEventListener("click", () => {
  const settings = { founders: value("founders"), young: value("young"), load: value("load"), room: value("room") }, runs = 100;
  const add = chart($("own-chart"), settings.room, `Population size over ${SPAN} generations in ${SHOWN} runs`);
  let lasted = 0;
  $("own-result").textContent = "Starting…";
  own.play(settings, runs, { traced: true,
    onrun({ seed, end, sizes }, done) {
      if (end === LAST) lasted++;
      if (seed < SHOWN) add(sizes.slice(0, SPAN + 1), end !== LAST && end <= SPAN ? end : LAST);
      $("own-result").textContent = done < runs ? `${done} of ${runs} runs done, ${lasted} lasted.`
        : `${lasted} of ${runs} populations lasted ${GENERATIONS} generations. Chance alone can move this by up to about 10. The chart shows ${SHOWN} of them over the first ${SPAN}.`;
    },
    onerror() { $("own-result").textContent = "The runs could not be played in this browser."; } });
});

// ---------------------------------------------------------------------------

const choose = tabs($("loads"), (chosen) => {
  load = Number(chosen);
  if (!map) return;
  $("map").classList.add("wave");
  drawMap();
  drawTable();
  inspect();
});
let width = innerWidth;
addEventListener("resize", () => {
  if (map && innerWidth !== width) { $("map").classList.remove("wave"); drawMap(); }
  width = innerWidth;
});

agentCard($("agent"));
readOwn();
try {
  const loaded = await getJson("/old-blue/map.json");
  if (loaded.version !== VERSION) throw new Error("the map and the engine have different versions");
  map = loaded;
  badge($("state"), "Complete");
  const runs = map.cells.length * map.runs;
  $("status").className = "pulse";
  $("status").textContent = `${map.cells.length} cells with ${map.runs} runs each, ${runs.toLocaleString("en-US")} populations in all.`;
  drawLegend();
  choose("7");
} catch {
  badge($("state"), "Offline");
  $("status").className = "pulse off";
  $("status").textContent = "The map could not be loaded. Reload the page to try again.";
}
