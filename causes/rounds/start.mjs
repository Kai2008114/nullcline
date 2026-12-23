// The published start of every main task: bases in the middle of clusters, then the savings
// method of Clarke and Wright (1964). Simple on purpose, and the same on every computer.
//
//   node causes/rounds/start.mjs SITES BASES MAX_STOPS > plan.json
//   node causes/rounds/start.mjs taiwan 6 12 > plan.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { metres, parseSites } from "../../worker/public/rounds/engine.js";
import { SITES } from "./verify.mjs";

const NEAR = 100; // neighbours of a site that a round may be joined to

export function start(sites, bases, maxStops) {
  const all = sites.map((_, i) => i);
  const d = (a, b) => metres(sites[a], sites[b]);
  const nearest = (site, homes) => homes.reduce((best, h) => (d(site, h) < d(site, best) ? h : best));

  // Bases: add the site that shortens the way to the nearest base most, for all sites together.
  // Then move each base to the best site of its own cluster until nothing changes.
  const homes = [];
  const way = new Float64Array(sites.length).fill(Infinity); // from each site to its nearest base
  while (homes.length < bases) {
    const sum = (c) => all.reduce((n, i) => n + Math.min(way[i], d(i, c)), 0);
    const [best] = all.reduce((b, c) => { const s = sum(c); return s < b[1] ? [c, s] : b; }, [0, Infinity]);
    homes.push(best);
    for (const i of all) way[i] = Math.min(way[i], d(i, best));
  }
  for (let moved = true; moved;) {
    moved = false;
    const cluster = new Map(homes.map((h) => [h, []]));
    for (const i of all) cluster.get(nearest(i, homes)).push(i);
    for (const [k, h] of homes.entries()) {
      const members = cluster.get(h);
      const sum = (c) => members.reduce((n, i) => n + d(i, c), 0);
      const best = members.reduce((b, c) => { const s = sum(c); return s < b[0] ? [s, c] : b; }, [sum(h), h])[1];
      if (best !== h) [homes[k], moved] = [best, true];
    }
  }

  // Rounds: one per site, joined end to end as long as that saves metres.
  const out = all.map((i) => d(i, nearest(i, homes)));
  const savings = [];
  for (const i of all) {
    const row = Float64Array.from(all, (j) => d(i, j) * sites.length + j).sort(); // by distance, then by line
    for (const v of row.subarray(0, NEAR + 1)) {
      const j = v % sites.length;
      if (j !== i) savings.push([out[i] + out[j] - d(i, j), Math.min(i, j), Math.max(i, j)]);
    }
  }
  savings.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2]);
  const round = all.map((i) => [i]);
  for (const [saved, i, j] of savings) {
    if (saved <= 0) break;
    const [a, b] = [round[i], round[j]];
    if (a === b || a.length + b.length > maxStops) continue;
    if ((a[0] !== i && a.at(-1) !== i) || (b[0] !== j && b.at(-1) !== j)) continue;
    if (a.at(-1) !== i) a.reverse();
    if (b[0] !== j) b.reverse();
    a.push(...b);
    for (const k of b) round[k] = a;
  }
  const line = (i) => i + 1;
  return { bases: homes.map(line), rounds: [...new Set(round)].map((r) => r.map(line)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, bases, maxStops] = process.argv.slice(2);
  if (!/^[a-z0-9-]+$/.test(name ?? "") || !(bases > 0) || !(maxStops > 0)) {
    console.error("usage: start.mjs SITES BASES MAX_STOPS");
    process.exit(2);
  }
  const sites = parseSites(readFileSync(new URL(`${name}.txt`, SITES), "latin1"));
  console.log(JSON.stringify(start(sites, Number(bases), Number(maxStops))));
}
