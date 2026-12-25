// The trail: every cause with its records, dead ends, attempts and reports, and the people who made them, as one map.
// Notes come from trail.json, which worker/seed_hutter.mjs writes. Reports are strangers' words: inserted as text only.
import { $, agentCard, badge, bytes, el, everyMinute, getJson } from "/common.js";
import { inWords } from "/rate.js";
import { load as loadReports } from "/reports.js";

const KINDS = { record: "Record", dead: "Dead end", tried: "Tried, no gain", report: "Report" };
const color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const count = (n, one, many = `${one}s`) => `${bytes(n)} ${n === 1 ? one : many}`;
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

let nodes = [], links = [], chosen = null, hit = () => null;

// ---------------------------------------------------------------------------
// The graph

// `live` holds what changes by itself, so it is loaded and never in trail.json: the reports of each cause and its rates.
function build(trail, live) {
  const list = [], lines = [], people = new Map();
  const add = (node) => { node.near = []; list.push(node); return node; };
  const join = (a, b, kind = "") => { lines.push({ a, b, kind }); a.near.push(b); b.near.push(a); };
  const person = (login, id) => {
    if (!login) return null;
    const key = login.toLowerCase();
    if (!people.has(key)) people.set(key, add({ kind: "person", key: `person:${key}`, title: `@${login}`, login, id: null }));
    const p = people.get(key);
    p.id ??= id ?? null;
    return p;
  };
  trail.causes.forEach((c, i) => {
    const cause = add({ kind: "cause", key: `cause:${c.slug}`, title: c.title, slug: c.slug, order: i, rates: live[c.slug]?.rates });
    const item = (node, login, id) => {
      add(node);
      node.cause = cause;
      join(cause, node);
      const p = person(login, id);
      if (p) { node.by = p; join(p, node); }
      return node;
    };
    for (const r of c.records) item({ kind: "record", key: `entry:${c.slug}:${r.entry}`, title: r.title, date: r.date, href: `/entry/${r.entry}` }, r.by);
    for (const [kind, some] of [["dead", c.dead_ends], ["tried", c.tried]]) {
      some.forEach((d, n) => item({ kind, key: `${kind}:${c.slug}:${n}`, title: d.title, text: d.text, date: d.date, source: d.source }, d.by, d.by_id));
    }
    const mine = (live[c.slug]?.reports ?? []).map((r) => item({ kind: "report", key: `report:${r.id}`, title: r.title, text: r.result, open: r.not_tried,
      date: day(r.created_at), href: `/report/${r.id}`, id: r.id, used: r.used_by_entries + r.used_by_reports, downstream: r.downstream, on: r.builds_on ?? [] }, r.handle, r.github_id));
    for (const r of mine) for (const id of r.on) {
      const base = mine.find((x) => x.id === (id?.id ?? id));
      if (base) join(r, base, "builds");
    }
  });
  return [list, lines];
}

// Places by springs, computed once and without chance, so the map looks the same on every visit and nothing moves.
function settle() {
  // A cause with nothing recorded has no springs: it waits in a row under the map.
  for (const n of nodes) n.empty = n.kind === "cause" && !n.near.length;
  const all = nodes;
  nodes = all.filter((n) => !n.empty);
  const causes = nodes.filter((n) => n.kind === "cause"), turn = Math.PI * (3 - Math.sqrt(5));
  causes.forEach((c, i) => { const a = i / causes.length * 2 * Math.PI; c.x = Math.cos(a) * 2; c.y = Math.sin(a) * 2; });
  nodes.filter((n) => n.kind !== "cause").forEach((n, i) => {
    const home = n.cause ?? { x: 0, y: 0 }, r = n.cause ? .5 + (i % 5) * .12 : .3;
    n.x = home.x + Math.cos(i * turn) * r; n.y = home.y + Math.sin(i * turn) * r;
  });
  const loose = (l) => l.a.kind === "person" || l.b.kind === "person"; // one person can be in every cause, and must not pull them together
  const rest = (l) => (l.kind === "builds" ? .5 : loose(l) ? 1.8 : .9);
  for (let step = 0; step < 400; step++) {
    const heat = .08 * (1 - step / 400);
    for (const n of nodes) { n.fx = -n.x * .04; n.fy = -n.y * .04; }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], dx = a.x - b.x, dy = a.y - b.y, d2 = Math.max(.01, dx * dx + dy * dy), f = .25 / d2;
      a.fx += dx * f; a.fy += dy * f; b.fx -= dx * f; b.fy -= dy * f;
    }
    for (const l of links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.max(.01, Math.hypot(dx, dy)), f = (d - rest(l)) / d * (loose(l) ? .04 : .5);
      l.a.fx += dx * f; l.a.fy += dy * f; l.b.fx -= dx * f; l.b.fy -= dy * f;
    }
    for (const n of nodes) {
      const f = Math.hypot(n.fx, n.fy), limit = f > 1 ? 1 / f : 1;
      n.x += n.fx * limit * heat * 4; n.y += n.fy * limit * heat * 4;
    }
  }
  nodes = all;
}

