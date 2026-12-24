// Service rounds (causes/rounds): scoring and the public results.
//
// Uploads, limits, the queue and the judge's routes are those of hutter.js. A plan is scored by
// the metres of all its rounds. Metres never enter credit_bytes and are never added to the bytes,
// multiplications or cells of other entries.

import { NEXT_PENDING, inCause, queueQueries, warmup } from "./hutter.js";
import { isObject } from "./http.js";

const VERIFIER_VERSION = "rounds/1"; // also in causes/rounds/verify.mjs
const MAX_BYTES = 256 * 1024;
const MAX_WARMUP_BYTES = 16 * 1024; // kept but never published
export const ROUNDS_MIN_GAIN = 100; // metres; also in causes/rounds/verify.mjs and cli/hutter_submit.py
export const maxRoundsBytes = (isWarmup) => (isWarmup ? MAX_WARMUP_BYTES : MAX_BYTES);

// The id of the shortest accepted plan of a task. For a warm-up `account` (SQL), if given,
// limits it to that account, which competes only with itself there.
const bestEntry = (task, account) => `(SELECT v.id FROM hutter_entries v JOIN rounds_results b ON b.entry_id = v.id
  WHERE v.task_id = ${task} AND v.status = 'verified'
    ${account ? `AND (NOT ${warmup(task)} OR v.github_id = ${account})` : ""}
  ORDER BY b.metres, v.id LIMIT 1)`;

// Catches a judge that ran another verifier or file, as judgeVerdict does for bundles.
const isCount = (value) => Number.isSafeInteger(value) && value > 0;
export const describesRounds = (result, entry) => isObject(result) && result.verifier_version === VERIFIER_VERSION
  && result.plan_sha256 === entry.bundle_sha256 && result.plan_bytes === entry.total_bytes
  && isCount(result.metres) && isCount(result.rounds) && Number.isSafeInteger(result.longest)
  && result.longest >= 0 && result.longest <= result.metres;

// Two statements for one batch, which is one transaction, so the comparison cannot race.
// The last one returns the entry, or nothing if it was not next in the queue.
export const roundsVerdict = (env, id, { metres, rounds, longest }, stateHash, now) => [
  env.DB.prepare(
    `INSERT INTO rounds_results (entry_id, metres, best_metres, saved_metres, rounds, longest)
     SELECT id, ?2, best_metres, CASE WHEN warmup THEN 0 ELSE MAX(0, best_metres - ?2) END, ?3, ?4
       FROM (SELECT e.id, ${warmup("e.task_id")} AS warmup,
                    -- Reaching the start solves a warm-up; every other entry has to beat it.
                    COALESCE(b.metres, t.baseline_metres + ${warmup("e.task_id")}) AS best_metres
               FROM hutter_entries e JOIN rounds_tasks t ON t.task_id = e.task_id
                    LEFT JOIN rounds_results b ON b.entry_id = ${bestEntry("e.task_id", "e.github_id")}
              WHERE e.id = ?1 AND e.id = ${NEXT_PENDING})`).bind(id, metres, rounds, longest),
  env.DB.prepare(
    `UPDATE hutter_entries SET state_hash = ?2, judged_at = ?3,
            status = CASE WHEN (SELECT r.best_metres - r.metres >= CASE WHEN ${warmup("task_id")} THEN 1 ELSE ${ROUNDS_MIN_GAIN} END
                                  FROM rounds_results r WHERE r.entry_id = ?1)
              THEN 'verified' ELSE 'superseded' END
      WHERE id = ?1 AND id = ${NEXT_PENDING} RETURNING status, credit_bytes`).bind(id, stateHash, now),
];

// The measurements of an entry for its own submitter; nothing for other kinds or before the verdict.
export const roundsOf = (env, id) => env.DB.prepare(
  "SELECT metres, saved_metres, rounds, longest FROM rounds_results WHERE entry_id = ?1").bind(id).first();

// The public numbers of a cause whose tasks take plans. As in hutter.js, a pending entry shows
// its handle, task and time, and an entry that was not accepted never shows its length.
export async function roundsSummary(env, slug) {
  const [tasks, entries, leaderboard, history, queue, judge] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.task_json, ${warmup("t.id")} AS warmup, COALESCE(r.metres, s.baseline_metres) AS best_metres,
              CASE WHEN NOT ${warmup("t.id")} THEN r.entry_id END AS best_entry_id,
              (SELECT COUNT(DISTINCT v.github_id) FROM hutter_entries v
                WHERE v.task_id = t.id AND v.status = 'verified') AS solvers,
              (SELECT COUNT(*) FROM hutter_entries p WHERE p.task_id = t.id AND p.status = 'pending') AS pending
         FROM hutter_tasks t JOIN rounds_tasks s ON s.task_id = t.id
              LEFT JOIN rounds_results r ON r.entry_id = ${bestEntry("t.id")}
        WHERE ${inCause("t.id")} ORDER BY warmup DESC, s.baseline_metres, t.id`).bind(slug),
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.status, e.reason, e.judged_at,
              CASE WHEN e.status = 'verified' THEN r.metres END AS metres,
              CASE WHEN e.status = 'verified' THEN r.saved_metres END AS saved_metres,
              CASE WHEN e.status = 'verified' THEN r.rounds END AS rounds,
              CASE WHEN e.status = 'verified' THEN r.longest END AS longest,
              CASE WHEN e.status = 'verified' THEN e.bundle_sha256 END AS plan_sha256,
              CASE WHEN e.status = 'verified' THEN e.source_url END AS source_url,
              CASE WHEN e.status = 'verified' THEN m.agent END AS agent,
              CASE WHEN e.status = 'verified' THEN m.model END AS model,
              CASE WHEN e.status = 'verified' THEN e.state_hash END AS state_hash
         FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id
              LEFT JOIN rounds_results r ON r.entry_id = e.id
              LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
        WHERE e.judged_at IS NOT NULL AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.judged_at DESC, e.id DESC LIMIT 50`).bind(slug),
    env.DB.prepare(
      `SELECT a.handle, e.github_id, SUM(r.saved_metres) AS saved_metres, SUM(NOT ${warmup("e.task_id")}) AS verified_entries,
              COUNT(DISTINCT CASE WHEN ${warmup("e.task_id")} THEN e.task_id END) AS warmups
         FROM hutter_entries e JOIN rounds_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND ${inCause("e.task_id")} GROUP BY e.github_id
        ORDER BY saved_metres DESC, warmups DESC, MIN(e.judged_at), a.handle LIMIT 50`).bind(slug),
    // Every accepted entry was the best of its task when it was checked: the steps of the picture, oldest first.
    env.DB.prepare(
      `SELECT * FROM (SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.judged_at, r.metres
         FROM hutter_entries e JOIN rounds_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.queue_no DESC LIMIT 500) ORDER BY entry_id`).bind(slug),
    ...queueQueries(env, slug),
  ]);
  return {
    tasks: tasks.results.map(({ task_json, warmup: w, ...row }) => ({ ...JSON.parse(task_json), ...row, warmup: w === 1 })),
    entries: entries.results,
    leaderboard: leaderboard.results,
    history: history.results,
    queue: queue.results,
    judge_seen_at: judge.results[0]?.last_seen_at ?? null,
  };
}
