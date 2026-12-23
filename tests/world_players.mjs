// Stand-in contributors for tests and measurements. They design through the same rules as real ones.
import { INNOVATIONS, LIMITS, HAB, Rng, VERSION, World, design, openTo } from "../worker/public/world/engine.js";

export const beacon = (seed, epoch) => { const r = new Rng(`beacon|${seed}|${epoch}`); return Array.from({ length: 8 }, () => r.u32().toString(16).padStart(8, "0")).join(""); };

// tries = 1 sends any legal design; more keeps the one that would grow fastest right now.
export function invent(world, rng, by, tries) {
  let best = null;
  for (let k = 0; k < tries; k++) {
    const p = rng.pick(world.alive), c = world.around(p), places = [...p.n.keys()].filter((r) => p.n[r] > 0);
    for (let n = 0; n < 20; n++) {
      const change = {}, open = openTo(p.t, c);
      for (const key of Object.keys(LIMITS)) if (rng.u() < 0.5) change[key] = (2 * rng.u() - 1) * LIMITS[key];
      if (rng.u() < 0.16) change.habitat = HAB[p.t.hab === 1 ? 2 * rng.int(2) : 1];
      if (p.t.guild > 0 && rng.u() < 0.08) change.feeding = p.t.guild === 1 ? "predator" : "grazer";
      if (open.length && rng.u() < 0.6) change.add = rng.pick(open);
      else if (p.t.f.length && rng.u() < 0.15) change.drop = INNOVATIONS[rng.pick(p.t.f)].id;
      const made = design(p.t, change, c);
      if (made.error) continue;
      const region = rng.pick(places), score = tries > 1 ? world.invasion(made.t, region) : 0;
      if (!best || score > best.score) best = { score, design: { by, parent: p.id, change, region } };
      break;
    }
  }
  return best ? [best.design] : [];
}

// tries: 0 nobody takes part, 1 anything legal, 40 a contributor who looks before sending.
export function play(seed, epochs, tries, onEpoch = () => {}) {
  const world = new World(seed), rng = new Rng(`${VERSION}|${seed}|players`);
  for (let e = 1; e <= epochs; e++) {
    const designs = tries && world.alive.length ? invent(world, rng, 1 + rng.int(20), tries) : [];
    onEpoch(world, designs, world.step(beacon(seed, e), designs));
  }
  return world;
}
