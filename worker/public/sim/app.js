// Phase maps of the simulation cause: two 5 x 5 x 2 x 2 grids, each drawn as four
// small maps. grid.json (from worker/seed_tasks.py) lists every cell; the API
// returns the verified ones, and how many results each open one has.
import { $, agentCard, badge, bytes, el, everyMinute, getJson, now, svg, tabs, when } from "/common.js";
import { showMove, simMove } from "/next.js";

const NAMES = {
  initial_pop: "Initial population",
  radiation_mut_mult: "Mutation rate, multiple of Earth's",
  selection_strength: "Selection strength",
  inbreeding_depression_B: "Inbreeding load B",
  warming_rate_c_per_century: "Warming, °C per century",
  heritability_h2: "Heritability h²",
  ph_drop: "pH drop",
  dispersal_rate: "Dispersal rate",
  generations: "Generations",
};
// Phases run from the worst outcome to the best, in the order of the API.
const SCENARIOS = {
  "mars-038g-human": {
    about: "A small founder population under raised mutation. Larger founder groups are higher up, more mutation is further right.",
    x: "radiation_mut_mult", y: "initial_pop", across: "selection_strength", down: "inbreeding_depression_B",
    phases: { extinct: "Extinct", bottleneck_fragile: "Survives a bottleneck, fragile", adapted_stable: "Adapted, stable" },
  },
  "ocean-plus4c": {
    about: "A food chain in warming, acidifying water. Populations that can evolve faster are higher up, faster warming is further right.",
    x: "warming_rate_c_per_century", y: "heritability_h2", across: "ph_drop", down: "dispersal_rate",
    phases: { total_collapse: "Total collapse", trophic_shift: "Food web shifts", coexistence_adapted: "Adapted, all coexist" },
  },
};
const MARKS = ["\u00d7", "\u2013", "\u25cf"];
const HALF = "\u00bd"; // one of the two results that a cell needs

const key = (params) => JSON.stringify(Object.keys(params).sort().map((k) => [k, params[k]]));
const label = (value) => (Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, ""));

let grid;                 // grid.json
let current;              // scenario id
const verified = {};      // scenario id -> Map(key -> point), absent until loaded
const failed = {};        // scenario id -> true after a request that brought nothing
const picked = {};        // scenario id -> task id
const received = new Map(); // open task id -> number of results

const missing = () => (failed[current] ? "Results could not be loaded" : "Loading cell status\u2026");

function stateOf(cell) {
  const point = verified[current]?.get(key(cell.params));
  const phase = point ? Object.keys(SCENARIOS[current].phases).indexOf(point.phase_label) : -1;
  if (point) return { point, phase, text: SCENARIOS[current].phases[point.phase_label] ?? point.phase_label };
  if (!verified[current]) return { phase, text: missing() };
  return { phase, text: received.has(cell.task_id) ? "Open, first result is in" : "Open" };
}

function paint(node, cell) {
  const { point, phase, text } = stateOf(cell);
  node.setAttribute("class", `cell${point ? ` phase-${phase}` : received.has(cell.task_id) ? " received" : ""}`);
  node.lastChild.textContent = point ? MARKS[phase] ?? "?" : received.get(cell.task_id) === 1 ? HALF : "";
  const { x, y, across, down } = SCENARIOS[current];
  node.setAttribute("aria-label", `${[y, x, across, down].map((k) => `${NAMES[k]} ${label(cell.params[k])}`).join(", ")}: ${text}`);
  node.setAttribute("aria-pressed", String(picked[current] === cell.task_id));
  node.setAttribute("tabindex", picked[current] === cell.task_id ? 0 : -1);
}

