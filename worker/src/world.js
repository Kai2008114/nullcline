// The open world. Contributors design species, and every epoch closes at a fixed time. The public
// random value drawn after that decides the rest, so nobody can compute an epoch before it closes.
// Anyone can replay the whole history from /api/world/log with the same engine and compare hashes.

import { DISASTERS, World, design } from "../public/world/engine.js";
import { Recorder, card } from "../public/world/chronicle.js";
import { DRAND, closesAt, roundOf } from "../public/world/clock.js";
import { googleReady, isGoogle } from "./google.js";
import { HttpError, json, nowSeconds, readJsonBody, sha256Hex } from "./http.js";

const SETTLE_SECONDS = 45;      // from closing to computing: every design is stored and drand has published
const GRACE_SECONDS = 5;        // a design that arrived in time may reach the database this late, and no later
const MAX_EPOCHS_PER_RUN = 12;  // a run that is late catches up in steps
const MAX_DESIGNS = 24;         // per epoch; beyond that the random value draws
const MAX_GOOGLE = 12;          // of those: one person can own many Google accounts
const MAX_SPECIES = 20000;      // the world ends there: every run reads all of them, and a Worker has 128 MB
const LOG_PAGE = 500;
const ENTRIES_SHOWN = 400;


async function running(env, columns = "*") {
  const row = await env.DB.prepare(`SELECT ${columns} FROM worlds WHERE status = 'running'`).first();
  if (!row) throw new HttpError(404, "no_world", "no world is running");
  return row;
}

// ---------------------------------------------------------------------------
// The clock

