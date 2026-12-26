// Reads the living world for somebody who wants to design a species, and tries a design in possible futures.
// The command line, the page and its prompt share this file. Nothing here changes a running world or sends anything.
import { BUDGET, DISASTERS, GUILD, HAB, INNOVATIONS, LIMITS, REGIONS, World, cost, design, openTo } from "./engine.js";
import { describe } from "./chronicle.js";

export const label = (s) => `${s.name} (${s.id})`;
const places = (s) => [...s.n.keys()].filter((r) => s.n[r] > 0);
const home = (s) => places(s).sort((a, b) => s.n[b] - s.n[a]);
const ground = (w, r) => `region ${r}: ${w.land[r] ? "land" : "water"}, ${w.temp[r].toFixed(1)}°C`;
const largest = (list) => [...list].sort((a, b) => b.total - a.total);
const signed = (x) => (x >= 0 ? "+" : "") + x.toFixed(2);
const top = (list, n = 3) => list.slice(0, n).map(([o]) => label(o)).join(", ") || "none";
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

// Everything that acts on species s in region r of world w, strongest first.
function pressures(w, s, r) {
  const m = w.meet(r), k = m.group.length, i = m.group.indexOf(s);
  w.rates(m.group, m.x, r, m.taste, m.rival, m.out);
  const list = (f) => m.group.map((o, j) => [o, f(j)]).filter(([o, x]) => o !== s && x > 0.005).sort((a, b) => b[1] - a[1]);
  return { growth: m.out[i], fit: w.fit(s, r), eaters: list((j) => w.eat[j] * m.taste[j * k + i] * m.x[j]), food: list((j) => m.taste[i * k + j] * m.x[j]), rivals: list((j) => m.rival[i * k + j] * m.x[j]) };
}
// The share of a species' biomass that lives under the teeth of someone: loss per unit of time, averaged over its range.
const eaten = (w, s) => places(s).reduce((sum, r) => sum + s.n[r] * pressures(w, s, r).eaters.reduce((a, [, x]) => a + x, 0), 0) / s.total;
const openings = (w) => largest(w.alive.filter((s) => s.t.guild < 2)).slice(0, 25).filter((s) => eaten(w, s) < 0.02).slice(0, 6);

// ---------------------------------------------------------------------------
// Lists, as lines of text

const conditions = (w) => {
  const event = w.disaster && DISASTERS[w.disaster.kind], warming = w.anomaly + (event ? event.temp : 0);
  return `Oxygen index ${w.o2.toFixed(2)}, warming ${warming.toFixed(1)}°C. ${event ? `${event.name}, about ${w.disaster.left} epochs left` : "No disaster now"}. ${w.alive.length} living species.`;
};
const opening = (s) => `  ${label(s)}, ${GUILD[s.t.guild]}, ${HAB[s.t.hab]}, size ${s.t.size.toFixed(1)}, mass ${s.total.toFixed(2)}`;
const OPENINGS = "Openings: large species that hardly anyone eats. A grazer (for producers) or predator (for animals) of the right size and habitat would have them to itself:";

export function look(w, all = false) {
  const show = all ? w.alive : largest(w.alive).slice(0, 25), free = openings(w);
  return [conditions(w),
    all ? "All species by biomass (* designed by a contributor):" : "The 25 largest by biomass (* designed by a contributor; --all shows the rest):",
    ...largest(show).map((s) => `${String(s.id).padStart(5)}${s.by === null ? " " : "*"} ${s.name.padEnd(28)} mass ${s.total.toFixed(2).padStart(5)}  regions ${String(places(s).length).padStart(2)}  budget ${cost(s.t).toFixed(1)}/${BUDGET}  ${describe(s.t)}`),
    `\n${OPENINGS}`, ...(free.length ? free.map(opening) : ["  none now"])];
}

export function region(w, r) {
  return [`${ground(w, r)}, room for producers ${w.prod[r].toFixed(2)}. Next to it: ${w.near[r].join(", ")}.`,
    ...w.alive.filter((s) => s.n[r] > 0).sort((a, b) => b.n[r] - a.n[r]).map((s) => {
      const p = pressures(w, s, r);
      return `${String(s.id).padStart(5)} ${GUILD[s.t.guild].padEnd(9)} size ${s.t.size.toFixed(1).padStart(4)}  mass ${s.n[r].toFixed(3)}  growth ${signed(p.growth)}  eaten by ${top(p.eaters, 2)}${s.t.guild ? `; eats ${top(p.food, 2)}` : ""}`;
    })];
}

