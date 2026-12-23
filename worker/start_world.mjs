// Prints the SQL that starts a new world and ends the one that is running:
//   node worker/start_world.mjs trial-1 > world.sql
//   npx wrangler@4 d1 execute nullcline --local --file ../world.sql     (from worker/)
// Options: --epoch-seconds 3600   --started-at UNIX_SECONDS   (default: the next full hour)
// The id is the seed too, and a world never starts twice under one id.
import { World } from "./public/world/engine.js";
import { Recorder, card } from "./public/world/chronicle.js";

const [id, ...rest] = process.argv.slice(2);
const option = (name, fallback) => (rest.includes(name) ? Number(rest[rest.indexOf(name) + 1]) : fallback);
const every = option("--epoch-seconds", 3600), start = option("--started-at", Math.ceil(Date.now() / 3600e3) * 3600);
if (!/^[a-z0-9-]{1,40}$/.test(id ?? "") || !Number.isInteger(every) || every < 60 || !Number.isInteger(start)) {
  console.error("usage: node start_world.mjs ID [--epoch-seconds N] [--started-at UNIX_SECONDS]");
  process.exit(1);
}
const world = new World(id), recorder = new Recorder(), { frame } = recorder.read(world);
const text = (x) => (x === null ? "NULL" : typeof x === "number" ? String(x) : `'${String(x).replaceAll("'", "''")}'`);
const insert = (table, ...values) => `INSERT INTO ${table} VALUES (${values.map(text).join(", ")});`;
console.log("UPDATE worlds SET status = 'ended' WHERE status = 'running';");
console.log(insert("worlds", id, id, "running", start, every, 0, JSON.stringify(world.save()), JSON.stringify(recorder.save()), JSON.stringify(frame)));
for (const s of world.species.map(card)) console.log(insert("world_species", id, s.id, s.name, s.parent, s.by, s.born, s.died, JSON.stringify(s.t)));