// The random value of a round. drand derives it from the signature, so that much is checked here; the
// signature itself is not. All addresses are asked: one may fail, but those that answer must agree.
async function beacon(env, round) {
  const answers = await Promise.all(env.DRAND_URLS.split(",").map(async (base) => {
    try {
      const res = await fetch(`${base}/${DRAND.chain}/public/${round}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const { round: got, randomness, signature } = await res.json();
      if (got !== round || !/^[0-9a-f]{96}$/.test(signature)) return null;
      const bytes = Uint8Array.from(signature.match(/../g), (h) => parseInt(h, 16));
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      return digest === randomness ? randomness : null;
    } catch {
      return null;
    }
  }));
  const values = new Set(answers.filter(Boolean));
  return values.size === 1 ? [...values][0] : null;
}

async function loadWorld(env, row) {
  const { results } = await env.DB.prepare(
    "SELECT id, name, parent, github_id, born, died, traits_json FROM world_species WHERE world = ?1").bind(row.id).all();
  const past = results.map(({ github_id: by, traits_json, ...s }) => ({ ...s, by, t: JSON.parse(traits_json) }));
  return [World.restore(JSON.parse(row.state_json), past), new Recorder(JSON.parse(row.story_json))];
}

// Computes the epochs that have closed.
export async function advanceWorld(env) {
  let row;
  try { row = await running(env); } catch (err) { if (err instanceof HttpError) return; throw err; }
  let loaded = null, done = 0;
  while (done < MAX_EPOCHS_PER_RUN) {
    const epoch = row.epoch + 1, closed = closesAt(row, epoch);
    if (nowSeconds() < closed + SETTLE_SECONDS) break;
    const round = roundOf(row, epoch), random = await beacon(env, round);
    if (!random) { // never replaced by anything else: the world waits
      console.error(JSON.stringify({ world: row.id, epoch, error: `drand gave no value, or two, for round ${round}` }));
      break;
    }
    loaded ??= await loadWorld(env, row);
    const [world, recorder] = loaded;
    const { results } = await env.DB.prepare(
      "SELECT id, github_id, design_json FROM world_designs WHERE world = ?1 AND epoch = ?2").bind(row.id, epoch).all();
    // The random value sets the order, and who is in if there are too many. Arriving first gives no advantage.
    const drawn = (await Promise.all(results.map(async (d) => ({ ...d, lot: await sha256Hex(`${random}|${d.github_id}`) }))))
      .sort((a, b) => (a.lot < b.lot ? -1 : 1));
    // GitHub accounts come first. The order among those who are in is the drawn one either way.
    const google = drawn.filter((d) => isGoogle(d.github_id)).slice(0, MAX_GOOGLE);
    const inside = new Set([...drawn.filter((d) => !isGoogle(d.github_id)), ...google].slice(0, MAX_DESIGNS));
    const entered = drawn.filter((d) => inside.has(d));
    const verdicts = world.step(random, entered.map((d) => ({ by: d.github_id, ...JSON.parse(d.design_json) })));
    const { frame, entries, died } = recorder.read(world);
    const born = world.species.filter((s) => s && s.born === epoch).map(card);
    const hash = await sha256Hex(world.canonical()), ended = !world.alive.length || world.species.length >= MAX_SPECIES;
    const outcome = [
      ...entered.map((d, i) => ({ id: d.id, slot: i, species: verdicts[i].species ?? null, reason: verdicts[i].error ?? null })),
      ...drawn.filter((d) => !inside.has(d)).map((d) => ({ id: d.id, slot: null, species: null, reason: "not_drawn" }))];

    // One transaction. The first statement writes nothing if a design slipped in after they were read, and
    // fails if another run was faster; the others then have nothing to build on.
    const here = "EXISTS (SELECT 1 FROM world_epochs WHERE world = ?1 AND epoch = ?2)";
    let first;
    try { [first] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO world_epochs (world, epoch, drand_round, beacon, state_hash, stats_json)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM world_designs WHERE world = ?1 AND epoch = ?2) = ?7`,
      ).bind(row.id, epoch, round, random, hash, JSON.stringify([...frame.count, frame.warming, frame.o2, frame.event]), results.length),
      env.DB.prepare(
        `UPDATE worlds SET epoch = ?2, state_json = ?3, story_json = ?4, frame_json = ?5, status = ?6 WHERE id = ?1 AND ${here}`,
      ).bind(row.id, epoch, JSON.stringify(world.save()), JSON.stringify(recorder.save()), JSON.stringify(frame), ended ? "ended" : "running"),
      env.DB.prepare(
        `INSERT INTO world_species (world, id, name, parent, github_id, born, died, traits_json)
         SELECT ?1, value ->> 'id', value ->> 'name', value ->> 'parent', value ->> 'by', value ->> 'born', value ->> 'died', value -> 't'
           FROM json_each(?3) WHERE ${here}`,
      ).bind(row.id, epoch, JSON.stringify(born)),
      env.DB.prepare(
        `UPDATE world_species SET died = ?2 WHERE world = ?1 AND id IN (SELECT value FROM json_each(?3)) AND ${here}`,
      ).bind(row.id, epoch, JSON.stringify(died)),
      env.DB.prepare(
        `INSERT INTO world_entries (world, epoch, n, kind, species, text)
         SELECT ?1, ?2, key, value ->> 'kind', value ->> 'species', value ->> 'text' FROM json_each(?3) WHERE ${here}`,
      ).bind(row.id, epoch, JSON.stringify(entries)),
      env.DB.prepare(
        `UPDATE world_designs SET slot = o.value ->> 'slot', reason = o.value ->> 'reason', species = o.value ->> 'species',
                status = CASE WHEN o.value ->> 'species' IS NULL THEN 'refused' ELSE 'accepted' END
           FROM json_each(?3) o WHERE world_designs.id = o.value ->> 'id' AND world = ?1 AND epoch = ?2 AND ${here}`,
      ).bind(row.id, epoch, JSON.stringify(outcome)),
    ]); } catch (err) {
      const now = await env.DB.prepare("SELECT epoch FROM worlds WHERE id = ?1").bind(row.id).first("epoch");
      if (now >= epoch) break; // the other run goes on from here
      throw err;
    }
    if (first.meta.changes !== 1) break; // the next run reads the designs again
    row = { ...row, epoch };
    done++;
    if (ended) break;
  }
}