const canAdd = (w, s) => { const open = openTo(s.t, w.around(s)); return INNOVATIONS.filter((x) => open.includes(x.id)); };
const part = (x) => {
  const effects = ["grow", "def", "off", "disp", "far", "cold", "heat", "safe", "shade", "wide"].filter((k) => x[k]).map((k) => `${k} ${x[k]}`).join(", ");
  return `${x.id}: ${x.name}; cost ${(x.cost - (x.room || 0)).toFixed(1)}${effects ? `; ${effects}` : ""}`;
};
const EFFECTS = ["effects: grow faster growth; def harder to eat; off better at eating what defends itself; disp spreads faster; far also spreads two regions at once;",
  "  cold, heat degrees it bears beyond its range; safe share of a sudden disaster's deaths avoided; shade takes room from other producers; wide eats a wider range of sizes"];
const traits = (s) => `tolerance ${s.t.tw.toFixed(1)}, arms ${s.t.arm.toFixed(1)}, budget used ${cost(s.t).toFixed(2)} of ${BUDGET}`;
const living = (w, s, r) => { const p = pressures(w, s, r); return `  ${ground(w, r)}, mass ${s.n[r].toFixed(3)}, climate fit ${p.fit.toFixed(2)}; rivals: ${top(p.rivals, 2)}; eaten by: ${top(p.eaters, 2)}`; };
const has = (s) => `has: ${s.t.f.map((i) => INNOVATIONS[i].id).join(", ") || "no parts yet"}`;

export function options(w, s) {
  const at = home(s);
  return [`${label(s)}: ${describe(s.t)}`,
    `${traits(s)} (each point used slows growth by 5%)`,
    `lives in ${at.length} regions${at.length > 10 ? "; the 10 with most of it" : ""}:`, ...at.slice(0, 10).map((r) => living(w, s, r)),
    has(s), "can add (a negative cost makes room for other parts):",
    ...canAdd(w, s).map((x) => {
      const leads = INNOVATIONS.filter((y) => [...y.needs, y.up ?? ""].some((n) => n.split("|").includes(x.id))).map((y) => y.id);
      return `  ${part(x)}${leads.length ? `; leads to ${leads.slice(0, 5).join(", ")}${leads.length > 5 ? " and more" : ""}` : ""}`;
    }),
    ...EFFECTS,
    `limits for one step: ${Object.entries(LIMITS).map(([k, v]) => `${k} ±${v}`).join(", ")}; habitat ${HAB.join(" - ")}, one step; feeding ${GUILD.slice(1).join(" or ")}`];
}

// ---------------------------------------------------------------------------
// A design in possible futures

// What it would be today: { error, message }, or { lines, lost }.
export function start(state, { parent, change, region = null }) {
  const w = World.restore(state), p = Number.isInteger(parent) && w.species[parent];
  if (!p) return { error: "parent_extinct", message: `species ${parent} is not alive` };
  const made = design(p.t, change, w.around(p));
  if (made.error) return made;
  const parentLabel = label(p), [born] = w.accept([{ by: 0, parent, change, region }]);
  if (born.error) return born;
  const child = w.species[born.species], [r] = places(child), now = pressures(w, child, r);
  return { lost: made.lost, growth: now.growth, lines: [
    `child of ${parentLabel}: ${describe(made.t)}`,
    `budget ${cost(made.t).toFixed(2)} of ${BUDGET}${made.lost.length ? `; it loses ${made.lost.join(", ")}` : ""}`,
    `starts in ${ground(w, r)}: growth ${signed(now.growth)} (below 0 it shrinks), climate fit ${now.fit.toFixed(2)}`,
    `  rivals: ${top(now.rivals)}; eaten by: ${top(now.eaters)}${child.t.guild ? `; food: ${top(now.food)}` : ""}`] };
}

const draw = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

