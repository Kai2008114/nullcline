import { $, agentCard, badge, el, everyMinute, getJson, now, utc } from "/common.js";
import { COLS, DISASTERS, INNOVATIONS, REGIONS, ROWS } from "./engine.js";
import { describe, person } from "./chronicle.js";

const LIVE = "https://nullcline-live.taiwancapex.com/world.json"; // a file in R2: costs no Worker requests
const load = () => (location.hostname === "nullcline.taiwancapex.com" ? getJson(LIVE).catch(() => getJson("/api/world")) : getJson("/api/world"));
const color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const signed = (x) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(1)}`;

let data, species, lanes, shown = null, chosen = null, replaying = false;

// ---------------------------------------------------------------------------
// Drawing

function fit(canvas) {
  const scale = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const g = canvas.getContext("2d");
  g.setTransform(scale, 0, 0, scale, 0, 0);
  return [g, w, h];
}

function drawMap() {
  const f = shown ?? data.frame, [g, w, h] = fit($("map")), cw = w / COLS, ch = h / ROWS, ink = [0, 1, 2].map((k) => color(`--g${k}`)), size = Math.min(cw, ch);
  for (let r = 0; r < REGIONS; r++) {
    const x = r % COLS * cw, y = Math.floor(r / COLS) * ch;
    g.fillStyle = color(f.temp[r] < -6 ? "--ice" : f.land[r] ? "--land" : "--sea");
    g.fillRect(x + 1, y + 1, cw - 2, ch - 2);
    for (let k = 0; k < 3; k++) {
      const m = f.mass[r * 3 + k];
      if (!m) continue;
      g.fillStyle = ink[k];
      g.beginPath();
      g.arc(x + cw * [.32, .7, .62][k], y + ch * [.45, .33, .74][k], Math.min(.26, .24 * Math.sqrt(m)) * size + 1, 0, 7);
      g.fill();
    }
  }
  $("map-epoch").textContent = `after epoch ${f.epoch.toLocaleString("en-US")}`;
}

const LEFT = 36, RIGHT = 8;
const span = () => Math.max(20, data.world.epoch);
const X = (epoch, w) => LEFT + epoch / span() * (w - LEFT - RIGHT);

function bands(g, w, h) {
  g.fillStyle = color("--band");
  const events = data.history.map((s) => s[5] && s[5] !== "bloom");
  for (let i = 0, from = -1; i <= events.length; i++) {
    if (events[i] && from < 0) from = i;
    if (!events[i] && from >= 0) { g.fillRect(X(from + 1, w), 0, Math.max(1.5, X(i + 1, w) - X(from + 1, w)), h); from = -1; }
  }
}

// A species gets the free line nearest to its parent's.
function layOut() {
  lanes = [];
  for (const s of species) {
    s.lane = -1;
    if ((s.died ?? data.world.epoch) - s.born < 5 && s.parent !== null) continue;
    const near = s.parent === null ? 0 : Math.max(0, species[s.parent].lane);
    let best = -1;
    for (let i = 0; i < lanes.length; i++) if (lanes[i] < s.born - 1 && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i;
    if (best < 0) best = lanes.length;
    lanes[best] = s.died ?? Infinity;
    s.lane = best;
  }
}

let hit = () => null;
function drawTree() {
  const [g, w, h] = fit($("tree")), ink = [0, 1, 2].map((k) => color(`--g${k}`)), step = (h - 8) / Math.max(24, lanes.length), thick = Math.min(2, Math.max(1, step * .55));
  bands(g, w, h);
  const kin = new Set(), y = (s) => 4 + (s.lane + .5) * step, end = (s) => s.died ?? data.world.epoch;
  for (let s = species[chosen]; s; s = species[s.parent]) kin.add(s.id);
  for (const family of [false, true]) for (const s of species) {
    if (s.lane < 0 || kin.has(s.id) !== family) continue;
    g.globalAlpha = kin.size && !family ? .18 : 1; g.lineWidth = family ? 3 : thick; g.strokeStyle = ink[s.t.guild];
    g.beginPath(); g.moveTo(X(s.born, w), y(s)); g.lineTo(Math.max(X(s.born, w) + 2, X(end(s), w)), y(s)); g.stroke();
    const p = species[s.parent];
    if (!p || p.lane < 0) continue;
    g.globalAlpha = family ? .9 : kin.size ? .06 : .18; g.lineWidth = family ? 1.5 : 1; g.strokeStyle = color("--soft");
    g.beginPath(); g.moveTo(X(s.born, w), y(p)); g.lineTo(X(s.born, w), y(s)); g.stroke();
  }
  g.globalAlpha = 1;
  hit = (px, py) => {
    const e = (px - LEFT) / (w - LEFT - RIGHT) * span(), slack = 6 * span() / w;
    let best = null, gap = 12;
    for (const s of species) {
      const d = Math.abs(y(s) - py);
      if (s.lane >= 0 && e >= s.born - slack && e <= end(s) + slack && d < gap) { gap = d; best = s; }
    }
    return best;
  };
}

function drawStrips() {
  const [g, w, h] = fit($("strips")), half = h / 2, soft = color("--soft"), rows = data.history;
  bands(g, w, h - 18);
  g.font = "13px Inter, system-ui, sans-serif"; g.textBaseline = "middle";
  const plot = (value, y0, height, lo, hi, name) => {
    g.strokeStyle = color("--line"); g.lineWidth = 1;
    g.beginPath(); g.moveTo(LEFT, y0 + height); g.lineTo(w - RIGHT, y0 + height); g.stroke();
    g.strokeStyle = color("--ink"); g.lineWidth = 1.5; g.beginPath();
    rows.forEach((row, i) => g[i ? "lineTo" : "moveTo"](X(i + 1, w), y0 + height - (value(row) - lo) / (hi - lo) * height));
    g.stroke();
    g.fillStyle = soft; g.textAlign = "right"; g.fillText(hi, LEFT - 5, y0 + 7); g.fillText(lo, LEFT - 5, y0 + height - 5);
    g.textAlign = "left"; g.fillText(name, LEFT + 6, y0 + 8);
  };
  const total = (r) => r[0] + r[1] + r[2];
  plot(total, 0, half - 16, 0, 50 * Math.ceil(Math.max(1, ...rows.map(total)) / 50), "Living species");
  plot((r) => Math.max(-15, Math.min(15, r[3])), half, half - 20, -15, 15, "Warming, °C");
  g.fillStyle = soft; g.textAlign = "center";
  const every = [5, 10, 25, 50, 100, 200, 500, 1000, 2000].find((n) => span() / n <= 6) ?? 5000;
  for (let e = 0; e <= span(); e += every) g.fillText(e.toLocaleString("en-US"), Math.min(w - 18, X(e, w)), h - 7);
}

const drawAll = () => { drawMap(); drawTree(); drawStrips(); drawParts(); };

// ---------------------------------------------------------------------------
// Text

const designer = (s) => (s.by === null ? "evolved by itself" : `designed by ${person(data.handles[s.by])}`);
const lived = (s) => (s.died === null ? `${s.born} to now` : `${s.born} to ${s.died}`);
const link = (id, text) => el("button", { type: "button", className: "link", textContent: text, onclick: () => choose(id, true) });
const cell = (content, className = "") => el("td", { className }, content);

function choose(id, scroll = false) {
  chosen = id;
  const s = species[id], box = $("pick");
  box.hidden = !s;
  if (s) {
    const line = [];
    for (let p = species[s.parent]; p; p = species[p.parent]) line.push(p.name);
    box.replaceChildren(el("strong", { textContent: s.name }),
      el("p", { textContent: `${describe(s.t)}. Species ${s.id}, ${designer(s)}. Epochs ${lived(s)}.` }),
      el("p", { className: "soft", textContent: line.length ? `${count(line.length, "ancestor")}: ${line.slice(0, 6).join(" ← ")}${line.length > 6 ? " ← …" : ""}` : "One of the two first species." }),
      el("button", { type: "button", className: "outline", textContent: "Clear", onclick: () => choose(null) }));
  }
  drawTree();
  if (scroll) box.scrollIntoView({ block: "end" }); // the lines are just above it
}

const nameOf = (text) => text.split("|").map((id) => INNOVATIONS.find((x) => x.id === id).name).join(" or ");
const needs = ({ needs, up, when: w }) => [
  ...(up ? [`improves ${nameOf(up)}`] : []), ...needs.map(nameOf), ...(w.near ? [`${nameOf(w.near)} nearby`] : []), ...(w.o2 ? [`oxygen ${w.o2}`] : []),
  ...(w.soil ? ["deep soil"] : []), ...(w.hot ? ["a hot region"] : []), ...(w.cold !== undefined ? ["a cold region"] : []), ...(w.deep ? ["the deep sea"] : [])].join(", ");

function drawBook() {
  const found = INNOVATIONS.filter((x) => data.found[x.id]).sort((a, b) => data.found[b.id][0] - data.found[a.id][0]);
  const open = INNOVATIONS.filter((x) => !data.found[x.id]);
  $("book").replaceChildren(...(found.length ? found.map((x) => el("li", { className: "yes" },
    el("b", {}, link(data.found[x.id][1], x.name)), el("span", { textContent: `epoch ${data.found[x.id][0]}` })))
    : [el("li", { className: "none soft", textContent: `None of the ${INNOVATIONS.length} parts has been found yet. The first one is still open.` })]));
  $("found").textContent = `The ${count(open.length, "part")} that nobody has found yet`;
  $("found").parentElement.hidden = !open.length;
  $("open-book").replaceChildren(...open.map((x) => el("li", { className: "no" }, el("b", { textContent: x.name }),
    el("span", { textContent: needs(x) ? `Needs ${needs(x)}` : "Can appear at any time" }))));
}

// The parts as a map. A part stands one column after the last part it builds on, and in its column
// near the height of those parts, so that few lines cross. Conditions such as oxygen are in the text only.
const PART = Object.fromEntries(INNOVATIONS.map((x) => [x.id, x]));
const before = (x) => [...x.needs.flatMap((n) => n.split("|")), ...(x.up ? [x.up] : [])];
const COLUMNS = [], SPOT = {};
{
  const depth = {}, deep = (x) => (depth[x.id] ??= 1 + Math.max(-1, ...before(x).map((id) => deep(PART[id]))));
  for (const x of INNOVATIONS) (COLUMNS[deep(x)] ??= []).push(x);
  const middle = (x) => before(x).reduce((sum, id) => sum + SPOT[id][1], 0) / before(x).length;
  COLUMNS.forEach((column, c) => {
    if (c) column.sort((a, b) => middle(a) - middle(b));
    column.forEach((x, i) => { SPOT[x.id] = [c, (i + .5) / column.length]; });
  });
}
const foundAny = (text) => text.split("|").some((id) => data.found[id]);
const ready = (x) => x.needs.every(foundAny) && (!x.up || Boolean(data.found[x.up]));

let partAt = () => null, part = null;
function drawParts() {
  const [g, w, h] = fit($("parts")), ink = color("--ink"), soft = color("--soft"), page = color("--page");
  const cw = (w - 8) / COLUMNS.length, named = cw >= 128;
  const at = (id) => [4 + (SPOT[id][0] + (named ? 0 : .5)) * cw + (named ? 8 : 0), 12 + SPOT[id][1] * (h - 24)];
  const kin = new Set(), gather = (id) => { if (!kin.has(id)) { kin.add(id); before(PART[id]).forEach(gather); } };
  if (part) gather(part);
  // with names, a line leaves at the end of the name and not through it
  const font = (x) => `${data.found[x.id] ? 600 : 400} 12px Inter, system-ui, sans-serif`, wide = {};
  if (named) for (const x of INNOVATIONS) { g.font = font(x); wide[x.id] = Math.min(cw - 20, g.measureText(x.name).width); }
  for (const family of [false, true]) for (const x of INNOVATIONS) {
    const [x2, y2] = at(x.id);
    for (const text of [...x.needs, ...(x.up ? [x.up] : [])]) for (const id of text.split("|")) {
      if ((kin.has(x.id) && kin.has(id)) !== family) continue;
      const [x0, y1] = at(id), x1 = named ? x0 + wide[id] + 12 : x0, bend = (x2 - x1) / 2;
      g.globalAlpha = family ? .9 : kin.size ? .1 : .3; g.lineWidth = family ? 1.5 : 1; g.strokeStyle = family ? ink : soft;
      g.setLineDash(text.includes("|") ? [3, 3] : []);
      g.beginPath(); g.moveTo(x1, y1); g.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2); g.stroke();
    }
  }
  g.setLineDash([]); g.textBaseline = "middle"; g.lineWidth = 1.5;
  for (const x of INNOVATIONS) {
    const [px, py] = at(x.id), found = Boolean(data.found[x.id]), open = !found && ready(x), dim = kin.size && !kin.has(x.id);
    g.globalAlpha = dim ? .25 : found || open ? 1 : .5;
    g.fillStyle = found ? ink : open ? page : soft; g.strokeStyle = ink;
    g.beginPath(); g.arc(px, py, found ? 4.5 : open ? 4 : 3, 0, 7); g.fill();
    if (open) g.stroke();
    if (x.id === part) { g.beginPath(); g.arc(px, py, 8, 0, 7); g.stroke(); }
    if (!named) continue;
    g.globalAlpha = .8; g.fillStyle = page; g.fillRect(px + 7, py - 7, wide[x.id] + 4, 14); // lines that pass behind a name
    g.globalAlpha = dim ? .3 : 1; g.font = font(x); g.fillStyle = found || open ? ink : soft;
    g.fillText(x.name, px + 9, py + .5, cw - 20);
  }
  g.globalAlpha = 1;
  partAt = (px, py) => {
    let best = null, gap = Infinity;
    for (const x of INNOVATIONS) {
      const [qx, qy] = at(x.id), d = named ? (px >= qx - 10 && px <= qx + cw - 12 && Math.abs(py - qy) <= 9 ? Math.abs(py - qy) : Infinity) : Math.hypot(px - qx, py - qy);
      if (d < gap && d <= 16) { gap = d; best = x; }
    }
    return best;
  };
}

const state = (x) => (data.found[x.id] ? `Found in epoch ${data.found[x.id][0]}` : ready(x) ? "Not found yet. Every part it builds on has been found" : "Not found yet, and neither is a part it builds on");
function choosePart(id) {
  part = id;
  const x = PART[id], box = $("part"), f = x && data.found[id];
  box.hidden = !x;
  if (x) {
    const next = INNOVATIONS.filter((y) => before(y).includes(id)).map((y) => y.name);
    box.replaceChildren(el("strong", { textContent: x.name }),
      f ? el("p", {}, `${state(x)}, first by `, link(f[1], species[f[1]]?.name ?? `species ${f[1]}`), ".") : el("p", { textContent: `${state(x)}.` }),
      el("p", { className: "soft", textContent: `${needs(x) ? `Needs ${needs(x)}` : "Needs nothing first"}. ${next.length ? `Leads to ${next.join(", ")}` : "Nothing builds on it"}.` }),
      el("button", { type: "button", className: "outline", textContent: "Clear", onclick: () => choosePart(null) }));
  }
  drawParts();
}

function draw() {
  const { world: w, frame: f } = data, total = f.count[0] + f.count[1] + f.count[2], minutes = Math.max(0, Math.ceil((w.next_at - now()) / 60));
  $("epoch").textContent = w.epoch.toLocaleString("en-US");
  $("next").textContent = w.status === "ended" ? "This world has ended" : now() < w.started_at ? `Starts ${utc(w.started_at)} UTC` : minutes ? `Next one closes in ${minutes} min` : "The next one is being computed";
  $("alive").textContent = total;
  $("guilds").textContent = `${count(f.count[0], "producer")}, ${count(f.count[1], "grazer")}, ${count(f.count[2], "predator")}`;
  $("event").textContent = f.event ? DISASTERS[f.event].name : "Calm";
  $("climate").textContent = `${signed(f.warming)}°C, oxygen index ${f.o2.toFixed(2)}`;
  $("waiting").textContent = w.designs_waiting;
  const made = species.filter((s) => s.by !== null);
  for (const node of document.querySelectorAll(".google")) node.hidden = !data.google_sign_in;
  $("designed").textContent = `${count(made.length, "species", "species")} designed so far`;

  $("log").replaceChildren(...data.entries.map((x) => el("li", { className: x.kind },
    el("time", { dateTime: new Date((w.started_at + x.epoch * w.epoch_seconds) * 1000).toISOString(), title: `${utc(w.started_at + x.epoch * w.epoch_seconds)} UTC`, textContent: x.epoch }),
    x.species === null ? x.text : link(x.species, x.text))));
  if (!data.entries.length) $("log").append(el("li", { className: "soft" }, el("span"), "Quiet so far. The first disaster, new part or predator will be written here."));

  const age = (s) => (s.died ?? w.epoch) - s.born;
  $("designs").querySelector("tbody").replaceChildren(...made.sort((a, b) => age(b) - age(a) || a.id - b.id).slice(0, 15).map((s) => el("tr", {},
    cell(link(s.id, s.name)), cell(person(data.handles[s.by])), cell(age(s), "num"), cell(lived(s)), cell(describe(s.t)))));
  $("designs").hidden = !made.length;
  $("designs-empty").hidden = Boolean(made.length);
  $("regions").querySelector("tbody").replaceChildren(...f.top.map((id, r) => el("tr", {},
    cell(r, "num"), cell(f.land[r] ? "land" : "water"), cell(`${f.temp[r]}°C`, "num"), cell((f.mass[r * 3] + f.mass[r * 3 + 1] + f.mass[r * 3 + 2]).toFixed(2), "num"), cell(id < 0 ? "nothing" : link(id, species[id].name)))));
  drawBook();
  drawAll();
}

const status = (text, kind = "") => { $("status").className = `pulse ${kind}`; $("status").textContent = text; };

async function refresh() {
  if (replaying) return;
  try {
    data = await load();
    $("world").hidden = $("now").hidden = $("planet").hidden = !data.world;
    $("replay").disabled = !data.world?.epoch;
    badge($("state"), !data.world ? "Not started" : data.world.status === "ended" ? "Ended" : now() < data.world.started_at ? "Starts soon" : "Live");
    if (!data.world) return status("No world is running yet.", "loading");
    species = data.species.map(([id, name, parent, by, born, died, t]) => ({ id, name, parent, by, born, died, t }));
    layOut();
    draw();
    const late = data.world.status === "running" && now() - data.world.next_at > 1800;
    status(late ? "An epoch is late. The world waits until its public random value arrives, and nothing is lost." : `World ${data.world.id}, one epoch every ${count(Math.round(data.world.epoch_seconds / 60), "minute")}. Updated ${utc(data.world.updated_at).slice(11)} UTC.`, late ? "off" : "");
  } catch {
    if ($("world").hidden) badge($("state"), "Offline");
    status("The world could not be loaded. The page tries again every minute.", "off");
  }
}

// ---------------------------------------------------------------------------
// The replay runs in a worker, and the map shows the latest epoch it has checked.

function replay() {
  replaying = true;
  $("replay").disabled = true;
  $("map").scrollIntoView({ block: "center" });
  status("Replaying: loading the log.", "loading");
  const worker = new Worker("/world/replay.js", { type: "module" }), waiting = [];
  let outcome = null, timer;
  const finish = (text, kind) => {
    clearInterval(timer); worker.terminate();
    replaying = false; shown = null; $("replay").disabled = false;
    status(text, kind); drawMap();
  };
  worker.onmessage = ({ data: m }) => { if (m.frame) waiting.push(m); else outcome = m; };
  worker.onerror = () => { outcome = { error: "this browser could not run it" }; };
  worker.postMessage("start");
  timer = setInterval(() => {
    // At most a few seconds for the whole history, however fast it was computed.
    const m = waiting.splice(0, Math.max(1, Math.ceil((waiting.at(-1)?.last ?? 0) / 300))).at(-1);
    if (m) {
      shown = m.frame;
      drawMap();
      status(`Replaying: epoch ${m.frame.epoch} of ${m.last} gives the published hash.`);
    } else if (outcome?.done) finish(`Checked. All ${count(outcome.done, "epoch")} give the published hashes. The last is ${outcome.hash.slice(0, 16)}…`, "");
    else if (outcome?.differs) finish(`Epoch ${outcome.differs} does not give the published hash. Please report this on GitHub.`, "off");
    else if (outcome) finish(`The replay stopped: ${outcome.error ?? "there is nothing to replay yet"}.`, "off");
  }, 30);
}

// ---------------------------------------------------------------------------

const tip = el("div", { className: "tip", hidden: true });
document.body.append(tip);
function point(event, title, ...lines) {
  tip.replaceChildren(el("b", { textContent: title }), ...lines.map((textContent) => el("div", { className: "soft", textContent })));
  tip.hidden = false;
  tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, event.clientX + 14)}px`;
  tip.style.top = `${Math.min(innerHeight - tip.offsetHeight - 8, event.clientY + 14)}px`;
}
const spot = (event) => { const b = event.currentTarget.getBoundingClientRect(); return [event.clientX - b.left, event.clientY - b.top, b.width, b.height]; };
$("map").addEventListener("pointermove", (event) => {
  const [x, y, w, h] = spot(event), f = shown ?? data.frame;
  const r = Math.min(ROWS - 1, Math.max(0, Math.floor(y / h * ROWS))) * COLS + Math.min(COLS - 1, Math.max(0, Math.floor(x / w * COLS)));
  const top = f.top[r] < 0 ? "Nothing lives here" : species[f.top[r]]?.name ?? `Species ${f.top[r]}`;
  point(event, `Region ${r}`, `${f.land[r] ? "Land" : "Water"}, ${f.temp[r]}°C`, f.top[r] < 0 ? top : `Most abundant: ${top}`);
});
$("tree").addEventListener("pointermove", (event) => {
  const s = hit(...spot(event));
  if (s) point(event, s.name, describe(s.t), `Epochs ${lived(s)}`, designer(s)); else tip.hidden = true;
});
$("tree").addEventListener("click", (event) => choose(hit(...spot(event))?.id ?? null));
$("strips").addEventListener("pointermove", (event) => {
  const [x, , w] = spot(event), e = Math.round((x - LEFT) / (w - LEFT - RIGHT) * span()), row = data.history[e - 1];
  if (row) point(event, `Epoch ${e}`, `${count(row[0], "producer")}, ${count(row[1], "grazer")}, ${count(row[2], "predator")}`, `${signed(row[3])}°C, oxygen index ${row[4].toFixed(2)}`, row[5] ? DISASTERS[row[5]].name : "Calm");
  else tip.hidden = true;
});
$("parts").addEventListener("pointermove", (event) => {
  const x = partAt(...spot(event));
  if (x) point(event, x.name, state(x), needs(x) ? `Needs ${needs(x)}` : "Needs nothing first"); else tip.hidden = true;
});
$("parts").addEventListener("click", (event) => choosePart(partAt(...spot(event))?.id ?? null));
for (const id of ["map", "tree", "strips", "parts"]) $(id).addEventListener("pointerleave", () => { tip.hidden = true; });
$("replay").addEventListener("click", replay);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => data?.world && drawAll());
let width = innerWidth;
addEventListener("resize", () => { if (innerWidth !== width) { width = innerWidth; if (data?.world) drawAll(); } });

agentCard($("agent"));
everyMinute(refresh);