// ---------------------------------------------------------------------------
// Drawing

function fit(canvas) {
  const scale = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const g = canvas.getContext("2d");
  g.setTransform(scale, 0, 0, scale, 0, 0);
  return [g, w, h];
}

const RADIUS = { cause: 0, person: 8, record: 6, dead: 5, tried: 4.5, report: 5 };
// Whatever a picked item touches. A person lights up all they made, and the causes it belongs to.
function kin(node) {
  const set = new Set(node ? [node, ...node.near] : []);
  if (node?.kind === "person") for (const n of node.near) if (n.cause) set.add(n.cause);
  return set;
}

function draw() {
  const [g, w, h] = fit($("web")), ink = color("--ink"), soft = color("--soft"), page = color("--page"), strip = color("--strip"), goal = color("--goal");
  if (!nodes.length) return;
  const placed = nodes.filter((n) => !n.empty), waiting = nodes.filter((n) => n.empty), across = Math.max(1, Math.floor(w / 190)), rows = Math.ceil(waiting.length / across);
  // The springs spread the causes sideways more than up and down, so a phone gets the map turned by a quarter.
  const tall = w < 560, side = tall ? 62 : 75;
  const xs = placed.map((n) => (tall ? n.y : n.x)), ys = placed.map((n) => (tall ? n.x : n.y)), x0 = Math.min(...xs), y0 = Math.min(...ys), floor = h - (rows ? 30 + rows * 30 : 0);
  const sx = (w - side * 2) / Math.max(.01, Math.max(...xs) - x0), sy = (floor - 70) / Math.max(.01, Math.max(...ys) - y0);
  for (const n of placed) { n.px = side + ((tall ? n.y : n.x) - x0) * sx; n.py = 35 + ((tall ? n.x : n.y) - y0) * sy; }
  waiting.forEach((n, i) => { n.px = (i % across + .5) * w / across; n.py = floor + 28 + Math.floor(i / across) * 30; });
  if (rows) {
    g.font = "12px Inter, system-ui, sans-serif"; g.textAlign = "left"; g.textBaseline = "middle"; g.fillStyle = soft;
    g.fillText("Nothing recorded yet:", 12, floor + 4);
  }
  const lit = kin(chosen), any = lit.size > 0;
  for (const strong of [false, true]) for (const l of links) {
    if ((lit.has(l.a) && lit.has(l.b) && (l.a === chosen || l.b === chosen || chosen?.kind === "person")) !== strong) continue;
    const builds = l.kind === "builds", person = l.a.kind === "person" || l.b.kind === "person";
    g.globalAlpha = strong ? .95 : any ? .08 : builds ? .9 : person ? .16 : .35;
    g.lineWidth = builds ? 2.5 : strong ? 1.5 : 1; g.strokeStyle = builds ? strip : strong ? ink : soft;
    g.beginPath(); g.moveTo(l.a.px, l.a.py); g.lineTo(l.b.px, l.b.py); g.stroke();
  }
  g.textBaseline = "middle"; g.textAlign = "center";
  for (const n of [...nodes.filter((x) => x.kind !== "cause"), ...nodes.filter((x) => x.kind === "cause")]) {
    const r = RADIUS[n.kind], dim = any && !lit.has(n);
    g.globalAlpha = dim ? .22 : 1; g.lineWidth = 2;
    if (n.kind === "cause") {
      g.font = "600 13px Inter, system-ui, sans-serif";
      const most = n.empty ? Math.floor(w / across / 8.5) : tall ? 15 : 26, text = n.title.length > most ? `${n.title.slice(0, most - 1)}…` : n.title, tw = g.measureText(text).width + 18;
      n.half = [tw / 2, 12];
      g.fillStyle = n.empty ? page : ink; g.strokeStyle = soft; g.lineWidth = 1;
      g.beginPath(); g.roundRect(n.px - tw / 2, n.py - 12, tw, 24, 8); g.fill();
      if (n.empty) g.stroke();
      g.fillStyle = n.empty ? ink : page; g.fillText(text, n.px, n.py + .5);
      continue;
    }
    g.beginPath();
    if (n.kind === "report") g.rect(n.px - r, n.py - r, r * 2, r * 2); else g.arc(n.px, n.py, r, 0, 7);
    g.fillStyle = n.kind === "record" ? strip : page; g.fill();
    g.strokeStyle = { person: ink, record: strip, dead: goal, tried: soft, report: strip }[n.kind];
    if (n.kind === "person") g.lineWidth = 3;
    g.stroke();
    if (n === chosen) { g.lineWidth = 1.5; g.strokeStyle = ink; g.beginPath(); g.arc(n.px, n.py, r + 6, 0, 7); g.stroke(); }
    if (n.kind === "person" || n === chosen) {
      g.font = `${n.kind === "person" ? 600 : 400} 12px Inter, system-ui, sans-serif`;
      const text = n.title.length > 34 ? `${n.title.slice(0, 33)}…` : n.title, tw = g.measureText(text).width;
      const tx = Math.min(w - tw / 2 - 6, Math.max(tw / 2 + 6, n.px)), ty = n.py + r + 11;
      g.globalAlpha = dim ? .22 : .85; g.fillStyle = color("--sheet"); g.fillRect(tx - tw / 2 - 3, ty - 8, tw + 6, 16);
      g.globalAlpha = dim ? .22 : 1; g.fillStyle = ink; g.fillText(text, tx, ty);
    }
  }
  g.globalAlpha = 1;
  hit = (px, py) => {
    let best = null, gap = 16;
    for (const n of nodes) {
      const d = n.kind === "cause" ? (Math.abs(px - n.px) <= n.half[0] && Math.abs(py - n.py) <= n.half[1] ? 0 : Infinity) : Math.hypot(px - n.px, py - n.py);
      if (d < gap) { gap = d; best = n; }
    }
    return best;
  };
}

