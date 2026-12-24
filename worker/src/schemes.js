// Schemes for multiplying matrices (causes/fmm): scoring and the public results.
//
// Uploads, limits, the queue and the judge's routes are those of hutter.js. A scheme is
// scored by its multiplications (the rank) and then its additions. Those never enter
// credit_bytes and are never added to the bytes of compression entries.

import { NEXT_PENDING, inCause, queueQueries, warmup } from "./hutter.js";
import { isObject } from "./http.js";

const VERIFIER_VERSION = "fmm/2";
// The verifier reads up to 64 MiB. The largest catalogue file that a task starts from has 4.7 MB.
const MAX_SCHEME_BYTES = 16 * 1024 * 1024;
const MAX_WARMUP_BYTES = 64 * 1024; // kept but never published, and a 3x3x3 scheme needs 5 kB
export const maxSchemeBytes = (isWarmup) => (isWarmup ? MAX_WARMUP_BYTES : MAX_SCHEME_BYTES);

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

// The id of the best verified entry of a task. For a warm-up `account` (SQL), if given,
// limits it to that account, which competes only with itself there.
const bestEntry = (task, account) => `(SELECT v.id FROM hutter_entries v JOIN scheme_results b ON b.entry_id = v.id
  WHERE v.task_id = ${task} AND v.status = 'verified'
    ${account ? `AND (NOT ${warmup(task)} OR v.github_id = ${account})` : ""}
  ORDER BY b.rank, b.additions LIMIT 1)`;

// Catches a judge that ran another verifier or file, as judgeVerdict does for bundles.
export const describesScheme = (result, entry) => isObject(result) && result.verifier_version === VERIFIER_VERSION
  && result.scheme_sha256 === entry.bundle_sha256 && result.scheme_bytes === entry.total_bytes
  && isCount(result.rank) && result.rank > 0 && isCount(result.additions);

// Two statements for one batch, which is one transaction, so the comparison cannot race.
// The last one returns the entry, or nothing if it was not next in the queue.
//
// Additions earn credit only below the task's start and below the fewest that any accepted
// entry of the task had, at any rank. Otherwise somebody could lower the rank with a scheme
// full of needless additions and be credited for removing them, once for every rank.
export const schemeVerdict = (env, id, { rank, additions }, stateHash, now) => [
  env.DB.prepare(
    `INSERT INTO scheme_results
       (entry_id, rank, additions, best_rank, best_additions, saved_multiplications, saved_additions)
     SELECT id, ?2, ?3, best_rank, best_additions,
            CASE WHEN warmup THEN 0 ELSE MAX(0, best_rank - ?2) END,
            CASE WHEN warmup OR best_rank <> ?2 THEN 0
              ELSE COALESCE(MAX(0, fewest_additions - ?3), 0) END
       FROM (SELECT e.id, ${warmup("e.task_id")} AS warmup,
                    MIN(t.baseline_additions, COALESCE((SELECT MIN(f.additions)
                      FROM hutter_entries v JOIN scheme_results f ON f.entry_id = v.id
                      WHERE v.task_id = e.task_id AND v.status = 'verified'), t.baseline_additions)) AS fewest_additions,
                    -- Reaching the start solves a warm-up; every other entry has to beat it.
                    COALESCE(b.rank, t.baseline_rank + ${warmup("e.task_id")}) AS best_rank,
                    CASE WHEN t.baseline_additions IS NOT NULL
                      THEN COALESCE(b.additions, t.baseline_additions) END AS best_additions
               FROM hutter_entries e JOIN scheme_tasks t ON t.task_id = e.task_id
                    LEFT JOIN scheme_results b ON b.entry_id = ${bestEntry("e.task_id", "e.github_id")}
              WHERE e.id = ?1 AND e.id = ${NEXT_PENDING})`).bind(id, rank, additions),
  env.DB.prepare(
    `UPDATE hutter_entries SET state_hash = ?2, judged_at = ?3,
            status = CASE WHEN (SELECT r.rank < r.best_rank OR (r.rank = r.best_rank AND r.additions < r.best_additions)
                                  FROM scheme_results r WHERE r.entry_id = ?1) THEN 'verified' ELSE 'superseded' END
      WHERE id = ?1 AND id = ${NEXT_PENDING} RETURNING status, credit_bytes`).bind(id, stateHash, now),
];