let nodes = []; // [{ node, cell, column, row }] over all four maps
function drawMaps() {
  const { x, y, across, down } = SCENARIOS[current];
  const { grid: values, cells } = grid[current];
  nodes = [];
  const figures = [];
  values[down].forEach((d, downAt) => values[across].forEach((a, acrossAt) => {
    const box = el("div");
    const caption = el("figcaption", {}, `${NAMES[across]} ${label(a)}`, el("span", { textContent: `${NAMES[down]} ${label(d)}` }));
    figures.push({ figure: el("figure", {}, caption, box), box, a, d, acrossAt, downAt });
  }));
  $("maps").replaceChildren(...figures.map((f) => f.figure));
  // One unit is one pixel, so the labels stay readable on a phone.
  const W = figures[0].box.clientWidth, left = W < 220 ? 36 : 42, gap = 2;
  const size = (W - left) / 5, top = 20, H = top + size * 5 + 40;
  for (const { box, a, d, acrossAt, downAt } of figures) {
    const map = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group",
      "aria-label": `${NAMES[across]} ${label(a)}, ${NAMES[down]} ${label(d)}` });
    const rows = [...values[y]].reverse();
    map.append(svg("text", { x: 0, y: 12 }, NAMES[y]));
    rows.forEach((v, row) => map.append(svg("text", { x: left - 6, y: top + (row + 0.5) * size + 4, "text-anchor": "end" }, label(v))));
    values[x].forEach((v, column) => map.append(svg("text", { x: left + (column + 0.5) * size, y: top + 5 * size + 16, "text-anchor": "middle" }, label(v))));
    if (W >= 220) map.append(svg("text", { x: left + 2.5 * size, y: top + 5 * size + 34, "text-anchor": "middle" }, NAMES[x]));
    rows.forEach((yValue, row) => values[x].forEach((xValue, column) => {
      const cell = cells.find(({ params: p }) => p[x] === xValue && p[y] === yValue && p[across] === a && p[down] === d);
      const node = svg("g", { role: "button" });
      node.append(
        svg("rect", { x: left + column * size + gap, y: top + row * size + gap, width: size - 2 * gap, height: size - 2 * gap, rx: 3, "pointer-events": "all" }),
        svg("text", { x: left + (column + 0.5) * size, y: top + (row + 0.5) * size + 5 }));
      node.addEventListener("click", () => pick(cell));
      node.addEventListener("focus", () => pick(cell));
      node.style.setProperty("--i", column + 4 - row + acrossAt * 3 + downAt * 3); // a wave from the lower left
      map.append(node);
      nodes.push({ node, cell, column: acrossAt * 5 + column, row: downAt * 5 + row });
    }));
    box.append(map);
  }
}

function repaint() {
  for (const { node, cell } of nodes) paint(node, cell);
}

const fact = (name, value, className = "") => el("div", {}, el("dt", { textContent: name }), el("dd", { className }, value));

function inspect() {
  const { cells, engine_version: version } = grid[current];
  const cell = cells.find((c) => c.task_id === picked[current]);
  const { point, text } = stateOf(cell);
  const count = received.get(cell.task_id);
  const consensus = point ? "Verified: two accounts agree"
    : !verified[current] ? (failed[current] ? "Unknown until the results load" : "Loading\u2026")
      : count === 1 ? "Open: the first result is in, and one that matches is missing" : count ? `Open: ${count} results, no agreement yet` : "Open: needs two matching results";
  $("cell-title").textContent = point ? text : verified[current] ? "Not verified yet" : missing();
  $("cell-facts").replaceChildren(
    fact("Consensus", consensus),
    ...(point ? [fact("Phase", point.phase_label)] : []),
    ...Object.keys(cell.params).map((k) => fact(NAMES[k] ?? k, bytes(cell.params[k]))),
    fact("Seed", String(point?.seed ?? cell.seed)),
    fact("Engine version", point?.engine_version ?? version),
    ...(point ? [fact("Verified", when(point.verified_at))] : []),
    ...(point?.discovered_by ? [fact("First found by", `@${point.discovered_by}`)] : []),
    fact("Task", cell.task_id),
    ...(point ? [fact("State hash", point.state_hash, "hash")] : []));
}

function pick(cell) {
  if (picked[current] === cell.task_id) return;
  picked[current] = cell.task_id;
  repaint();
  inspect();
}

$("maps").addEventListener("keydown", (event) => {
  const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key];
  const from = nodes.find((n) => n.node === document.activeElement);
  if (!step || !from) return;
  event.preventDefault();
  nodes.find((n) => n.column === from.column + step[0] && n.row === from.row + step[1])?.node.focus();
});