// ---------------------------------------------------------------------------
// POST /desk/world/design  {parent, change, region?}

export async function worldDesign({ request, env, session }) {
  const body = await readJsonBody(request);
  const extra = Object.keys(body).find((k) => !["parent", "change", "region"].includes(k));
  if (extra !== undefined) throw new HttpError(400, "bad_design", "use the fields parent, change and region only");
  const { parent, change, region = null } = body;
  if (!Number.isInteger(parent) || parent < 0) throw new HttpError(400, "bad_design", "parent must be the number of a living species");
  const row = await running(env);
  const now = nowSeconds();
  if (now < row.started_at) throw new HttpError(409, "not_started", "the world has not started yet");
  const epoch = Math.floor((now - row.started_at) / row.epoch_seconds) + 1;

  // Tried against the world as it is now. It is tried again when the epoch closes, because the parent
  // may have died out by then.
  const world = World.restore(JSON.parse(row.state_json));
  const [trial] = world.accept([{ by: session.github_id, parent, change, region }]);
  if (trial.error) throw new HttpError(422, trial.error, trial.message);
  const p = world.species[parent], { lost } = design(p.t, change, world.around(p));

  const stored = JSON.stringify({ parent, change, region });
  const saved = await env.DB.prepare(
    `INSERT INTO world_designs (world, epoch, github_id, design_json, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT epoch FROM worlds WHERE id = ?1) < ?2 AND unixepoch() < ?6
     ON CONFLICT (world, epoch, github_id) DO UPDATE SET design_json = excluded.design_json, created_at = excluded.created_at
      WHERE status = 'pending'`,
  ).bind(row.id, epoch, session.github_id, stored, now, closesAt(row, epoch) + GRACE_SECONDS).run();
  if (saved.meta.changes !== 1) throw new HttpError(409, "epoch_closed", "that epoch has just closed; send the design again");
  return json({ accepted_for_epoch: epoch, closes_at: closesAt(row, epoch), parent: p.name, lost_parts: lost }, 202);
}

// GET /desk/world/designs: the caller's own, newest first
export async function worldDesigns({ env, session }) {
  const { results } = await env.DB.prepare(
    `SELECT d.world, d.epoch, d.status, d.reason, d.design_json, d.created_at, s.id AS species, s.name, s.died,
            (SELECT COUNT(*) FROM world_species k WHERE k.world = d.world AND k.parent = s.id) AS children,
            (SELECT stats_json ->> 5 FROM world_epochs e WHERE e.world = d.world AND e.epoch = s.died) AS died_during
       FROM world_designs d LEFT JOIN world_species s ON s.world = d.world AND s.id = d.species
      WHERE d.github_id = ?1 ORDER BY d.id DESC LIMIT 30`).bind(session.github_id).all();
  const row = await env.DB.prepare("SELECT id, epoch, state_json FROM worlds WHERE status = 'running'").first();
  const alive = row ? JSON.parse(row.state_json).alive.sort((a, b) => b.total - a.total) : [];
  const now = new Map(alive.map((s, i) => [s.id, { biomass: s.total, regions: s.range, rank: i + 1 }]));
  return json({
    epoch: row?.epoch ?? null, living: alive.length,
    designs: results.map(({ design_json, died_during, ...d }) => ({ ...d, died_during: died_during && DISASTERS[died_during].name,
      design: JSON.parse(design_json), now: (d.world === row?.id && now.get(d.species)) || null })),
  });
}

// ---------------------------------------------------------------------------
// Public reads. A design is shown only after its epoch; before that only their number is.

const latest = (env) => env.DB.prepare("SELECT * FROM worlds ORDER BY status = 'running' DESC, started_at DESC LIMIT 1").first();

