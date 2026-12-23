// A fictional planet whose history is a pure function of (rules, seed, one public random
// value per epoch, submitted designs). The Desk, the page and the command line run this same
// file, and the same inputs give the same bytes in all of them.
// Only + - * / and Math.sqrt touch the state. Math.exp/log/pow/sin are not used, because their
// last bit differs between platforms. Constants are illustrative, not calibrated to real life.
import { INNOVATIONS } from "./innovations.js";
export { INNOVATIONS };
export const VERSION = "world-1";
export const COLS = 8, ROWS = 5, REGIONS = COLS * ROWS;
export const BUDGET = 10;
const STEPS = 8, DT = 0.5, DEAD = 2e-3;

// --- deterministic math ------------------------------------------------------
const LN2_HI = 0.693147180369123816490, LN2_LO = 1.90821492927058770002e-10;
const POW2 = new Float64Array(129);
POW2[64] = 1;
for (let i = 1; i <= 64; i++) { POW2[64 + i] = POW2[63 + i] * 2; POW2[64 - i] = POW2[65 - i] / 2; }
export function dexp(x) {
  if (x < -44) return 0;
  if (x > 44) x = 44;
  const k = Math.floor(x / (LN2_HI + LN2_LO) + 0.5);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  let a = 1;
  for (let n = 12; n > 0; n--) a = 1 + a * r / n;
  return a * POW2[64 + k];
}
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

export class Rng { // sfc32
  constructor(text) {
    let h = 2166136261;
    const next = () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
      return (h ^= h >>> 16) >>> 0;
    };
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    this.a = next(); this.b = next(); this.c = next(); this.d = 1;
    for (let i = 0; i < 16; i++) this.u32();
  }
  u32() {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }
  u() { return (this.u32() + 0.5) / 4294967296; }
  int(n) { return Math.floor(this.u() * n); }
  pick(list) { return list[this.int(list.length)]; }
  norm() { let s = 0; for (let i = 0; i < 12; i++) s += this.u(); return s - 6; }
}

// --- body plans ----------------------------------------------------------------
// guild: 0 producer, 1 grazer, 2 predator. hab: 0 water, 1 shore, 2 land.
export const GUILD = ["producer", "grazer", "predator"];
export const HAB = ["water", "shore", "land"];
const INDEX = Object.fromEntries(INNOVATIONS.map((x, i) => [x.id, i]));
// COVERS[i]: having any of these counts as having i, because an improvement keeps what it improves.
const COVERS = INNOVATIONS.map((_, i) => INNOVATIONS.map((x, j) => { for (let k = j; ; k = INDEX[INNOVATIONS[k].up]) { if (k === i) return j; if (!INNOVATIONS[k].up) return -1; } }).filter((j) => j >= 0));
const either = (text) => text.split("|").flatMap((id) => COVERS[INDEX[id]]);
const RULES = INNOVATIONS.map((x) => ({ ...x, up: x.up ? INDEX[x.up] : -1, needs: x.needs.map(either), near: x.when.near ? either(x.when.near) : null }));
// How deep in the tree.
const DEPTH = [];
const depth = (i) => DEPTH[i] ??= 1 + Math.max(RULES[i].up < 0 ? 0 : depth(RULES[i].up),
  ...INNOVATIONS[i].needs.map((text) => Math.min(...text.split("|").map((id) => depth(INDEX[id])))));
RULES.forEach((_, i) => depth(i));

// traits: { guild, hab, size 0..10, topt, tw 3..12, arm 0..4, f: sorted innovation numbers }
export function cost(t) {
  let c = 0.45 * (t.tw - 3) + 1.1 * t.arm + (t.hab === 1 ? 1 : 0);
  for (const i of t.f) c += RULES[i].cost - (RULES[i].room || 0);
  return c > 0 ? c : 0;
}
const suits = (x, t) => x.g.includes(t.guild) && x.hab.includes(t.hab);
const ready = (x, f) => x.needs.every((any) => any.some((j) => f.includes(j)));
export function legalize(t) {
  t.size = clamp(t.size, 0, 10); t.topt = clamp(t.topt, -20, 45);
  t.tw = clamp(t.tw, 3, 12); t.arm = clamp(t.arm, 0, 4);
  for (let n = -1; n !== t.f.length;) { n = t.f.length; t.f = t.f.filter((i) => suits(RULES[i], t) && ready(RULES[i], t.f)); }
  return t;
}
export const legal = (t) => cost(t) <= BUDGET;

