// How often an entry beat the best before it. The verdicts are replayed in the order in which they fell,
// and the start of a task is the first best. Every kind of cause counts something down (bytes, multiplications
// and then additions, cells, metres), so one rule fits all: less is better.
// No imports, so that a test can run it without a Worker.

const counts = () => ({ entries: 0, passed: 0, new_best: 0 });
function add(count, entry, isBest) {
  count.entries++;
  if (entry.passed) count.passed++;
  if (isBest) count.new_best++;
}

// `gain` is the least that the Desk accepts as a new best. A smaller gain leaves the best where it was, as on the
// Desk. A task whose start has `additions: null` does not count additions.
const beats = (entry, best, gain) => entry.score <= best.score - gain
  || (entry.score === best.score && best.additions !== null && entry.additions < best.additions);

// tasks:   [{ id, score, additions, gain }], the start of each main task
// entries: [{ id, task_id, github_id, passed, score, additions, judged_at, queue_no, reports: [{ id, github_id }] }],
//          every entry with a verdict; `reports` are those it says it builds on
// Returns the counts of the cause, and for each report those of the entries by others that name it.
export function replay(tasks, entries) {
  const best = new Map(tasks.map((t) => [t.id, t])), each = new Map(tasks.map((t) => [t.id, counts()]));
  const all = counts(), withReport = counts(), without = counts(), downstream = new Map();
  for (const e of entries.toSorted((a, b) => a.judged_at - b.judged_at || a.queue_no - b.queue_no)) {
    const now = best.get(e.task_id);
    if (!now) continue;
    const isBest = e.passed && beats(e, now, now.gain);
    if (isBest) best.set(e.task_id, { ...now, score: e.score, additions: now.additions === null ? null : e.additions });
    for (const count of [all, each.get(e.task_id), e.reports.length ? withReport : without]) add(count, e, isBest);
    for (const r of e.reports) {
      if (r.github_id === e.github_id) continue; // nobody's own work counts, as for used_by_entries
      if (!downstream.has(r.id)) downstream.set(r.id, counts());
      add(downstream.get(r.id), e, isBest);
    }
  }
  return {
    rates: { all, with_report: withReport, without_report: without, tasks: [...each].map(([task_id, count]) => ({ task_id, ...count })) },
    downstream: (id) => downstream.get(id) ?? counts(),
  };
}
