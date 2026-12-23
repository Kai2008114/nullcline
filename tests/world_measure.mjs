// node tests/world_measure.mjs [first seed] [seeds] [epochs] [modes]: does the world stay worth watching?
// Run it when the rules change, before starting a world on them. Not part of the test suites: the marks
// are goals for typical runs, and some seeds miss them. none = nobody takes part, random = any legal
// design, chosen = the best of 40 by growth at the moment. One design per epoch.
// Runs share out over 4 processes, so the machine stays usable.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { INNOVATIONS, sha256 } from "../worker/public/world/engine.js";
import { play } from "./world_players.mjs";

const TRIES = { none: 0, random: 1, chosen: 40 };

const [first = 1, seeds = 10, epochs = 1000] = process.argv.slice(2, 5).map(Number);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
export const MARKS = {
  minAlive: 8,       // never fewer living species after epoch 100
  bornPer100: 10,    // new species that last 5 epochs or more, in every 100-epoch window after 100
  lateTurnover: 0.5, // extinctions in the last third / in the middle third
  monopoly: 0.1,     // share of epochs in which one species holds over half of all biomass
  rulers: 10,        // different most-abundant species over the run
  late: 10,          // innovations seen for the first time after epoch 500
  gap: 100,          // longest wait after epoch 300 between two of them, in epochs
  kept: 0.5,         // share of the late ones that some living species still carries 50 epochs on
  web: 0.8,          // share of epochs after 100 with at least 3 grazers and 1 predator alive
};

export function measure(seed, mode) {
  const alive = [], ruler = []; let monopoly = 0, web = 0; const seenAt = new Map(), kept = new Map();
  const t0 = performance.now();
  const w = play(`measure-${seed}`, epochs, TRIES[mode], (w) => {
    alive.push(w.alive.length);
    const g = [0, 0, 0]; for (const s of w.alive) g[s.t.guild]++;
    if (w.epoch > 100 && g[1] >= 3 && g[2] >= 1) web++;
    const now = new Set();
    for (const s of w.alive) for (const i of s.t.f) { now.add(i); if (!seenAt.has(i) && w.epoch - s.born >= 10) seenAt.set(i, w.epoch); }
    for (const [i, e] of seenAt) if (w.epoch === e + 50) kept.set(i, now.has(i));
    let top = null, sum = 0;
    for (const s of w.alive) { sum += s.total; if (!top || s.total > top.total) top = s; }
    ruler.push(top ? top.id : -1);
    if (!top || top.total > sum / 2) monopoly++;
  });
  const ms = performance.now() - t0;
  const life = (s) => (s.died ?? epochs) - s.born;
  const real = w.species.filter((s) => life(s) >= 5);
  const windows = [];
  for (let a = 100; a < epochs; a += 100) windows.push(real.filter((s) => s.born >= a && s.born < a + 100).length);
  const deaths = (a, b) => real.filter((s) => s.died !== null && s.died >= a && s.died < b).length;
  const third = epochs / 3;
  const made = w.species.filter((s) => s.by !== null && s.born <= epochs - 100);
  const at = [...seenAt.values()], late = at.filter((e) => e > 500), stops = [300, ...at.filter((e) => e > 300), epochs];
  const lateKept = [...kept].filter(([i]) => seenAt.get(i) > 500);
  const m = {
    seed, mode, ms: Math.round(ms), species: w.species.length, real: real.length,
    minAlive: Math.min(...alive.slice(100)), medAlive: median(alive.slice(100)), maxAlive: Math.max(...alive),
    bornPer100: Math.min(...windows), lateTurnover: deaths(2 * third, epochs) / Math.max(1, deaths(third, 2 * third)),
    monopoly: monopoly / epochs, web: web / (epochs - 100),
    seen: `${at.length}/${INNOVATIONS.length}`, half: median(at), late: late.length, gap: Math.max(...stops.slice(1).map((e, i) => e - stops[i])),
    kept: lateKept.filter(([, k]) => k).length / Math.max(1, lateKept.length), o2: w.o2, rulers: new Set(ruler.slice(100)).size, medLife: median(real.map(life)),
    guilds: [0, 1, 2].map((g) => w.alive.filter((s) => s.t.guild === g).length).join("/"),
    land: w.alive.filter((s) => s.t.hab === 2).length,
    made: made.length, made5: made.filter((s) => life(s) >= 5).length / made.length, made50: made.filter((s) => life(s) >= 50).length / made.length,
    bestLife: Math.max(0, ...made.map(life)), plants: made.filter((s) => s.t.guild === 0).length / made.length,
    hash: sha256(w.canonical()).slice(0, 12),
  };
  m.fails = [m.minAlive < MARKS.minAlive && "alive", m.bornPer100 < MARKS.bornPer100 && "born", m.lateTurnover < MARKS.lateTurnover && "late",
    m.monopoly > MARKS.monopoly && "monopoly", m.rulers < MARKS.rulers && "rulers", m.web < MARKS.web && "web",
    m.late < MARKS.late && "late10", m.gap > MARKS.gap && "gap", m.kept < MARKS.kept && "kept"].filter(Boolean).join(",");
  return m;
}

const MODES = (process.argv[5] ?? "none,random,chosen").split(",");
if (process.send) {
  process.on("message", (job) => (job ? process.send(measure(job.seed, job.mode)) : process.exit(0)));
} else {
  const jobs = [...MODES].reverse().flatMap((mode) => Array.from({ length: seeds }, (_, i) => ({ mode, seed: first + i })));
  const rows = [];
  await Promise.all(Array.from({ length: 4 }, () => new Promise((done, fail) => {
    const kid = fork(fileURLToPath(import.meta.url), process.argv.slice(2));
    const next = () => { const job = jobs.shift(); kid.send(job ?? null); if (!job) done(); };
    kid.on("message", (r) => { rows.push(r); next(); });
    kid.on("exit", (code) => code && fail(new Error("a run crashed")));
    next();
  })));
  rows.sort((a, b) => MODES.indexOf(a.mode) - MODES.indexOf(b.mode) || a.seed - b.seed);
  report(rows);
}

function report(rows) {
const f = (x) => (typeof x === "number" && !Number.isInteger(x) ? x.toFixed(2) : String(x));
const keys = Object.keys(rows[0]);
console.log(keys.join("\t"));
for (const r of rows) console.log(keys.map((k) => f(r[k])).join("\t"));
for (const mode of MODES) {
  const g = rows.filter((r) => r.mode === mode);
  console.log(mode, "passed", g.filter((r) => !r.fails).length, "of", g.length,
    "| submissions alive after 5:", f(median(g.map((r) => r.made5))), "after 50:", f(median(g.map((r) => r.made50))));
}
}