function derive(sp) {
  const t = sp.t;
  sp.def = 0.5 * t.arm; sp.off = t.guild === 0 ? 0 : 0.5 * t.arm;
  sp.disp = 0.02; sp.far = 0; sp.cold = 0; sp.heat = 0; sp.safe = 0; sp.shade = 0; sp.grow = 1; sp.wide = 0;
  for (const i of t.f) {
    const f = RULES[i];
    sp.def += f.def || 0; sp.off += f.off || 0; sp.disp += f.disp || 0; sp.wide += f.wide || 0;
    sp.far |= f.far || 0; sp.cold += f.cold || 0; sp.heat += f.heat || 0; sp.shade += f.shade || 0; sp.grow += f.grow || 0;
    sp.safe = sp.safe > (f.safe || 0) ? sp.safe : f.safe || 0;
  }
  sp.drag = 1 - 0.05 * cost(t);
  sp.tasteOf = []; sp.rivalOf = []; // by species id; the traits behind them never change
}

// Can a lineage with traits t, living in surroundings c, come up with innovation i?
export function possible(i, t, c) {
  const x = RULES[i], w = x.when;
  return c.epoch >= x.since && suits(x, t) && !COVERS[i].some((j) => t.f.includes(j)) && (x.up < 0 || t.f.includes(x.up)) && ready(x, t.f)
    && !(w.o2 > c.o2) && !(w.soil > c.soil) && !(w.hot > c.hot) && !(w.cold < c.cold) && !(w.deep && !c.deep)
    && (!x.near || x.near.some((j) => c.near.has(j)));
}
// Why not, in words. For people and agents only: nothing here touches the world.
function blocked(i, t, c) {
  const x = RULES[i], w = x.when, name = (text) => text.split("|").map((id) => INNOVATIONS[INDEX[id]].id).join(" or "), out = [];
  if (COVERS[i].some((j) => t.f.includes(j))) return "the species already has it, or an improvement of it";
  if (c.epoch < x.since) return "it cannot appear yet";
  if (!x.g.includes(t.guild)) out.push(`a ${x.g.map((g) => GUILD[g]).join(" or ")}`);
  if (!x.hab.includes(t.hab)) out.push(`life in ${x.hab.map((h) => HAB[h]).join(" or ")}`);
  if (x.up >= 0 && !t.f.includes(x.up)) out.push(INNOVATIONS[x.up].id);
  x.needs.forEach((any, k) => { if (!any.some((j) => t.f.includes(j))) out.push(name(INNOVATIONS[i].needs[k])); });
  if (w.o2 > c.o2) out.push(`oxygen index ${w.o2} (now ${c.o2.toFixed(2)})`);
  if (w.soil > c.soil) out.push(`soil ${w.soil} where the parent lives (now ${c.soil.toFixed(2)})`);
  if (w.hot > c.hot) out.push(`a parent that lives where it is ${w.hot}°C or warmer`);
  if (w.cold < c.cold) out.push(`a parent that lives where it is ${w.cold}°C or colder`);
  if (w.deep && !c.deep) out.push("a parent that lives in the deep sea");
  if (x.near && !x.near.some((j) => c.near.has(j))) out.push(`a neighbour that has ${name(w.near)}`);
  return `it needs ${out.join(", ")}`;
}
export function gain(t, i) { t.f = [...t.f.filter((j) => j !== RULES[i].up), i].sort((a, b) => a - b); }

// Parts nothing else in the body depends on.
const spares = (f) => f.filter((i) => { const rest = f.filter((j) => j !== i); return rest.every((j) => ready(RULES[j], rest)); });
function drop(t, i) { // lose a part, or fall back to what it improved
  t.f = t.f.filter((j) => j !== i);
  if (RULES[i].up >= 0) gain(t, RULES[i].up);
}

// What a contributor may change in one epoch: a species is a step away from its parent.
export const LIMITS = { size: 1.5, temperature: 6, tolerance: 2, arms: 1.2 };
const FIELDS = { size: ["size", 0, 10], temperature: ["topt", -20, 45], tolerance: ["tw", 3, 12], arms: ["arm", 0, 4] };
const KEYS = [...Object.keys(FIELDS), "habitat", "feeding", "add", "drop"];
const isNumber = (x) => typeof x === "number" && Number.isFinite(x);