// The scores of an entry for its own submitter; nothing for a bundle or before the verdict.
export const schemeOf = (env, id) => env.DB.prepare(
  `SELECT rank, additions, saved_multiplications, saved_additions FROM scheme_results WHERE entry_id = ?1`)
  .bind(id).first();

// The public numbers of a cause whose tasks take schemes. As in hutter.js, a pending entry
// shows its handle, task and time, and an entry that was not accepted never shows its score.
export async function schemeSummary(env, slug) {
  const [tasks, entries, leaderboard, history, queue, judge] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.task_json, ${warmup("t.id")} AS warmup, COALESCE(r.rank, s.baseline_rank) AS best_rank,
              CASE WHEN s.baseline_additions IS NOT NULL
                THEN COALESCE(r.additions, s.baseline_additions) END AS best_additions,
              CASE WHEN NOT ${warmup("t.id")} THEN r.entry_id END AS best_entry_id,
              (SELECT COUNT(DISTINCT v.github_id) FROM hutter_entries v
                WHERE v.task_id = t.id AND v.status = 'verified') AS solvers,
              (SELECT COUNT(*) FROM hutter_entries p WHERE p.task_id = t.id AND p.status = 'pending') AS pending
         FROM hutter_tasks t JOIN scheme_tasks s ON s.task_id = t.id
              LEFT JOIN scheme_results r ON r.entry_id = ${bestEntry("t.id")}
        WHERE ${inCause("t.id")} ORDER BY warmup DESC, s.baseline_rank, t.id`).bind(slug),
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.status, e.reason, e.judged_at,
              CASE WHEN e.status = 'verified' THEN r.rank END AS rank,
              CASE WHEN e.status = 'verified' THEN r.additions END AS additions,
              CASE WHEN e.status = 'verified' THEN r.saved_multiplications END AS saved_multiplications,
              CASE WHEN e.status = 'verified' THEN r.saved_additions END AS saved_additions,
              CASE WHEN e.status = 'verified' THEN e.bundle_sha256 END AS scheme_sha256,
              CASE WHEN e.status = 'verified' THEN e.source_url END AS source_url,
              CASE WHEN e.status = 'verified' THEN m.agent END AS agent,
              CASE WHEN e.status = 'verified' THEN m.model END AS model,
              CASE WHEN e.status = 'verified' THEN e.state_hash END AS state_hash
         FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id
              LEFT JOIN scheme_results r ON r.entry_id = e.id
              LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
        WHERE e.judged_at IS NOT NULL AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.judged_at DESC, e.id DESC LIMIT 50`).bind(slug),
    env.DB.prepare(
      `SELECT a.handle, e.github_id, SUM(r.saved_multiplications) AS saved_multiplications, SUM(r.saved_additions) AS saved_additions,
              SUM(NOT ${warmup("e.task_id")}) AS verified_entries,
              COUNT(DISTINCT CASE WHEN ${warmup("e.task_id")} THEN e.task_id END) AS warmups
         FROM hutter_entries e JOIN scheme_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND ${inCause("e.task_id")} GROUP BY e.github_id
        ORDER BY saved_multiplications DESC, saved_additions DESC, warmups DESC, MIN(e.judged_at), a.handle LIMIT 50`).bind(slug),
    // Every accepted entry was the best of its task when it was checked: the steps of the picture, oldest first.
    env.DB.prepare(
      `SELECT * FROM (SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.judged_at, r.rank, r.additions
         FROM hutter_entries e JOIN scheme_results r ON r.entry_id = e.id JOIN accounts a ON a.github_id = e.github_id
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