function drawLegend() {
  const points = [...(verified[current]?.values() ?? [])];
  const item = (className, mark, text) => el("li", {}, el("i", { className, textContent: mark }), text);
  $("legend").replaceChildren(
    ...Object.entries(SCENARIOS[current].phases).map(([id, name], i) => item(`phase-${i}`, MARKS[i],
      `${name} (${verified[current] ? points.filter((p) => p.phase_label === id).length : "\u2013"})`)),
    item("received", HALF, "First result is in, waiting for a second"), item("none", "", "Not verified yet"));
}

function drawTable() {
  const points = [...(verified[current]?.values() ?? [])];
  const names = Object.keys(grid[current].grid);
  $("points").hidden = points.length === 0;
  $("points-empty").hidden = points.length > 0;
  $("points-empty").textContent = verified[current] ? "No cell of this map is verified yet." : missing();
  $("points").tHead.rows[0].replaceChildren(...names.map((k) => el("th", { textContent: NAMES[k] })), el("th", { textContent: "Phase" }));
  $("points").tBodies[0].replaceChildren(...points.map((p) => el("tr", {},
    ...names.map((k) => el("td", { textContent: label(p.params[k]) })), el("td", { textContent: p.phase_label }))));
}

function draw() {
  if (!nodes.length) drawMaps();
  repaint();
  inspect();
  drawLegend();
  drawTable();
}

async function load() {
  if (!grid) return;
  const scenario = current;
  const [map, summary] = await Promise.allSettled([getJson(`/api/phase-map?scenario=${scenario}`), getJson("/api/summary")]);
  if (map.status === "fulfilled") {
    verified[scenario] = new Map(map.value.points.map((p) => [key(p.params), p]));
    for (const w of map.value.waiting) received.set(w.task_id, w.results);
  }
  failed[scenario] = map.status !== "fulfilled";
  if (summary.status === "fulfilled") {
    showMove($("next"), simMove(summary.value.progress));
    for (const p of summary.value.progress) {
      const count = p.kind === "compute" && $(`count-${p.scenario_id}`);
      if (count) count.textContent = p.waiting ? `${bytes(p.waiting)} waiting for a second run, ${bytes(p.verified)} verified` : `${bytes(p.verified)} / ${bytes(p.total)} verified`;
    }
  }
  else if (!$("next").dataset.text) showMove($("next"), "");
  if (scenario !== current) return; // another tab was chosen meanwhile
  const ok = map.status === "fulfilled";
  if (ok || !verified[scenario]) badge($("state"), ok ? "Live" : "Offline");
  $("status").classList.toggle("off", !ok);
  $("status").classList.remove("loading");
  $("status").replaceChildren(...(ok ? ["Loaded ", when(now()), ". Refreshes every minute."]
    : ["Results could not be loaded. The page tries again every minute."]));
  draw();
}

const choose = tabs($("scenarios"), (scenario) => {
  if (scenario === current) return;
  current = scenario;
  $("about").textContent = SCENARIOS[scenario].about;
  if (location.hash !== "#run") history.replaceState(null, "", `#${scenario}`);
  if (!grid) return;
  if (!verified[scenario]) {
    failed[scenario] = false;
    $("status").className = "pulse loading";
    $("status").textContent = "Loading results";
  }
  show();
  load();
});

function show() {
  picked[current] ??= grid[current].cells[0].task_id;
  nodes = [];
  $("maps").classList.add("wave");
  draw();
}

const fromAddress = () => (Object.hasOwn(SCENARIOS, location.hash.slice(1)) ? location.hash.slice(1) : current ?? "mars-038g-human");
addEventListener("hashchange", () => choose(fromAddress()));
let width = innerWidth;
addEventListener("resize", () => {
  if (grid && innerWidth !== width) {
    $("maps").classList.remove("wave");
    drawMaps();
    repaint();
  }
  width = innerWidth;
});

agentCard($("agent"), $("commands").textContent);
try {
  choose(fromAddress());
  grid = await getJson("/sim/grid.json");
  show();
  if (location.hash === "#run") $("run").scrollIntoView(); // the maps have just pushed it down
  everyMinute(load);
} catch {
  $("maps").hidden = true; // with the room kept for them
  $("status").className = "pulse off";
  $("status").textContent = "The map could not be loaded. Reload the page to try again.";
}