// Traits of the child of `parent` with `change`, in surroundings c: { t, lost } or { error, message }.
export function design(parent, change, c) {
  const no = (error, message) => ({ error, message });
  if (change === undefined) return no("bad_change", "change is missing");
  if (change === null || typeof change !== "object" || Array.isArray(change)) return no("bad_change", "change must be an object");
  const unknown = Object.keys(change).find((k) => !KEYS.includes(k));
  if (unknown !== undefined) return no("bad_change", `change has an unknown field; use ${KEYS.join(", ")}`);
  if (!Object.keys(change).length) return no("bad_change", "change is empty: the child would be a copy of its parent");
  const t = { ...parent, f: [...parent.f] };
  for (const [key, [field, lo, hi]] of Object.entries(FIELDS)) {
    if (change[key] === undefined) continue;
    const by = change[key];
    if (!isNumber(by) || by < -LIMITS[key] || by > LIMITS[key]) return no("too_far", `${key} may change by at most ${LIMITS[key]} in one step`);
    t[field] += by;
    if (t[field] < lo || t[field] > hi) return no("out_of_range", `${key} must stay between ${lo} and ${hi}`);
  }
  if (change.habitat !== undefined) {
    const to = HAB.indexOf(change.habitat);
    if (to < 0) return no("bad_change", `habitat must be one of ${HAB.join(", ")}`);
    if (to - t.hab > 1 || t.hab - to > 1) return no("too_far", "water and land are two steps apart: go through shore");
    t.hab = to;
  }
  if (change.feeding !== undefined) {
    const to = GUILD.indexOf(change.feeding);
    if (to < 1) return no("bad_change", "feeding must be grazer or predator");
    if (t.guild === 0 && !(to === 1 && t.hab === 0 && t.size < 3)) return no("too_far", "only a small producer in water (size under 3) can turn into a grazer");
    t.guild = to;
  }
  legalize(t); // a new way of life can cost parts that do not work there
  const known = (id) => (typeof id === "string" && Object.hasOwn(INDEX, id) ? INDEX[id] : -1);
  if (change.drop !== undefined) {
    const i = known(change.drop);
    if (!spares(t.f).includes(i)) return no("cannot_drop", "the species has no such part, or another part depends on it");
    drop(t, i);
  }
  if (change.add !== undefined) {
    const i = known(change.add);
    if (i < 0) return no("not_possible", "there is no part with that id");
    if (!possible(i, t, c)) return no("not_possible", `${INNOVATIONS[i].id} cannot appear in this species now: ${blocked(i, t, c)}`);
    gain(t, i);
  }
  if (!legal(t)) return no("over_budget", `the body costs ${cost(t).toFixed(2)}; the limit is ${BUDGET}`);
  return { t, lost: parent.f.filter((i) => !COVERS[i].some((j) => t.f.includes(j))).map((i) => INNOVATIONS[i].id).filter((id) => id !== change.drop) };
}

// The innovations a species could take next, by id.
export const openTo = (t, c) => INNOVATIONS.filter((_, i) => possible(i, t, c)).map((x) => x.id);

// Small natural change, or a bigger one when a designer asks for it.
// c is what surrounds the parent: World.around(parent).
export function mutate(t, rng, c, scale = 1) {
  const m = { ...t };
  m.size += 0.6 * scale * rng.norm(); m.topt += 2.5 * scale * rng.norm();
  m.tw += 0.8 * scale * rng.norm(); m.arm += 0.5 * scale * rng.norm();
  if (rng.u() < 0.16) m.hab = clamp(m.hab + (rng.u() < 0.5 ? -1 : 1), 0, 2);
  if (m.guild > 0 && rng.u() < 0.08) m.guild = 3 - m.guild;
  if (m.guild === 0 && m.hab === 0 && m.size < 3 && rng.u() < 0.03) m.guild = 1; // tiny drifters that start to feed on others
  legalize(m);
  if (rng.u() < 0.75) {
    const spare = spares(m.f);
    if (spare.length && rng.u() < 0.15) {
      drop(m, rng.pick(spare));
      legalize(m);
    } else {
      const open = []; for (let i = 0; i < RULES.length; i++) if (possible(i, m, c)) for (let k = 0; k < DEPTH[i]; k++) open.push(i);
      if (open.length && rng.u() < 0.6) gain(m, rng.pick(open)); // building on what is there comes easier than starting afresh
    }
  }
  return m;
}

