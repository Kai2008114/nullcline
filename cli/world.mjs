#!/usr/bin/env node
// Looks at the running world and tries designs on this computer. Sends nothing and needs no sign-in.
//   node cli/world.mjs look                         the world now, its largest species and its openings
//   node cli/world.mjs region 7                     who lives in region 7 and who eats whom
//   node cli/world.mjs options 42                   where species 42 lives, and what it can become next
//   node cli/world.mjs try design.json              checks a design and plays out possible futures
// Options: --desk URL   --runs 40   --epochs 50   --all (look: every species)
import { readFileSync } from "node:fs";
import { REGIONS, World } from "../worker/public/world/engine.js";
import { futures, look, options, region, start } from "../worker/public/world/scout.js";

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
const world = World.restore(state), say = (lines) => console.log(lines.join("\n"));
console.log(`World ${id}, after epoch ${epoch}. The next epoch closes at ${new Date(next_at * 1000).toISOString()}.`);

if (command === "look") say(look(world, all));
else if (command === "region") {
  const r = Number(what);
  if (!Number.isInteger(r) || r < 0 || r >= REGIONS) stop(`regions have the numbers 0 to ${REGIONS - 1}`);
  say(region(world, r));
} else if (command === "options") {
  const s = world.species[Number(what)];
  if (!s) stop(`species ${Number(what)} is not alive`);
  say(options(world, s));
} else {
  const { parent, change, region: place = null, ...extra } = JSON.parse(readFileSync(what, "utf8"));
  if (Object.keys(extra).length) stop("use the fields parent, change and region only");
  const made = { parent, change, region: place }, first = start(state, made);
  if (first.error) stop(`refused: ${first.error}: ${first.message}`);
  say(first.lines);
  const { alive, runs: n, lines } = futures(state, made, { runs, epochs });
  say(lines);
  if (alive > 0.9 * n) console.log(`To tell strong designs apart, compare biomass, or use --epochs ${Math.min(1000, epochs * 5)}.`);
}