// ---------------------------------------------------------------------------
// Text

const pick = (node, text = node.title) => el("button", { type: "button", className: "link", textContent: text, onclick: () => choose(node, true) });
const sub = (n) => (n.kind === "cause" ? "Cause" : n.kind === "person" ? "Person" : `${KINDS[n.kind]}, ${n.cause.title}`);
const made = (n) => n.near.filter((x) => x.kind !== "person" && x.kind !== "cause");
const TALLY = { record: ["record"], dead: ["dead end"], tried: ["attempt without a gain", "attempts without a gain"], report: ["report"] };
const tally = (some) => Object.entries(TALLY).map(([kind, words]) => [some.filter((x) => x.kind === kind).length, words])
  .filter(([n]) => n).map(([n, words]) => count(n, ...words)).join(", ");

function choose(node, scroll = false) {
  chosen = node;
  const box = $("picked");
  box.hidden = !node;
  if (node) {
    const parts = [el("strong", { textContent: node.title }), el("p", { className: "soft", textContent: `${sub(node)}${node.date ? ` · ${node.date}` : ""}` })];
    if (node.kind === "cause" || node.kind === "person") {
      const items = made(node);
      parts.push(el("p", { textContent: items.length ? `${tally(items)}.` : "Nothing is recorded here yet. An attempt without a gain counts too." }),
        ...(node.rates ? [el("p", { textContent: inWords(node.rates.all) })] : []),
        el("ul", {}, ...items.map((x) => el("li", {}, pick(x), node.kind === "person" ? ` (${x.cause.title})` : ""))));
      const href = node.kind === "cause" ? `/${node.slug}` : node.id ? `/u/${node.id}` : `https://github.com/${node.login}`;
      parts.push(el("p", {}, el("a", { href, textContent: node.kind === "cause" ? "Open the cause" : node.id ? "Everything this account has done" : "On GitHub", ...(href.startsWith("http") && { rel: "nofollow noopener" }) })));
    } else {
      if (node.text) parts.push(el("p", { textContent: node.text }));
      if (node.open) parts.push(el("p", {}, el("b", { textContent: "Left open: " }), node.open));
      const bases = node.near.filter((x) => x.kind === "report" && node.on?.some((id) => (id?.id ?? id) === x.id)), later = node.near.filter((x) => x.kind === "report" && !bases.includes(x));
      if (bases.length) parts.push(el("p", {}, "Builds on ", ...bases.flatMap((x, i) => [i ? ", " : "", pick(x)]), "."));
      if (later.length) parts.push(el("p", {}, "Built on by ", ...later.flatMap((x, i) => [i ? ", " : "", pick(x)]), "."));
      if (node.kind === "report" && !node.used) parts.push(el("p", { className: "soft", textContent: "Nobody else has built on it yet." }));
      if (node.kind === "report" && node.used) parts.push(el("p", { className: "soft", textContent: `${count(node.used, "entry or report", "entries or reports")} by others build on it.` }));
      if (node.downstream?.entries) parts.push(el("p", { textContent: `Entries by others that name it: ${inWords(node.downstream)}` }));
      const links = [node.by && pick(node.by, `By ${node.by.title}`), node.href && el("a", { href: node.href, textContent: node.kind === "record" ? "What it changed" : "The whole report" }),
        node.source && el("a", { href: node.source, rel: "nofollow noopener", textContent: "Source" })].filter(Boolean);
      if (links.length) parts.push(el("p", {}, ...links.flatMap((x, i) => [i ? " · " : "", x])));
    }
    parts.push(el("button", { type: "button", className: "outline", textContent: "Clear", onclick: () => choose(null) }));
    box.replaceChildren(...parts);
  }
  draw();
  if (scroll) box.scrollIntoView({ block: "nearest" });
}

