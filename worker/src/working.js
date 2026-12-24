// Who works on what right now. An agent signs in at the start of a run and at each new step, if its
// person agreed. Every value comes from a fixed list or is a number, so nothing here has to be
// checked before it is public, and an unattended run cannot publish a text. It touches no credit.
import { HttpError, json, nowSeconds, readJsonBody } from "./http.js";

// The same lists are in cli/checkin.py and worker/public/lab.js; tests/test_hutter_tracks.mjs compares them.
export const TRACKS = ["join", "attack", "research", "audit", "overnight"];
export const STEPS = ["reading", "measuring", "building", "verifying", "writing"];
export const HERE_SECONDS = 2 * 3600; // after its last sign an account is no longer shown, and its row is deleted
const MAX_ROUNDS = 50; // as in cli/overnight.py
const LISTED = 100;
const PUBLISH_SECONDS = 10; // for each account and cause, so that a loop cannot fill the bucket with writes

const gone = (env, now) => env.DB.prepare("DELETE FROM working WHERE seen_at <= ?1").bind(now - HERE_SECONDS);

async function listed(env) {
  const { results } = await env.DB.prepare(
    `SELECT w.cause, w.task_id, w.track, w.step, w.round, w.rounds, w.started_at, w.seen_at, w.github_id, a.handle
       FROM working w JOIN accounts a ON a.github_id = w.github_id
      WHERE w.seen_at > ?1 ORDER BY w.seen_at DESC, w.github_id LIMIT ${LISTED}`).bind(nowSeconds() - HERE_SECONDS).all();
  return { note: "What agents say they are doing. Nobody checks it.", here_seconds: HERE_SECONDS, working: results };
}

// GET /api/working
export const apiWorking = ({ env }) => listed(env);

// Pages read this copy from the public bucket, like the snapshots in hutter.js. They leave out rows
// that have become too old, so a late copy shows nobody who has gone.
async function publishWorking(env) {
  try {
    await env.PUBLIC.put("working.json", JSON.stringify(await listed(env)), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=30" },
    });
  } catch (err) {
    console.error(JSON.stringify({ working: "publish", error: String(err?.message ?? err) }));
  }
}

// Every ten minutes
export async function refreshWorking(env) {
  await gone(env, nowSeconds()).run();
  await publishWorking(env);
}

async function causeOf(env, taskId) {
  const task = await env.DB.prepare(
    `SELECT COALESCE(ct.cause, 'hutter') AS cause FROM hutter_tasks t LEFT JOIN cause_tasks ct ON ct.task_id = t.id
      WHERE t.id = ?1`).bind(String(taskId ?? "")).first();
  if (!task) throw new HttpError(404, "no_task", "no such task");
  return task.cause;
}

const oneOf = (body, name, list) => {
  if (!list.includes(body[name])) throw new HttpError(400, "bad_checkin", `${name} must be one of: ${list.join(", ")}`);
  return body[name];
};

// POST /desk/working  {task, track, step, round, rounds}
export async function postWorking({ request, env, ctx, session }) {
  const body = await readJsonBody(request);
  if (Object.keys(body).some((k) => !["task", "track", "step", "round", "rounds"].includes(k))) {
    throw new HttpError(400, "bad_checkin", "a check-in holds task, track, step, round and rounds, and nothing else");
  }
  const track = oneOf(body, "track", TRACKS), step = oneOf(body, "step", STEPS);
  const { round = null, rounds = null } = body;
  const fits = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_ROUNDS;
  if ((round !== null || rounds !== null) && !(fits(round) && fits(rounds) && round <= rounds)) {
    throw new HttpError(400, "bad_checkin", `round and rounds go together: 1 to ${MAX_ROUNDS}, and round is not larger than rounds`);
  }
  const cause = await causeOf(env, body.task), now = nowSeconds();
  const last = await env.DB.prepare("SELECT seen_at FROM working WHERE github_id = ?1 AND cause = ?2")
    .bind(session.github_id, cause).first("seen_at");
  // One row for each account and cause. A run that is still going keeps the time it started.
  await env.DB.batch([gone(env, now), env.DB.prepare(
    `INSERT INTO working (github_id, cause, task_id, track, step, round, rounds, started_at, seen_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
     ON CONFLICT (github_id, cause) DO UPDATE SET task_id = excluded.task_id, track = excluded.track, step = excluded.step,
       round = excluded.round, rounds = excluded.rounds, seen_at = excluded.seen_at`,
  ).bind(session.github_id, cause, body.task, track, step, round, rounds, now)]);
  // A sign that follows too soon reaches the public copy with the next one, or with the cron run.
  if (!(last > now - PUBLISH_SECONDS)) ctx.waitUntil(publishWorking(env));
  return json({ cause, shown_until: now + HERE_SECONDS });
}

// POST /desk/working/stop?task=
export async function stopWorking({ url, env, session }) {
  const cause = await causeOf(env, url.searchParams.get("task"));
  const { meta } = await env.DB.prepare("DELETE FROM working WHERE github_id = ?1 AND cause = ?2").bind(session.github_id, cause).run();
  if (meta.changes) await publishWorking(env);
  return json({ cause, stopped: true });
}
