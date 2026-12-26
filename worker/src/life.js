// Spaceships in the Game of Life (causes/life): scoring and the public results.
//
// Uploads, limits, the queue and the judge's routes are those of hutter.js. A ship is scored by
// the living cells of its smallest generation. Cells never enter credit_bytes and are never
// added to the bytes or multiplications of other entries.

import { NEXT_PENDING, inCause, queueQueries, warmup } from "./hutter.js";
import { isObject } from "./http.js";

const VERIFIER_VERSION = "life/1"; // also in causes/life/verify.mjs
const MAX_BYTES = 128 * 1024;
const MAX_WARMUP_BYTES = 16 * 1024; // kept but never published
export const maxLifeBytes = (isWarmup) => (isWarmup ? MAX_WARMUP_BYTES : MAX_BYTES);

// The id of the smallest accepted ship of a task. For a warm-up `account` (SQL), if given,
// limits it to that account, which competes only with itself there.
const bestEntry = (task, account) => `(SELECT v.id FROM hutter_entries v JOIN life_results b ON b.entry_id = v.id
  WHERE v.task_id = ${task} AND v.status = 'verified'
    ${account ? `AND (NOT ${warmup(task)} OR v.github_id = ${account})` : ""}
  ORDER BY b.cells, v.id LIMIT 1)`;

// Catches a judge that ran another verifier or file, as judgeVerdict does for bundles.
export const describesLife = (result, entry) => isObject(result) && result.verifier_version === VERIFIER_VERSION
  && result.pattern_sha256 === entry.bundle_sha256 && result.pattern_bytes === entry.total_bytes
  && Number.isSafeInteger(result.cells) && result.cells > 0
  && Number.isSafeInteger(result.period) && result.period > 0
  && Number.isSafeInteger(result.dx) && Number.isSafeInteger(result.dy) && (result.dx !== 0 || result.dy !== 0);

// Two statements for one batch, which is one transaction, so the comparison cannot race.
// The last one returns the entry, or nothing if it was not next in the queue.
export const lifeVerdict = (env, id, { cells, period, dx, dy }, stateHash, now) => [
  env.DB.prepare(
    `INSERT INTO life_results (entry_id, cells, best_cells, saved_cells, period, dx, dy)
     SELECT id, ?2, best_cells, CASE WHEN warmup THEN 0 ELSE MAX(0, best_cells - ?2) END, ?3, ?4, ?5
       FROM (SELECT e.id, ${warmup("e.task_id")} AS warmup,
                    -- Reaching the start solves a warm-up; every other entry has to beat it.
                    COALESCE(b.cells, t.baseline_cells + ${warmup("e.task_id")}) AS best_cells
               FROM hutter_entries e JOIN life_tasks t ON t.task_id = e.task_id
                    LEFT JOIN life_results b ON b.entry_id = ${bestEntry("e.task_id", "e.github_id")}
              WHERE e.id = ?1 AND e.id = ${NEXT_PENDING})`).bind(id, cells, period, dx, dy),
  env.DB.prepare(
    `UPDATE hutter_entries SET state_hash = ?2, judged_at = ?3,
            status = CASE WHEN (SELECT r.cells < r.best_cells FROM life_results r WHERE r.entry_id = ?1)
              THEN 'verified' ELSE 'superseded' END
      WHERE id = ?1 AND id = ${NEXT_PENDING} RETURNING status, credit_bytes`).bind(id, stateHash, now),
];

// The measurements of an entry for its own submitter; nothing for other kinds or before the verdict.
export const lifeOf = (env, id) => env.DB.prepare(
  "SELECT cells, saved_cells, period, dx, dy FROM life_results WHERE entry_id = ?1").bind(id).first();

// The public numbers of a cause whose tasks take spaceships. As in hutter.js, a pending entry
// shows its handle, task and time, and an entry that was not accepted never shows its size.
export async function lifeSummary(env, slug) {
  const [tasks, entries, leaderboard, history, queue, judge] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.task_json, ${warmup("t.id")} AS warmup, COALESCE(r.cells, s.baseline_cells) AS best_cells,
              CASE WHEN NOT ${warmup("t.id")} THEN r.entry_id END AS best_entry_id,
              (SELECT COUNT(DISTINCT v.github_id) FROM hutter_entries v
                WHERE v.task_id = t.id AND v.status = 'verified') AS solvers,
              (SELECT COUNT(*) FROM hutter_entries p WHERE p.task_id = t.id AND p.status = 'pending') AS pending
         FROM hutter_tasks t JOIN life_tasks s ON s.task_id = t.id
              LEFT JOIN life_results r ON r.entry_id = ${bestEntry("t.id")}
        WHERE ${inCause("t.id")} ORDER BY warmup DESC, s.baseline_cells, t.id`).bind(slug),
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.status, e.reason, e.judged_at,
              CASE WHEN e.status = 'verified' THEN r.cells END AS cells,
              CASE WHEN e.status = 'verified' THEN r.saved_cells END AS saved_cells,
              CASE WHEN e.status = 'verified' THEN r.period END AS period,
              CASE WHEN e.status = 'verified' THEN r.dx END AS dx,
              CASE WHEN e.status = 'verified' THEN r.dy END AS dy,
              CASE WHEN e.status = 'verified' THEN e.bundle_sha256 END AS pattern_sha256,
              CASE WHEN e.status = 'verified' THEN e.source_url END AS source_url,
              CASE WHEN e.status = 'verified' THEN m.agent END AS agent,
              CASE WHEN e.status = 'verified' THEN m.model END AS model,
              CASE WHEN e.status = 'verified' THEN e.state_hash END AS state_hash
         FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id
              LEFT JOIN life_results r ON r.entry_id = e.id
              LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
        WHERE e.judged_at IS NOT NULL AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.judged_at DESC, e.id DESC LIMIT 50`).bind(slug),
    env.DB.prepare(
      `SELECT a.handle, e.github_id, SUM(r.saved_cells) AS saved_cells, SUM(NOT ${warmup("e.task_id")}) AS verified_entries,
              COUNT(DISTINCT CASE WHEN ${warmup("e.task_id")} THEN e.task_id END) AS warmups
         FROM hutter_entries e JOIN life_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND ${inCause("e.task_id")} GROUP BY e.github_id
        ORDER BY saved_cells DESC, warmups DESC, MIN(e.judged_at), a.handle LIMIT 50`).bind(slug),
    // Every accepted entry was the best of its task when it was checked: the steps of the picture, oldest first.
    env.DB.prepare(
      `SELECT * FROM (SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.judged_at, r.cells
         FROM hutter_entries e JOIN life_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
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
