// Records that other people's tables keep (causes/bestknown): scoring and the public results.
//
// Uploads, limits, the queue and the judge's routes are those of hutter.js. An answer is scored by
// one whole number: comparators, blocks or points. Fewer win in some tasks and more in others, so
// every comparison goes through `sign`, which is 1 where fewer win and -1 where more do. Scores never
// enter credit_bytes and are never added to the bytes, multiplications, cells or metres of other entries.

import { NEXT_PENDING, inCause, queueQueries, warmup } from "./hutter.js";
import { isObject } from "./http.js";

const VERIFIER_VERSION = "bestknown/1"; // also in worker/public/bestknown/engine.js
const MAX_BYTES = 1024 * 1024; // also in causes/bestknown/verify.mjs
const MAX_WARMUP_BYTES = 16 * 1024; // kept but never published
export const maxBestknownBytes = (isWarmup) => (isWarmup ? MAX_WARMUP_BYTES : MAX_BYTES);

// The id of the best accepted answer of a task. For a warm-up `account` (SQL), if given,
// limits it to that account, which competes only with itself there.
const bestEntry = (task, account) => `(SELECT v.id FROM hutter_entries v JOIN bestknown_results b ON b.entry_id = v.id
  WHERE v.task_id = ${task} AND v.status = 'verified'
    ${account ? `AND (NOT ${warmup(task)} OR v.github_id = ${account})` : ""}
  ORDER BY b.sign * b.score, v.id LIMIT 1)`;

// Catches a judge that ran another verifier or file, as judgeVerdict does for bundles.
export const describesBestknown = (result, entry) => isObject(result) && result.verifier_version === VERIFIER_VERSION
  && result.answer_sha256 === entry.bundle_sha256 && result.answer_bytes === entry.total_bytes
  && Number.isSafeInteger(result.score) && result.score > 0 && result.score <= 1e9;

// Two statements for one batch, which is one transaction, so the comparison cannot race.
// The last one returns the entry, or nothing if it was not next in the queue.
export const bestknownVerdict = (env, id, { score }, stateHash, now) => [
  env.DB.prepare(
    `INSERT INTO bestknown_results (entry_id, score, best_score, saved_score, sign)
     SELECT id, ?2, best_score, CASE WHEN warmup THEN 0 ELSE MAX(0, sign * (best_score - ?2)) END, sign
       FROM (SELECT e.id, ${warmup("e.task_id")} AS warmup, t.sign,
                    -- Reaching the table's number solves a warm-up; every other entry has to beat it.
                    COALESCE(b.score, t.baseline + t.sign * ${warmup("e.task_id")}) AS best_score
               FROM hutter_entries e JOIN bestknown_tasks t ON t.task_id = e.task_id
                    LEFT JOIN bestknown_results b ON b.entry_id = ${bestEntry("e.task_id", "e.github_id")}
              WHERE e.id = ?1 AND e.id = ${NEXT_PENDING})`).bind(id, score),
  env.DB.prepare(
    `UPDATE hutter_entries SET state_hash = ?2, judged_at = ?3,
            status = CASE WHEN (SELECT r.sign * r.score < r.sign * r.best_score FROM bestknown_results r WHERE r.entry_id = ?1)
              THEN 'verified' ELSE 'superseded' END
      WHERE id = ?1 AND id = ${NEXT_PENDING} RETURNING status, credit_bytes`).bind(id, stateHash, now),
];

// The measurements of an entry for its own submitter; nothing for other kinds or before the verdict.
export const bestknownOf = (env, id) => env.DB.prepare(
  `SELECT r.score, r.saved_score, t.unit FROM bestknown_results r JOIN hutter_entries e ON e.id = r.entry_id
          JOIN bestknown_tasks t ON t.task_id = e.task_id WHERE r.entry_id = ?1`).bind(id).first();

// The public numbers of the cause. As in hutter.js, a pending entry shows its handle, task and
// time, and an entry that was not accepted never shows its score.
export async function bestknownSummary(env, slug) {
  const [tasks, entries, leaderboard, history, queue, judge] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.task_json, ${warmup("t.id")} AS warmup, s.unit, COALESCE(r.score, s.baseline) AS best_score,
              CASE WHEN NOT ${warmup("t.id")} THEN r.entry_id END AS best_entry_id,
              (SELECT COUNT(DISTINCT v.github_id) FROM hutter_entries v
                WHERE v.task_id = t.id AND v.status = 'verified') AS solvers,
              (SELECT COUNT(*) FROM hutter_entries p WHERE p.task_id = t.id AND p.status = 'pending') AS pending
         FROM hutter_tasks t JOIN bestknown_tasks s ON s.task_id = t.id
              LEFT JOIN bestknown_results r ON r.entry_id = ${bestEntry("t.id")}
        WHERE ${inCause("t.id")} ORDER BY warmup DESC, s.unit, t.id`).bind(slug),
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.task_id, a.handle, e.status, e.reason, e.judged_at, s.unit,
              CASE WHEN e.status = 'verified' THEN r.score END AS score,
              CASE WHEN e.status = 'verified' THEN r.saved_score END AS saved_score,
              CASE WHEN e.status = 'verified' THEN e.bundle_sha256 END AS answer_sha256,
              CASE WHEN e.status = 'verified' THEN e.source_url END AS source_url,
              CASE WHEN e.status = 'verified' THEN m.agent END AS agent,
              CASE WHEN e.status = 'verified' THEN m.model END AS model,
              CASE WHEN e.status = 'verified' THEN e.state_hash END AS state_hash
         FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id JOIN bestknown_tasks s ON s.task_id = e.task_id
              LEFT JOIN bestknown_results r ON r.entry_id = e.id
              LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
        WHERE e.judged_at IS NOT NULL AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.judged_at DESC, e.id DESC LIMIT 50`).bind(slug),
    // saved_score adds comparators, blocks and points: each is one step past a table, and the board says so.
    env.DB.prepare(
      `SELECT a.handle, SUM(r.saved_score) AS saved_score, SUM(NOT ${warmup("e.task_id")}) AS verified_entries,
              COUNT(DISTINCT CASE WHEN ${warmup("e.task_id")} THEN e.task_id END) AS warmups
         FROM hutter_entries e JOIN bestknown_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND ${inCause("e.task_id")} GROUP BY e.github_id
        ORDER BY 2 DESC, warmups DESC, MIN(e.judged_at), a.handle LIMIT 50`).bind(slug),
    // Every accepted entry was the best of its task when it was checked: the steps of the picture, oldest first.
    env.DB.prepare(
      `SELECT * FROM (SELECT e.id AS entry_id, e.task_id, a.handle, e.judged_at, r.score
         FROM hutter_entries e JOIN bestknown_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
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