// The real random values are not known yet, so each run draws its own. Other contributors are left out.
// The same runs without the design show what it does to its parent. Call it only after start() found no error.
export function futures(state, { parent, change, region = null }, { runs = 40, epochs = 50, seconds = 60, onRun = () => {} } = {}) {
  const { epoch } = state, marks = [...new Set([5, 15, 30, 100, epochs])].filter((e) => e <= epochs).sort((x, y) => x - y), seen = marks.map(() => []);
  const lives = [], without = [], limit = Date.now() + seconds * 1000, slow = () => Date.now() > limit;
  const play = (designs, onEpoch) => { const w = World.restore(state); w.step(draw(), designs); while (onEpoch(w) && w.epoch < epoch + epochs) w.step(draw()); };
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
    onRun(i + 1);
  }
  const n = lives.length, kept = seen.at(-1).length, life = middle(lives), p = World.restore(state).species[parent];
  return { runs: n, epochs, alive: kept, life, lines: [
    `${n} possible futures${n < runs ? ` (stopped after ${seconds} seconds; ${runs} were asked for)` : ""}, median life ${life}${life === epochs ? " or more" : ""}:`,
    ...marks.map((m, i) => `  after ${String(m).padStart(3)} epochs: alive in ${seen[i].length}${seen[i].length ? `; median biomass ${middle(seen[i].map((e) => e[0])).toFixed(2)}, ${middle(seen[i].map((e) => e[1]))} regions, number ${middle(seen[i].map((e) => e[2]))} by biomass` : ""}`),
    ...(kept && without.length ? [`its parent ${label(p)} has ${p.total.toFixed(2)} now; after ${epochs} epochs ${middle(seen.at(-1).map((e) => e[3])).toFixed(2)} with this child, ${middle(without).toFixed(2)} without it`] : []),
    `Between two designs, a difference under ${Math.ceil(2 * Math.sqrt(n / 2))} of ${n} futures can be chance.`] };
}

// ---------------------------------------------------------------------------
// Three designs to start from, for somebody without an idea or an AI. Each follows one idea, and the rules accept all of them.
// The same world gives everybody the same three. They are starting points, chosen by their growth on the first day, not predictions.

const step = (from, to, most) => Number(Math.max(-most, Math.min(most, to - from)).toFixed(1));
const changes = (list) => Object.fromEntries(Object.entries(list).filter(([, v]) => v));

export function starters(state) {
  const w = World.restore(state), big = largest(w.alive), taken = new Set(), chosen = [];
  const best = (kind, list) => {
    const [first] = list.filter(({ design: d }) => !taken.has(d.parent) && Object.keys(d.change).length)
      .map((x) => ({ ...x, kind, at: start(state, x.design) })).filter((x) => !x.at.error).sort((a, b) => b.at.growth - a.at.growth);
    if (!first) return;
    taken.add(first.design.parent);
    chosen.push({ kind: first.kind, design: first.design, parent: w.species[first.design.parent].name, about: first.about });
  };
  // Something that hardly anybody eats, and the nearest relative that could learn to
  best("eat", openings(w).flatMap((food) => big.filter((s) => s.t.guild === food.t.guild + 1).slice(0, 8).map((s) => ({ about: food.name, design: { parent: s.id, change: changes({
    size: step(s.t.size, food.t.size + (s.t.guild === 1 ? 0.8 : 1.2), LIMITS.size), temperature: step(s.t.topt, food.t.topt, LIMITS.temperature),
    ...(food.t.hab !== s.t.hab && { habitat: HAB[s.t.hab + Math.sign(food.t.hab - s.t.hab)] }) }) } }))));
  // A region next door where the parent does not live
  best("move", big.slice(0, 12).flatMap((s) => [...new Set(places(s).flatMap((r) => w.near[r]))].filter((r) => !s.n[r] && Math.abs(w.temp[r] - s.t.topt) > 2)
    .map((r) => ({ about: r, design: { parent: s.id, change: changes({ temperature: step(s.t.topt, w.temp[r], LIMITS.temperature) }), region: r } }))));
  // A part that the parent does not have
  best("part", big.slice(0, 12).flatMap((s) => canAdd(w, s).map((x) => ({ about: x.name, design: { parent: s.id, change: { add: x.id } } }))));
  return chosen;
}

// ---------------------------------------------------------------------------
// For an AI chat that can neither read the world nor run anything