// --- names -----------------------------------------------------------------------
const S1 = ["Ar", "Bel", "Cor", "Dra", "El", "Fen", "Gal", "Hy", "Ix", "Kel", "Lo", "Mar", "Ner", "Or", "Pel", "Quil", "Ras", "Sil", "Tor", "Um", "Vel", "Xan", "Yr", "Zeph"];
const S2 = ["a", "an", "e", "ido", "o", "ola", "u", "ura", "yth", "era"];
const S3 = ["ria", "pus", "ton", "phyx", "don", "nia", "stes", "mura", "lis", "thra"];
const E1 = ["al", "bor", "cal", "den", "fus", "glac", "lut", "mir", "nox", "pal", "rub", "ser", "ten", "vir"];
const E2 = ["ens", "ida", "ulus", "ata", "icus", "osa", "ella", "aris"];

// By guild: attack rate, share of food turned into young, death rate, crowding.
const HUNT = [0, 3, 6], YIELD = [0, 0.6, 0.8], LOSS = [0.22, 0.14, 0.07], CROWD = [0, 0.35, 0.6], ROOM = [45, 32, 20];

// --- the world --------------------------------------------------------------------
export const DISASTERS = {
  impact:   { name: "Asteroid impact", len: 2, prod: 0.12, temp: -9, kill: 0.55 },
  volcano:  { name: "Supervolcano eruption", len: 4, prod: 0.4, temp: -5, kill: 0.2 },
  hothouse: { name: "Hothouse", len: 12, prod: 0.85, temp: 8, kill: 0 },
  icehouse: { name: "Ice age", len: 14, prod: 0.75, temp: -9, kill: 0 },
  anoxia:   { name: "Ocean anoxia", len: 5, prod: 1, sea: 0.25, temp: 1, kill: 0 },
  bloom:    { name: "Age of plenty", len: 8, prod: 1.5, temp: 1, kill: 0 },
};
const ODDS = [["impact", 0.0025], ["volcano", 0.007], ["hothouse", 0.006], ["icehouse", 0.006], ["anoxia", 0.006], ["bloom", 0.006]];

