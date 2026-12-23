// Draws the best accepted plan of each main task on the page of its cause, or the start until there is one.
import { $, bytes, el, getCause, svg, tabs } from "/common.js";
import { measure, metres, parseSites } from "./engine.js";

const TASKS = { "rounds-electronics": "electronics", "rounds-taiwan": "taiwan" };
const km = (m) => `${(m / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
const text = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.text();
};

const picture = $("rounds"), note = $("rounds-note"), hint = "Point at a round, or tap it, to see its length.";
const live = getCause("rounds", "rounds").catch(() => null);

async function load(id) {
  const file = TASKS[id], data = await live, task = data?.tasks.find((t) => t.id === id);
  const [sites, start] = await Promise.all([text(`/rounds/${file}.txt`).then(parseSites), text(`/rounds/start-${file}.json`).then(JSON.parse)]);
  const limits = task ?? { bases: start.bases.length, max_stops: 12 };
  if (task?.best_entry_id) {
    try {
      const plan = JSON.parse(await text(`/api/hutter/bundle?entry=${task.best_entry_id}`));
      return { sites, plan, found: measure(plan, sites, limits), entry: task.best_entry_id };
    } catch { /* show the start */ }
  }
  return { sites, plan: start, found: measure(start, sites, limits) };
}

function draw({ sites, plan, found, entry }) {
  const xs = sites.map(([x]) => x), ys = sites.map(([, y]) => y);
  const left = Math.min(...xs), top = Math.max(...ys), pad = 8;
  const at = ([x, y]) => [(x - left) / 1000 + pad, (top - y) / 1000 + pad]; // kilometres, north is up
  const spot = sites.map(at), pen = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  const size = [(Math.max(...xs) - left) / 1000 + 2 * pad, (top - Math.min(...ys)) / 1000 + 2 * pad];
  // Bases are numbered from north to south, whatever their order in the file.
  const rank = plan.bases.map((_, i) => i).sort((a, b) => spot[plan.bases[a] - 1][1] - spot[plan.bases[b] - 1][1]);
  const name = (i) => rank.indexOf(i) + 1;
  const home = plan.bases.map((n) => spot[n - 1]);
  const path = (round, i) => `M${[home[found.from[i]], ...round.map((n) => spot[n - 1])].map(pen).join("L")}Z`;

  const lines = svg("path", { class: "ways", d: plan.rounds.map(path).join("") });
  const dots = svg("path", { class: "sites", d: spot.map((p) => `M${pen(p)}h0`).join("") });
  const chosen = svg("path", { class: "chosen" });
  const bases = home.flatMap(([x, y], i) => [svg("circle", { class: "base", cx: x, cy: y, r: 6 }),
    svg("text", { x, y: y + 2.6 }, String(name(i)))]);
  const map = svg("svg", { viewBox: `0 0 ${size[0].toFixed(1)} ${size[1].toFixed(1)}` });
  map.append(lines, dots, chosen, ...bases);
  picture.replaceChildren(map);

  const length = (round, i) => [plan.bases[found.from[i]], ...round, plan.bases[found.from[i]]]
    .reduce((sum, n, k, all) => (k ? sum + metres(sites[all[k - 1] - 1], sites[n - 1]) : 0), 0);
  const lengths = plan.rounds.map(length), roundOf = new Map(plan.rounds.flatMap((r, i) => r.map((n) => [n - 1, i])));
  const readout = $("rounds-readout");
  readout.textContent = hint;
  const choose = (event) => {
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(map.getScreenCTM().inverse());
    let near = 0;
    let gap = Infinity;
    for (const [i, p] of spot.entries()) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < gap) [near, gap] = [i, d];
    }
    const i = roundOf.get(near), stops = plan.rounds[i].length;
    chosen.setAttribute("d", path(plan.rounds[i], i));
    readout.textContent = `From base ${name(found.from[i])}: ${stops} ${stops === 1 ? "stop" : "stops"}, ${km(lengths[i])}.`;
  };
  map.addEventListener("pointermove", choose);
  map.addEventListener("pointerdown", choose);
  map.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return; // a tap ends at once, and its round should stay
    chosen.removeAttribute("d");
    readout.textContent = hint;
  });

  $("rounds-table").tBodies[0].replaceChildren(...rank.map((b) => {
    const own = plan.rounds.map((r, i) => i).filter((i) => found.from[i] === b);
    const sum = (f) => own.reduce((n, i) => n + f(i), 0);
    return el("tr", {}, el("td", { textContent: `Base ${name(b)}` }), ...[bytes(own.length), bytes(sum((i) => plan.rounds[i].length)), km(sum((i) => lengths[i]))]
      .map((value) => el("td", { className: "num", textContent: value })));
  }));
  note.replaceChildren(...(entry ? ["The best accepted plan, ", el("a", { href: `/entry/${entry}`, textContent: `entry ${entry}` })]
    : ["The starting plan"]), `: ${km(found.metres)} in ${bytes(found.rounds)} rounds to ${bytes(sites.length)} sites.`,
  entry ? "" : " The best accepted plan will be drawn here.");
}

let wanted;
async function show(id) {
  wanted = id;
  try {
    const loaded = await load(id);
    if (wanted === id) draw(loaded);
  } catch {
    if (wanted === id) note.textContent = "The map could not be loaded. Reload the page to try again.";
  }
}
tabs($("rounds-pick"), show)("rounds-electronics");