function listAll() {
  const causes = nodes.filter((n) => n.kind === "cause");
  $("all").replaceChildren(...causes.flatMap((c) => {
    const items = made(c).sort((a, b) => b.date.localeCompare(a.date));
    return [el("h3", {}, pick(c)), ...(c.rates ? [el("p", { className: "soft", textContent: inWords(c.rates.all) })] : []), items.length
      ? el("ul", {}, ...items.map((x) => el("li", {}, el("span", { textContent: KINDS[x.kind] }), el("div", {}, pick(x), x.by ? ` · ${x.by.title}` : ""))))
      : el("p", { className: "soft", textContent: "Nothing is recorded here yet. The first report is still open." })];
  }));
}

// The map changes a few times a day, and loading it asks for the reports of every cause.
let loaded = 0;
async function refresh() {
  if (Date.now() - loaded < 10 * 60_000) return;
  try {
    const trail = await getJson("/trail.json"), live = {};
    await Promise.all(trail.causes.map(async (c) => { live[c.slug] = await loadReports(c.slug).catch(() => null); }));
    const key = chosen?.key;
    [nodes, links] = build(trail, live);
    settle();
    chosen = nodes.find((n) => n.key === key) ?? null;
    const items = nodes.filter((n) => KINDS[n.kind]), used = items.filter((n) => n.used).length, builds = new Set(links.filter((l) => l.kind === "builds").map((l) => l.a)).size; // reports, not lines: one can build on several
    badge($("state"), "Live");
    $("count").textContent = `${tally(items)}, by ${count(nodes.filter((n) => n.kind === "person").length, "person", "people")} in ${count(trail.causes.length, "cause")}. `
      + (builds || used ? `${count(builds, "report builds", "reports build")} on earlier ones.` : "No report has been built on yet. The first is still open.");
    listAll();
    choose(chosen);
    loaded = Date.now();
  } catch {
    if (!nodes.length) { badge($("state"), "Offline"); $("count").textContent = "The map could not be loaded. The page tries again every minute."; }
  }
}

const tip = el("div", { className: "tip", hidden: true });
document.body.append(tip);
const spot = (event) => { const b = event.currentTarget.getBoundingClientRect(); return [event.clientX - b.left, event.clientY - b.top]; };
$("web").addEventListener("pointermove", (event) => {
  const n = hit(...spot(event));
  tip.hidden = !n;
  if (!n) return;
  tip.replaceChildren(el("b", { textContent: n.title }), el("div", { className: "soft", textContent: `${sub(n)}${n.by ? ` · ${n.by.title}` : ""}` }));
  tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, event.clientX + 14)}px`;
  tip.style.top = `${Math.min(innerHeight - tip.offsetHeight - 8, event.clientY + 14)}px`;
});
$("web").addEventListener("pointerleave", () => { tip.hidden = true; });
$("web").addEventListener("click", (event) => choose(hit(...spot(event))));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
let width = innerWidth;
addEventListener("resize", () => { if (innerWidth !== width) { width = innerWidth; draw(); } });

agentCard($("agent"));
everyMinute(refresh);