export class World {
  constructor(seed) {
    this.seed = seed; this.epoch = 0; this.species = []; this.alive = []; this.began = null;
    this.anomaly = 0; this.sea = 0.1; this.seaGoal = 0.1; this.disaster = null;
    this.o2 = 0; this.soil = new Float64Array(REGIONS); this.reefs = new Float64Array(REGIONS); // built up by living things
    this.names = new Set();
    const rng = this.rng = new Rng(`${VERSION}|${seed}|0|start`);
    // Height: a few round continents on a cylinder.
    this.h = new Float64Array(REGIONS);
    const hills = Array.from({ length: 4 }, () => [rng.u() * COLS, rng.u() * ROWS, 0.8 + rng.u() * 0.9]);
    for (let r = 0; r < REGIONS; r++) {
      const x = r % COLS, y = Math.floor(r / COLS);
      let v = -0.55 + 0.25 * rng.norm();
      for (const [hx, hy, a] of hills) {
        let dx = x - hx; if (dx < 0) dx = -dx; if (dx > COLS / 2) dx = COLS - dx;
        const dy = y - hy;
        v += a * dexp(-(dx * dx + dy * dy) / 2.2);
      }
      this.h[r] = v;
    }
    this.near = []; this.farNear = [];
    for (let r = 0; r < REGIONS; r++) {
      const x = r % COLS, y = Math.floor(r / COLS), a = [], b = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const d = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy), yy = y + dy;
        if (!d || d > 2 || yy < 0 || yy >= ROWS) continue;
        (d === 1 ? a : b).push(yy * COLS + (x + dx + COLS) % COLS);
      }
      this.near.push(a); this.farNear.push(b);
    }
    this.climate();
    const base = { hab: 0, tw: 7, arm: 0, f: [] };
    const seas = [...Array(REGIONS).keys()].filter((r) => !this.land[r]);
    const home = seas.sort((p, q) => this.temp[q] - this.temp[p] || p - q)[Math.floor(seas.length / 3)];
    this.add({ ...base, guild: 0, size: 1.5, topt: this.temp[home] }, null, null, [[home, 0.5]]);
    this.add({ ...base, guild: 1, size: 2.5, topt: this.temp[home] }, null, null, [[home, 0.1]]);
  }

  climate() {
    const d = this.disaster && DISASTERS[this.disaster.kind];
    this.temp = new Float64Array(REGIONS); this.prod = new Float64Array(REGIONS); this.land = new Uint8Array(REGIONS);
    const extra = d ? d.temp : 0;
    for (let r = 0; r < REGIONS; r++) {
      const y = Math.floor(r / COLS), lat = (y < 2 ? 2 - y : y - 2) / 2;
      this.land[r] = this.h[r] > this.sea ? 1 : 0;
      const up = this.h[r] - this.sea;
      this.temp[r] = 27 - 26 * lat + this.anomaly + extra - (up > 0.5 ? 8 * (up - 0.5) : 0);
      let p = 1.25 - 0.45 * lat;
      if (!this.land[r] && up < -0.6) p *= 0.6; // open ocean is poor
      if (d) { p *= d.prod; if (d.sea && !this.land[r]) p *= d.sea; }
      p *= this.land[r] ? 0.7 + 0.6 * this.soil[r] : 1 + 0.35 * this.reefs[r];
      this.prod[r] = p;
    }
  }

  name(parent, renew) {
    const rng = this.rng;
    for (let i = 0; ; i++) {
      const genus = parent && !renew && i < 8 ? parent.name.split(" ")[0] : rng.pick(S1) + rng.pick(S2) + rng.pick(S3);
      const n = `${genus} ${rng.pick(E1)}${rng.pick(E2)}`;
      if (!this.names.has(n)) { this.names.add(n); return n; }
    }
  }

  add(t, parent, by, places) {
    const p = parent === null ? null : this.species[parent];
    const renew = p && (p.t.guild !== t.guild || p.t.hab !== t.hab || p.t.f.join() !== t.f.join());
    const sp = { id: this.species.length, name: this.name(p, renew), parent, by, born: this.epoch, died: null,
      t: { ...t, f: [...t.f] }, n: new Float64Array(REGIONS), total: 0, range: 0 };
    derive(sp);
    for (const [r, x] of places) sp.n[r] += x;
    this.species.push(sp); this.alive.push(sp);
    return sp;
  }

  // What a species has around it. `near` holds the innovations of everyone who shares a region with it.
  around(sp) {
    if (this.lookedAt !== this.epoch) { this.lookedAt = this.epoch; this.looks = []; this.kinds = []; }
    if (this.looks[sp.id]) return this.looks[sp.id];
    const c = { epoch: this.epoch, o2: this.o2, soil: 0, hot: -99, cold: 99, deep: false, near: new Set() };
    for (let r = 0; r < REGIONS; r++) {
      if (!sp.n[r]) continue;
      if (!this.kinds[r]) { const k = this.kinds[r] = new Set(); for (const s of this.alive) if (s.n[r]) for (const i of s.t.f) k.add(i); }
      for (const i of this.kinds[r]) c.near.add(i);
      if (this.land[r] && this.soil[r] > c.soil) c.soil = this.soil[r];
      if (this.temp[r] > c.hot) c.hot = this.temp[r];
      if (this.temp[r] < c.cold) c.cold = this.temp[r];
      if (!this.land[r] && this.h[r] - this.sea < -0.6) c.deep = true;
    }
    return this.looks[sp.id] = c;
  }

  fit(sp, r) { // climate and habitat match, 0..1
    const t = sp.t, land = this.land[r];
    const home = t.hab === 1 ? 0.85 : (t.hab === 2) === (land === 1) ? 1 : 0;
    if (!home) return 0;
    let d = this.temp[r] - t.topt;
    if (d < 0) { d += sp.cold; if (d > 0) d = 0; } else { d -= sp.heat; if (d < 0) d = 0; }
    return home * sp.grow * dexp(-d * d / (2 * t.tw * t.tw));
  }

  // How well i feeds on j.
  taste(i, j) {
    if (i.t.guild === 0 || (i.t.guild === 1) !== (j.t.guild === 0)) return 0;
    const gap = i.t.size - j.t.size - (i.t.guild === 1 ? 0.8 : 1.2);
    const w = (i.t.guild === 1 ? 2.2 : 1.5) + i.wide;
    return dexp(-gap * gap / (2 * w * w)) * (0.12 + 0.88 / (1 + dexp(1.3 * (j.def - i.off) - 0.6)));
  }
  static rivalry(i, j) {
    const d = i.t.size - j.t.size;
    let a = 0.35 + 0.65 * dexp(-d * d / 1.6);
    if (i.t.guild === 0) a *= 1 + j.shade - 0.5 * i.shade; // tall plants shade the others
    return a;
  }

  // Per-capita growth of each species of `group` in region r, given biomasses x.
  rates(group, x, r, taste, rival, out) {
    const k = group.length, eat = this.eat, K = 1.0 * this.prod[r];
    for (let i = 0; i < k; i++) {
      const sp = group[i], fit = this.fitNow[i];
      let crowd = 0;
      const base = i * k;
      for (let j = 0; j < k; j++) crowd += rival[base + j] * x[j];
      if (sp.t.guild === 0) { out[i] = 1.3 * fit * sp.drag * (1 - crowd / K) - LOSS[0]; eat[i] = 0; continue; }
      let food = 0;
      for (let j = 0; j < k; j++) food += taste[base + j] * x[j];
      const g = sp.t.guild, hunt = HUNT[g] * fit * sp.drag / (1 + 1.6 * food);
      eat[i] = hunt; // grazing pressure per unit of taste
      out[i] = YIELD[g] * hunt * food - LOSS[g] - CROWD[g] * crowd;
    }
    for (let i = 0; i < k; i++) {
      if (!eat[i]) continue;
      for (let j = 0; j < k; j++) { const a = taste[i * k + j]; if (a) out[j] -= eat[i] * a * x[i]; }
    }
  }

  // Who lives in region r, and how they act on each other.
  meet(r) {
    const group = this.alive.filter((s) => s.n[r] > 0), k = group.length;
    const taste = new Float64Array(k * k), rival = new Float64Array(k * k), x = new Float64Array(k), out = new Float64Array(k);
    this.fitNow = new Float64Array(k); this.eat = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      const a = group[i];
      x[i] = a.n[r]; this.fitNow[i] = this.fit(a, r);
      for (let j = 0; j < k; j++) {
        const b = group[j];
        let v = a.tasteOf[b.id];
        if (v === undefined) {
          v = a.tasteOf[b.id] = i === j ? 0 : this.taste(a, b);
          a.rivalOf[b.id] = a.t.guild === b.t.guild ? World.rivalry(a, b) : 0;
        }
        taste[i * k + j] = v; rival[i * k + j] = a.rivalOf[b.id];
      }
    }
    return { group, x, taste, rival, out };
  }

  ecology(r) {
    const { group, x, taste, rival, out } = this.meet(r), k = group.length;
    for (let s = 0; k && s < STEPS; s++) {
      this.rates(group, x, r, taste, rival, out);
      for (let i = 0; i < k; i++) x[i] *= dexp(DT * clamp(out[i], -3, 1.5));
    }
    for (let i = 0; i < k; i++) { // good and bad luck, which only the rare do not survive
      const n = x[i] * dexp(0.12 * this.rng.norm());
      group[i].n[r] = n < DEAD ? 0 : n;
    }
  }

  // What a newcomer would gain per unit time in region r right now. Used by designers.
  invasion(t, r) {
    if (this.scanned !== this.epoch) { this.scanned = this.epoch; this.scan = []; }
    let m = this.scan[r];
    if (!m) { m = this.scan[r] = this.meet(r); this.rates(m.group, m.x, r, m.taste, m.rival, m.out); m.eat = this.eat; }
    const sp = { t }; derive(sp);
    const fit = this.fit(sp, r);
    let crowd = 0, food = 0, lost = 0;
    for (let j = 0; j < m.group.length; j++) {
      const o = m.group[j];
      if (o.t.guild === t.guild) crowd += World.rivalry(sp, o) * m.x[j];
      food += this.taste(sp, o) * m.x[j];
      if (m.eat[j]) lost += m.eat[j] * this.taste(o, sp) * m.x[j];
    }
    if (t.guild === 0) return 1.3 * fit * sp.drag * (1 - crowd / this.prod[r]) - LOSS[0] - lost;
    const g = t.guild;
    return YIELD[g] * HUNT[g] * fit * sp.drag * food / (1 + 1.6 * food) - LOSS[g] - CROWD[g] * crowd - lost;
  }

  spread() {
    for (const sp of this.alive) {
      const next = sp.n.slice();
      for (let r = 0; r < REGIONS; r++) {
        if (!sp.n[r]) continue;
        const send = (list, share) => {
          for (const q of list) {
            if (this.fit(sp, q) < 0.15) continue;
            const m = sp.n[r] * share; next[r] -= m; next[q] += m;
          }
        };
        send(this.near[r], sp.disp);
        if (sp.far) send(this.farNear[r], sp.disp / 6);
      }
      for (let r = 0; r < REGIONS; r++) sp.n[r] = next[r] < DEAD ? 0 : next[r];
    }
  }

  parts(sp) { // connected pieces of its range
    const seen = new Uint8Array(REGIONS), out = [];
    for (let r = 0; r < REGIONS; r++) {
      if (!sp.n[r] || seen[r]) continue;
      const part = [r]; seen[r] = 1;
      for (let i = 0; i < part.length; i++) for (const q of this.near[part[i]]) if (sp.n[q] && !seen[q]) { seen[q] = 1; part.push(q); }
      out.push(part);
    }
    return out;
  }

  speciate() {
    const rng = this.rng, count = [0, 0, 0];
    for (const sp of this.alive) count[sp.t.guild]++;
    const pace = count.map((n, g) => { const full = n / ROOM[g]; return 0.4 + full * full; }); // empty niches fill fast
    for (const sp of this.alive.slice()) {
      const parts = this.parts(sp);
      if (!parts.length) continue;
      const split = parts.length > 1;
      if (rng.u() >= (split ? 0.06 : 0.015 + 0.0015 * sp.range) / pace[sp.t.guild]) continue;
      const t = mutate(sp.t, rng, this.around(sp));
      if (!legal(t)) continue;
      const part = parts[split ? 1 + rng.int(parts.length - 1) : 0], places = [];
      if (split) { // the isolated population becomes the new species
        for (const r of part) { places.push([r, sp.n[r]]); sp.n[r] = 0; }
      } else {
        const r = rng.pick(part), m = 0.15 * sp.n[r]; sp.n[r] -= m; places.push([r, m > 0.01 ? m : 0.01]);
      }
      this.add(t, sp.id, null, places);
    }
  }

  // designs: [{ by, parent, change, region? }] in the order they take effect.
  // Returns one { species } or { error, message } for each.
  accept(designs) {
    return designs.map((d) => {
      const p = this.species[d.parent];
      if (!p || p.died !== null || !p.n) return { error: "parent_extinct", message: "the parent is not alive" };
      const made = design(p.t, d.change, this.around(p));
      if (made.error) return made;
      const probe = { t: made.t }; derive(probe);
      const reach = (r) => Number.isInteger(r) && r >= 0 && r < REGIONS && (p.n[r] > 0 || this.near[r].some((q) => p.n[q] > 0));
      let best = -1, fit = 0;
      if (d.region !== undefined && d.region !== null) {
        if (!reach(d.region)) return { error: "out_of_reach", message: "the parent does not live in or next to that region" };
        best = d.region;
      } else for (let r = 0; r < REGIONS; r++) if (reach(r)) { const f = this.fit(probe, r); if (f > fit) { fit = f; best = r; } }
      if (best < 0) return { error: "no_home", message: "no region in reach suits this species" };
      return { species: this.add(made.t, p.id, d.by, [[best, 0.03]]).id };
    });
  }

  // One epoch. `beacon` is the public random value drawn after submissions closed.
  step(beacon, designs = []) {
    this.epoch++; this.began = null;
    const rng = this.rng = new Rng(`${VERSION}|${this.seed}|${this.epoch}|${beacon}`);
    // climate
    this.anomaly = 0.97 * this.anomaly + 0.45 * rng.norm();
    if (rng.u() < 0.02) this.seaGoal = -0.25 + 0.75 * rng.u();
    this.sea += 0.08 * (this.seaGoal - this.sea);
    if (this.disaster && --this.disaster.left <= 0) this.disaster = null;
    let kill = 0;
    if (!this.disaster) for (const [kind, p] of ODDS) {
      if (rng.u() >= p) continue;
      this.disaster = { kind, left: DISASTERS[kind].len }; kill = DISASTERS[kind].kill;
      this.began = kind;
      break;
    }
    this.climate();
    if (kill) for (const sp of this.alive) for (let r = 0; r < REGIONS; r++) {
      if (sp.n[r]) sp.n[r] *= 1 - kill * (1 - sp.safe) * (0.6 + 0.8 * rng.u());
    }
    const verdicts = this.accept(designs);
    this.speciate();
    for (let r = 0; r < REGIONS; r++) this.ecology(r);
    this.spread();
    // bookkeeping, slow adaptation, extinction
    const left = [];
    for (const sp of this.alive) {
      let total = 0, warm = 0, range = 0;
      for (let r = 0; r < REGIONS; r++) if (sp.n[r]) { total += sp.n[r]; warm += sp.n[r] * this.temp[r]; range++; }
      sp.total = total; sp.range = range;
      if (!range) { sp.died = this.epoch; continue; }
      sp.t.topt += 0.03 * (warm / total - sp.t.topt);
      left.push(sp);
    }
    this.alive = left;
    // Living things change the world: air from producers, soil from land plants, reefs from their builders.
    let green = 0;
    const plant = new Float64Array(REGIONS), stone = new Float64Array(REGIONS);
    for (const sp of left) if (sp.t.guild === 0) for (let r = 0; r < REGIONS; r++) {
      green += sp.n[r]; plant[r] += sp.n[r];
      if (sp.t.f.includes(INDEX.reef)) stone[r] += sp.n[r];
    }
    this.o2 += 0.0024 * (green / REGIONS) * (1 - this.o2) - 0.0002 * this.o2;
    for (let r = 0; r < REGIONS; r++) {
      const s = this.land[r] ? 0.006 * plant[r] : 0, k = this.land[r] ? 0 : 0.03 * stone[r];
      this.soil[r] += s * (1 - this.soil[r]) - 0.002 * this.soil[r];
      this.reefs[r] += k * (1 - this.reefs[r]) - 0.01 * this.reefs[r];
    }
    return verdicts;
  }

  // Everything the next epoch depends on. JSON keeps every bit of a number, so a restored world goes on
  // exactly as the original would. `past` adds extinct species, which only names and stories need.
  save() {
    const { seed, epoch, anomaly, sea, seaGoal, disaster, o2 } = this;
    return { version: VERSION, seed, epoch, anomaly, sea, seaGoal, disaster, o2, soil: [...this.soil], reefs: [...this.reefs], count: this.species.length,
      alive: this.alive.map(({ id, name, parent, by, born, t, n, total, range }) => ({ id, name, parent, by, born, t, n: [...n], total, range })) };
  }
  static restore(s, past = []) {
    if (s.version !== VERSION) throw new Error(`state of ${s.version}, engine ${VERSION}`);
    const w = new World(s.seed);
    Object.assign(w, { epoch: s.epoch, anomaly: s.anomaly, sea: s.sea, seaGoal: s.seaGoal, disaster: s.disaster && { ...s.disaster }, o2: s.o2,
      soil: Float64Array.from(s.soil), reefs: Float64Array.from(s.reefs), species: new Array(s.count), alive: [], names: new Set() });
    for (const p of past) { w.species[p.id] = { ...p, t: { ...p.t, f: [...p.t.f] } }; w.names.add(p.name); }
    for (const a of s.alive) {
      const sp = { ...a, died: null, t: { ...a.t, f: [...a.t.f] }, n: Float64Array.from(a.n) };
      derive(sp); w.species[a.id] = sp; w.names.add(a.name); w.alive.push(sp);
    }
    w.climate();
    return w;
  }

  // Canonical text of the state; its sha256 is the epoch's fingerprint.
  canonical() {
    const q = (x) => Math.floor(x * 1e6 + 0.5);
    return JSON.stringify([VERSION, this.seed, this.epoch, q(this.anomaly), q(this.sea), q(this.o2), [...this.soil].map(q), [...this.reefs].map(q), this.species.length,
      this.alive.map((s) => [s.id, s.name, s.parent, s.by, s.born, s.t.guild, s.t.hab, s.t.f, q(s.t.size), q(s.t.topt), q(s.t.tw), q(s.t.arm), [...s.n].map(q)])]);
  }
}

