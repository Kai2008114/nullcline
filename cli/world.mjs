#!/usr/bin/env node
// Looks at the running world and tries designs on this computer. Sends nothing and needs no sign-in.
//   node cli/world.mjs look                         the world now, its largest species and its openings
//   node cli/world.mjs region 7                     who lives in region 7 and who eats whom
//   node cli/world.mjs options 42                   where species 42 lives, and what it can become next
//   node cli/world.mjs try design.json              checks a design and plays out possible futures
// Options: --desk URL   --runs 40   --epochs 50   --all (look: every species)
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { BUDGET, DISASTERS, HAB, GUILD, INNOVATIONS, LIMITS, REGIONS, World, cost, design, openTo } from "../worker/public/world/engine.js";
import { describe } from "../worker/public/world/chronicle.js";

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const desk = option("--desk", "https://nullcline.taiwancapex.com"), runs = Number(option("--runs", 40)), epochs = Number(option("--epochs", 50));
const all = args.includes("--all"), [command, what] = args.filter((a) => a !== "--all");
const stop = (text) => { console.error(text); process.exit(1); };
if (!["look", "region", "options", "try"].includes(command) || (command !== "look" && !what)) stop("usage: node cli/world.mjs look | region NUMBER | options SPECIES | try design.json");
if (!(runs >= 1 && runs <= 1000 && epochs >= 1 && epochs <= 1000)) stop("--runs and --epochs must be between 1 and 1000");

const res = await fetch(new URL("/api/world/state", desk));
// Control characters are dropped, so a desk cannot send terminal escape codes.
const text = (await res.text()).replace(/[^\x20-\x7e]/g, ""), reply = JSON.parse(text.startsWith("{") ? text : "{}", (_, v) => (typeof v === "string" ? v.replace(/[^\x20-\x7e]/g, "") : v));
if (!res.ok || !reply.state) stop(`${desk} answered ${res.status}: ${reply.message ?? "no details"}`);
const { world: id, epoch, next_at, state } = reply;
if (state.version !== new World("x").save().version) stop(`the world runs on ${state.version}; update this repository with git pull`);
const world = World.restore(state), alive = (n) => world.species[n]?.died === null ? world.species[n] : stop(`species ${n} is not alive`);
const places = (s) => [...s.n.keys()].filter((r) => s.n[r] > 0), label = (s) => `${s.name} (${s.id})`;
const ground = (r) => `region ${r}: ${world.land[r] ? "land" : "water"}, ${world.temp[r].toFixed(1)}°C`;
const largest = (list) => [...list].sort((a, b) => b.total - a.total);

// Everything that acts on species s in region r of world w, strongest first.
function pressures(w, s, r) {
  const m = w.meet(r), k = m.group.length, i = m.group.indexOf(s);
  w.rates(m.group, m.x, r, m.taste, m.rival, m.out);
  const list = (f) => m.group.map((o, j) => [o, f(j)]).filter(([o, x]) => o !== s && x > 0.005).sort((a, b) => b[1] - a[1]);
  return { growth: m.out[i], fit: w.fit(s, r), eaters: list((j) => w.eat[j] * m.taste[j * k + i] * m.x[j]), food: list((j) => m.taste[i * k + j] * m.x[j]), rivals: list((j) => m.rival[i * k + j] * m.x[j]) };
}
const top = (list, n = 3) => list.slice(0, n).map(([o]) => label(o)).join(", ") || "none";
// The share of a species' biomass that lives under the teeth of someone: loss per unit of time, averaged over its range.
const eaten = (s) => places(s).reduce((sum, r) => sum + s.n[r] * pressures(world, s, r).eaters.reduce((a, [, x]) => a + x, 0), 0) / s.total;

console.log(`World ${id}, after epoch ${epoch}. The next epoch closes at ${new Date(next_at * 1000).toISOString()}.`);

