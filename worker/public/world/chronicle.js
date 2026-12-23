// Turns a running world into numbers for the page and entries for the chronicle. It reads the world and
// never changes it. Every sentence is a fixed template filled with results: contributors write no text.
import { DISASTERS, GUILD, HAB, INNOVATIONS, REGIONS } from "./engine.js";

export const describe = (t) => {
  const parts = t.f.map((i) => INNOVATIONS[i].name);
  return `${GUILD[t.guild]}, ${HAB[t.hab]}, size ${t.size.toFixed(1)}, best at ${Math.round(t.topt)}°C${parts.length ? `, with ${parts.join(", ")}` : ""}`;
};
const is = (i, id) => INNOVATIONS[i].id === id || INNOVATIONS[i].up === id;

export class Recorder {
  constructor(saved = {}) {
    this.ruler = saved.ruler ?? null; this.reign = saved.reign ?? 0; this.crisis = saved.crisis ?? null; this.hunters = saved.hunters ?? false;
    this.ruled = new Set(saved.ruled); this.marks = new Set(saved.marks);
    this.found = saved.found ?? {}; // innovation id -> [epoch, species]
  }
  save() {
    const { ruler, reign, crisis, hunters, found } = this;
    return { ruler, reign, crisis, hunters, found, ruled: [...this.ruled], marks: [...this.marks] };
  }

  // Call once after every step. Entries: { kind, species, text }.
  read(w) {
    const e = w.epoch, entries = [], say = (kind, species, text) => entries.push({ kind, species, text });
    const mass = new Array(REGIONS * 3).fill(0), top = new Array(REGIONS).fill(-1), best = new Array(REGIONS).fill(0), count = [0, 0, 0];
    let lead = null;
    for (const s of w.alive) {
      count[s.t.guild]++;
      if (!lead || s.total > lead.total) lead = s;
      for (let r = 0; r < REGIONS; r++) {
        mass[r * 3 + s.t.guild] += s.n[r];
        if (s.n[r] > best[r]) { best[r] = s.n[r]; top[r] = s.id; }
      }
    }

    if (w.began) {
      const { name, len } = DISASTERS[w.began];
      say("event", null, `${name} begins`);
      if (w.began !== "bloom") this.crisis = { name, from: e, end: e + len + 3 };
    }
    // A first counts once a species that has it has lived ten epochs.
    const once = (key, id, text) => { if (!this.marks.has(key)) { this.marks.add(key); say("first", id, text); } };
    const line = (s) => { const out = []; for (let p = s.parent; p !== null; p = w.species[p].parent) out.push(w.species[p]); return out; };
    for (const s of w.alive) {
      if (e - s.born !== 10) continue;
      const has = (id) => s.t.f.some((i) => is(i, id));
      for (const i of s.t.f) if (!this.found[INNOVATIONS[i].id]) { this.found[INNOVATIONS[i].id] = [e, s.id]; say("first", s.id, `First ${INNOVATIONS[i].name}: ${s.name}`); }
      if (s.t.hab === 1) once("shore", s.id, `First life on the shore: ${s.name}`);
      if (s.t.hab === 2) once(`land${s.t.guild}`, s.id, `First ${GUILD[s.t.guild]} fully on land: ${s.name}`);
      if (s.t.guild === 2) once("hunter", s.id, `First predator: ${s.name}`);
      if (s.t.hab === 0 && !this.marks.has("back") && line(s).some((p) => p.t.hab === 2)) once("back", s.id, `First return from land to water: ${s.name}`);
      if (!has("wings") && !this.marks.has("grounded") && line(s).some((p) => p.t.f.some((i) => is(i, "wings")))) once("grounded", s.id, `First flier to lose its wings: ${s.name}`);
    }
    const air = Math.floor(w.o2 * 10 + 1e-9);
    if (air >= 1) { const key = `air${air}`; if (!this.marks.has(key)) { this.marks.add(key); say("world", null, `Producers raise the oxygen index to 0.${air}`); } }
    if (!this.marks.has("soil") && w.soil.some((x) => x > 0.3)) { this.marks.add("soil"); say("world", null, "Land plants build the first deep soil"); }

    const died = [];
    for (const s of w.species) {
      if (!s || s.died !== e) continue;
      died.push(s.id);
      if (e - s.born >= 350) say("end", s.id, `${s.name} dies out after ${e - s.born} epochs`);
    }
    if (this.crisis && e >= this.crisis.end) {
      // Species die out all the time, so a crisis counts only against the same span just before it.
      const { from, name } = this.crisis, span = e - from;
      const loss = (a) => {
        const there = w.species.filter((s) => s && s.born < a && (s.died === null || s.died >= a));
        return [there.length, there.filter((s) => s.died !== null && s.died <= a + span).length];
      };
      const [all, lost] = loss(from), [usualAll, usualLost] = loss(from - span - 1), share = lost / all, usual = usualLost / usualAll;
      if (all >= 10 && usualAll >= 10 && share >= 0.3 && share >= 1.5 * usual) {
        say("mass", null, `Mass extinction: ${lost} of ${all} species are gone ${span} epochs after the ${name.toLowerCase()} began (${Math.round(100 * share)}%, against ${Math.round(100 * usual)}% in the same span before)`);
      }
      this.crisis = null;
    }
    if (lead) {
      if (this.ruler === lead.id) this.reign++; else { this.ruler = lead.id; this.reign = 1; }
      if (this.reign === 15 && !this.ruled.has(lead.id)) { this.ruled.add(lead.id); say("ruler", lead.id, `${lead.name} becomes the most abundant species: ${describe(lead.t)}`); }
    }
    for (const s of w.alive) if (s.by !== null && e - s.born === 300) say("survivor", s.id, `${s.name}, designed by a contributor, has lasted 300 epochs`);
    if (this.hunters && !count[2]) say("end", null, "The last predator is gone");
    this.hunters = count[2] > 0;
    if (!w.alive.length) say("end", null, "Nothing is left alive");

    const round = (x) => Math.round(x * 1000) / 1000;
    return {
      entries, died,
      frame: { epoch: e, count, warming: round(w.anomaly + (w.disaster ? DISASTERS[w.disaster.kind].temp : 0)), o2: round(w.o2), event: w.disaster ? w.disaster.kind : null,
        lead: lead ? lead.id : null, mass: mass.map(round), top, land: [...w.land], temp: [...w.temp].map((x) => Math.round(x * 10) / 10), soil: [...w.soil].map(round) },
    };
  }
}

// What stays on record of a species: its traits at birth.
export const card = (s) => ({ id: s.id, name: s.name, parent: s.parent, by: s.by, born: s.born, died: s.died, t: { ...s.t, f: [...s.t.f] } });

// How an account is shown. ':' cannot occur in a GitHub login: src/google.js and saveAccount in src/auth.js use it.
export function person(handle) {
  const [kind, id] = handle.split(":");
  return id === undefined ? `@${handle}` : `${kind === "google" ? "Google" : "GitHub"} user ${id}`;
}