// GET /api/world: all the page needs
export async function worldSummary({ env }) {
  const row = await latest(env);
  if (!row) return { world: null };
  const [epochs, species, entries, pending] = await env.DB.batch([
    env.DB.prepare("SELECT stats_json, state_hash FROM world_epochs WHERE world = ?1 ORDER BY epoch").bind(row.id),
    env.DB.prepare(
      `SELECT s.id, s.name, s.parent, s.github_id, a.handle, s.born, s.died, s.traits_json
         FROM world_species s LEFT JOIN accounts a ON a.github_id = s.github_id WHERE s.world = ?1 ORDER BY s.id`).bind(row.id),
    env.DB.prepare(
      "SELECT epoch, kind, species, text FROM world_entries WHERE world = ?1 ORDER BY epoch DESC, n DESC LIMIT ?2").bind(row.id, ENTRIES_SHOWN),
    env.DB.prepare("SELECT COUNT(*) AS n FROM world_designs WHERE world = ?1 AND status = 'pending'").bind(row.id),
  ]);
  const handles = {};
  for (const s of species.results) if (s.github_id !== null) handles[s.github_id] = s.handle;
  return {
    world: { id: row.id, status: row.status, epoch: row.epoch, started_at: row.started_at, epoch_seconds: row.epoch_seconds,
      next_at: closesAt(row, row.epoch + 1), updated_at: nowSeconds(), designs_waiting: pending.results[0].n, state_hash: epochs.results.at(-1)?.state_hash ?? null },
    frame: JSON.parse(row.frame_json),
    history: epochs.results.map((r) => JSON.parse(r.stats_json)),
    // [id, name, parent, designer, born, died, traits]
    species: species.results.map((s) => [s.id, s.name, s.parent, s.github_id, s.born, s.died, JSON.parse(s.traits_json)]),
    handles,
    google_sign_in: googleReady(env),
    found: JSON.parse(row.story_json).found,
    entries: entries.results,
  };
}

// GET /api/world/state: the exact state, to try designs on one's own computer
export async function worldState({ env }) {
  const row = await running(env);
  return { world: row.id, epoch: row.epoch, next_at: closesAt(row, row.epoch + 1), state: JSON.parse(row.state_json) };
}

// GET /api/world/log?from=1: what a replay needs, 500 epochs at a time. Only the first epoch of a page is
// taken, in one spelling, so that the cache cannot be bypassed.
export async function worldLog({ url, env }) {
  const text = url.searchParams.get("from") ?? "1", from = Number(text);
  if (!/^[1-9]\d{0,8}$/.test(text) || (from - 1) % LOG_PAGE) throw new HttpError(400, "bad_from", "from must be 1, 501, 1001 and so on");
  const row = await latest(env);
  if (!row) throw new HttpError(404, "no_world", "no world has run yet");
  const [epochs, designs] = await env.DB.batch([
    env.DB.prepare(
      `SELECT epoch, drand_round, beacon, state_hash FROM world_epochs
        WHERE world = ?1 AND epoch >= ?2 AND epoch < ?3 ORDER BY epoch`).bind(row.id, from, from + LOG_PAGE),
    env.DB.prepare(
      `SELECT epoch, github_id, design_json FROM world_designs
        WHERE world = ?1 AND epoch >= ?2 AND epoch < ?3 AND slot IS NOT NULL ORDER BY epoch, slot`).bind(row.id, from, from + LOG_PAGE),
  ]);
  const byEpoch = Map.groupBy(designs.results, (d) => d.epoch);
  return {
    world: row.id, seed: row.seed, epoch: row.epoch, started_at: row.started_at, epoch_seconds: row.epoch_seconds, drand_chain: DRAND.chain,
    epochs: epochs.results.map((e) => ({ ...e, designs: (byEpoch.get(e.epoch) ?? []).map((d) => ({ by: d.github_id, ...JSON.parse(d.design_json) })) })),
  };
}

// The copy that the page reads. Written on every tick, because the number of waiting designs changes too.
export async function publishWorld(env) {
  const summary = await worldSummary({ env });
  if (summary.world) await env.PUBLIC.put("world.json", JSON.stringify(summary), {
    httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=30" },
  });
}