if (command === "look") {
  const event = world.disaster && DISASTERS[world.disaster.kind], warming = world.anomaly + (event ? event.temp : 0);
  console.log(`Oxygen index ${world.o2.toFixed(2)}, warming ${warming.toFixed(1)}°C. ${event ? `${event.name}, about ${world.disaster.left} epochs left` : "No disaster now"}. ${world.alive.length} living species.`);
  const show = all ? world.alive : largest(world.alive).slice(0, 25);
  console.log(all ? "All species by biomass (* designed by a contributor):" : "The 25 largest by biomass (* designed by a contributor; --all shows the rest):");
  for (const s of largest(show)) {
    console.log(`${String(s.id).padStart(5)}${s.by === null ? " " : "*"} ${s.name.padEnd(28)} mass ${s.total.toFixed(2).padStart(5)}  regions ${String(places(s).length).padStart(2)}  budget ${cost(s.t).toFixed(1)}/${BUDGET}  ${describe(s.t)}`);
  }
  const free = largest(world.alive.filter((s) => s.t.guild < 2)).slice(0, 25).filter((s) => eaten(s) < 0.02).slice(0, 6);
  console.log("\nOpenings: large species that hardly anyone eats. A grazer (for producers) or predator (for animals) of the right size and habitat would have them to itself:");
  for (const s of free) console.log(`  ${label(s)}, ${GUILD[s.t.guild]}, ${HAB[s.t.hab]}, size ${s.t.size.toFixed(1)}, mass ${s.total.toFixed(2)}`);
  if (!free.length) console.log("  none now");
} else if (command === "region") {
  const r = Number(what);
  if (!Number.isInteger(r) || r < 0 || r >= REGIONS) stop(`regions have the numbers 0 to ${REGIONS - 1}`);
  console.log(`${ground(r)}, room for producers ${world.prod[r].toFixed(2)}. Next to it: ${world.near[r].join(", ")}.`);
  for (const s of world.alive.filter((s) => s.n[r] > 0).sort((a, b) => b.n[r] - a.n[r])) {
    const p = pressures(world, s, r);
    console.log(`${String(s.id).padStart(5)} ${GUILD[s.t.guild].padEnd(9)} size ${s.t.size.toFixed(1).padStart(4)}  mass ${s.n[r].toFixed(3)}  growth ${(p.growth >= 0 ? "+" : "") + p.growth.toFixed(2)}  eaten by ${top(p.eaters, 2)}${s.t.guild ? `; eats ${top(p.food, 2)}` : ""}`);
  }
} else if (command === "options") {
  const s = alive(Number(what)), c = world.around(s), used = cost(s.t);
  console.log(`${label(s)}: ${describe(s.t)}`);
  console.log(`tolerance ${s.t.tw.toFixed(1)}, arms ${s.t.arm.toFixed(1)}, budget used ${used.toFixed(2)} of ${BUDGET} (each point used slows growth by 5%)`);
  const home = places(s).sort((a, b) => s.n[b] - s.n[a]);
  console.log(`lives in ${home.length} regions${home.length > 10 ? "; the 10 with most of it" : ""}:`);
  for (const r of home.slice(0, 10)) { const p = pressures(world, s, r); console.log(`  ${ground(r)}, mass ${s.n[r].toFixed(3)}, climate fit ${p.fit.toFixed(2)}; rivals: ${top(p.rivals, 2)}; eaten by: ${top(p.eaters, 2)}`); }
  console.log(`has: ${s.t.f.map((i) => INNOVATIONS[i].id).join(", ") || "no parts yet"}`);
  console.log("can add (a negative cost makes room for other parts):");
  for (const x of INNOVATIONS.filter((x) => openTo(s.t, c).includes(x.id))) {
    const effects = ["grow", "def", "off", "disp", "far", "cold", "heat", "safe", "shade", "wide"].filter((k) => x[k]).map((k) => `${k} ${x[k]}`).join(", ");
    const leads = INNOVATIONS.filter((y) => [...y.needs, y.up ?? ""].some((n) => n.split("|").includes(x.id))).map((y) => y.id);
    console.log(`  ${x.id}: ${x.name}; cost ${(x.cost - (x.room || 0)).toFixed(1)}${effects ? `; ${effects}` : ""}${leads.length ? `; leads to ${leads.slice(0, 5).join(", ")}${leads.length > 5 ? " and more" : ""}` : ""}`);
  }
  console.log("effects: grow faster growth; def harder to eat; off better at eating what defends itself; disp spreads faster; far also spreads two regions at once;");
  console.log("  cold, heat degrees it bears beyond its range; safe share of a sudden disaster's deaths avoided; shade takes room from other producers; wide eats a wider range of sizes");
  console.log(`limits for one step: ${Object.entries(LIMITS).map(([k, v]) => `${k} ±${v}`).join(", ")}; habitat ${HAB.join(" - ")}, one step; feeding ${GUILD.slice(1).join(" or ")}`);
} else {
  const { parent, change, region = null, ...extra } = JSON.parse(readFileSync(what, "utf8"));
  if (Object.keys(extra).length) stop("use the fields parent, change and region only");
  const p = alive(parent), made = design(p.t, change, world.around(p));
  if (made.error) stop(`refused: ${made.error}: ${made.message}`);
  console.log(`child of ${label(p)}: ${describe(made.t)}`);
  console.log(`budget ${cost(made.t).toFixed(2)} of ${BUDGET}${made.lost.length ? `; it loses ${made.lost.join(", ")}` : ""}`);
  const first = World.restore(state), [start] = first.accept([{ by: 0, parent, change, region }]);
  if (start.error) stop(`refused: ${start.error}: ${start.message}`);
  const child = first.species[start.species], [r] = places(child), now = pressures(first, child, r);
  console.log(`starts in ${ground(r)}: growth ${(now.growth >= 0 ? "+" : "") + now.growth.toFixed(2)} (below 0 it shrinks), climate fit ${now.fit.toFixed(2)}`);
  console.log(`  rivals: ${top(now.rivals)}; eaten by: ${top(now.eaters)}${child.t.guild ? `; food: ${top(now.food)}` : ""}`);
  // The real random values are not known yet, so each run draws its own. Other contributors are left out.
  // The same runs without the design show what it does to its parent.
  const marks = [...new Set([5, 15, 30, 100, epochs])].filter((e) => e <= epochs).sort((x, y) => x - y), seen = marks.map(() => []);
  const lives = [], without = [], limit = Date.now() + 60000, slow = () => Date.now() > limit;
  const play = (designs, onEpoch) => { const w = World.restore(state); w.step(randomBytes(32).toString("hex"), designs); while (onEpoch(w) && w.epoch < epoch + epochs) w.step(randomBytes(32).toString("hex")); };
  for (let i = 0; i < runs && !(slow() && i >= 8); i++) {
    let child;
    play([{ by: 0, parent, change, region }], (w) => {
      child ??= w.species.find((s) => s?.by === 0 && s.born === epoch + 1);
      const m = marks.indexOf(w.epoch - epoch);
      if (m >= 0 && child.died === null) seen[m].push([child.total, child.range, 1 + w.alive.filter((o) => o.total > child.total).length, w.species[parent].died === null ? w.species[parent].total : 0]);
      return child.died === null;
    });
    lives.push(child.died === null ? epochs : child.died - child.born);
    if (i < 10 && !slow()) play([], (w) => { if (w.epoch === epoch + epochs) without.push(w.species[parent].died === null ? w.species[parent].total : 0); return w.species[parent].died === null || (without.push(0), false); });
  }
  const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1], n = lives.length, kept = seen.at(-1).length;
  console.log(`${n} possible futures${n < runs ? ` (stopped after a minute; ${runs} were asked for)` : ""}, median life ${middle(lives)}${middle(lives) === epochs ? " or more" : ""}:`);
  marks.forEach((m, i) => console.log(`  after ${String(m).padStart(3)} epochs: alive in ${seen[i].length}${seen[i].length ? `; median biomass ${middle(seen[i].map((e) => e[0])).toFixed(2)}, ${middle(seen[i].map((e) => e[1]))} regions, number ${middle(seen[i].map((e) => e[2]))} by biomass` : ""}`));
  if (kept && without.length) console.log(`its parent ${label(p)} has ${p.total.toFixed(2)} now; after ${epochs} epochs ${middle(seen.at(-1).map((e) => e[3])).toFixed(2)} with this child, ${middle(without).toFixed(2)} without it`);
  console.log(`Between two designs, a difference under ${Math.ceil(2 * Math.sqrt(n / 2))} of ${n} futures can be chance.${kept > 0.9 * n ? ` To tell strong designs apart, compare biomass, or use --epochs ${Math.min(1000, epochs * 5)}.` : ""}`);
}