// sha256 of ASCII text, in plain code because the state is hashed in places without await.
export function sha256(text) {
  const K = [], H = [];
  for (let n = 2; K.length < 64; n++) { // the first 64 primes; roots only pick constants, checked against node:crypto
    let prime = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (!prime) continue;
    const frac = (x) => Math.floor((x - Math.floor(x)) * 4294967296) | 0;
    if (H.length < 8) H.push(frac(Math.sqrt(n)));
    K.push(frac(Math.cbrt(n)));
  }
  const len = text.length, words = new Int32Array(((len + 8 >> 6) + 1) * 16), W = new Int32Array(64);
  for (let i = 0; i < len; i++) words[i >> 2] |= text.charCodeAt(i) << 24 - i % 4 * 8;
  words[len >> 2] |= 0x80 << 24 - len % 4 * 8;
  words[words.length - 2] = Math.floor(len / 536870912); words[words.length - 1] = len << 3;
  const rot = (x, n) => (x >>> n) | (x << 32 - n);
  for (let o = 0; o < words.length; o += 16) {
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      if (i < 16) W[i] = words[o + i];
      else { const x = W[i - 15], y = W[i - 2]; W[i] = W[i - 16] + W[i - 7] + (rot(x, 7) ^ rot(x, 18) ^ x >>> 3) + (rot(y, 17) ^ rot(y, 19) ^ y >>> 10) | 0; }
      const t = h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + (e & f ^ ~e & g) + K[i] + W[i] | 0;
      const u = (rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + (a & b ^ a & c ^ b & c) | 0;
      h = g; g = f; f = e; e = d + t | 0; d = c; c = b; b = a; a = t + u | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = H[i] + v | 0; });
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