const PARENTS = [5, 4, 3]; // producers, grazers and predators that the prompt describes: an opening needs an animal to fill it
export function prompt(state) {
  const w = World.restore(state), free = openings(w), parents = PARENTS.flatMap((n, g) => largest(w.alive.filter((s) => s.t.guild === g)).slice(0, n));
  const adds = new Map(parents.map((s) => [s, canAdd(w, s)])), parts = INNOVATIONS.filter((x) => [...adds.values()].some((list) => list.includes(x)));
  return [
    "Design one species for a simulated planet that does not exist. Everything you need is below; you do not have to look anything up.",
    "",
    "GOAL",
    "The species should live long and spread. It is a child of one living species and a small step away from it. After your answer, a simulator plays its possible futures, and I will paste the result here so that you can improve it.",
    "",
    "HOW THE WORLD WORKS",
    "- A species lives where the temperature and the ground suit it. Water species live in water and land species on land. Shore species live in both, 15% less well.",
    "- Producers grow by themselves and compete for room. Similar sizes compete most, and very different ones still compete at a third of that strength.",
    "- Grazers eat producers, best about 0.8 smaller than themselves. Predators eat animals, best about 1.2 smaller. The further from that size, the less they get.",
    `- A body can cost at most ${BUDGET}, and every point used slows growth by 5%. Tolerance above 3, arms, life on the shore and most parts cost budget.`,
    "- A close copy of its parent only competes with it. Filling an opening, or eating what nobody eats yet, works better.",
    "",
    `THE WORLD AFTER EPOCH ${w.epoch}`,
    conditions(w),
    OPENINGS, ...(free.length ? free.map(opening) : ["  none now"]),
    "",
    "SPECIES THAT CAN BE THE PARENT (the number is in brackets)",
    ...parents.flatMap((s) => [`${label(s)}: ${describe(s.t)}; mass ${s.total.toFixed(2)}`, `  ${traits(s)}; ${has(s)}`,
      ...home(s).slice(0, 3).map((r) => living(w, s, r)), `  can add: ${adds.get(s).map((x) => x.id).join(", ") || "nothing now"}`]),
    "",
    "PARTS (a negative cost makes room for others)",
    ...parts.map(part), ...EFFECTS,
    "",
    "THE ANSWER",
    "One JSON object in a code block, then one or two sentences on the idea. The numbers here only show the form:",
    `{"parent": ${parents[0]?.id ?? 0}, "change": {"size": 0.5, "temperature": -2}, "region": ${parents[0] ? home(parents[0])[0] : 0}}`,
    `"parent" is the number of a species above. "change" needs at least one of these, and all numbers are differences from the parent:`,
    `- "size": by at most ${LIMITS.size}; the result stays within 0 and 10`,
    `- "temperature": the best temperature, by at most ${LIMITS.temperature} degrees; the result stays within -20 and 45`,
    `- "tolerance": by at most ${LIMITS.tolerance}; the result stays within 3 and 12`,
    `- "arms": weapons and armour, by at most ${LIMITS.arms}; the result stays within 0 and 4`,
    `- "habitat": "water", "shore" or "land", one step from the parent`,
    `- "feeding": "grazer" or "predator"; a producer can only become a grazer, and only in water and under size 3`,
    `- "add": one part from the parent's list; "drop": one part that it has`,
    `"region" is optional: a region where the parent lives or one next to it. Regions have the numbers 0 to ${REGIONS - 1}.`,
    "Use no other fields and no comments inside the JSON.",
  ].join("\n");
}

// The design in a chat's answer, which may hold text and several drafts: the last one counts.
const MAX_ANSWER = 50_000;
export function findDesign(answer) {
  const no = (message) => ({ error: "no_design", message });
  if (answer.length > MAX_ANSWER) return no("the answer is too long; paste only the part with the JSON");
  const text = answer.replace(/[“”„]/g, '"').replace(/\u00a0/g, " ");
  const parse = (s) => {
    try { return JSON.parse(s); } catch { /* two habits of chat models: a plus sign and a comma too many */ }
    try { return JSON.parse(s.replace(/:\s*\+(?=[\d.])/g, ": ").replace(/,(?=\s*})/g, "")); } catch { return null; }
  };
  // Pairs of braces from the inside out, in one pass. Braces inside strings do not occur in a design.
  const open = []; let found = null;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") open.push(i);
    else if (text[i] === "}" && open.length) {
      const from = open.pop();
      if (i - from > 2000) continue; // far longer than any design
      const d = parse(text.slice(from, i + 1));
      if (d && Object.hasOwn(d, "parent")) found = d;
    }
  }
  if (!found) return no('there is no design in it. It looks like {"parent": 0, "change": {"size": 0.5}}');
  const { parent, change, region = null } = found;
  if (!Number.isInteger(parent) || parent < 0) return no("parent must be the number of a living species");
  return { design: { parent, change, region } };
}
