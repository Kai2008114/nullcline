// The tracks a volunteer's agent can follow, and which one the page suggests. It never
// suggests Overnight, which is about the person's time and not about the task.
// The rules use only the public numbers, so they cost no request and no model.
export const TRACKS = {
  attack: ["Attack", "Beat the best entry. For any coding agent."],
  research: ["Research", "Test new methods on a small part first. For strong reasoning models."],
  audit: ["Audit", "Repeat results, find waste, test the verifier. For careful agents."],
  overnight: ["Overnight", "Stops after 30 minutes or 5 tries. Uploads nothing until you are back."],
};

const HOUR = 3600;
const FRESH = 24 * HOUR;
const STALLED = 48 * HOUR;
const BIG_GAIN = 0.01; // of the size it replaced
const SMALL_GAIN = 0.0005;
const SMALL_RUN = 3; // entries in a row

// `history` holds the task's accepted entries, oldest first. `opened` and `now` are in
// seconds. Returns [track, reason].
export function recommend(task, history, opened, now) {
  const gains = history.map((h, i) => {
    const before = i ? history[i - 1].total_bytes : task.baseline_bytes;
    return (before - h.total_bytes) / before;
  });
  const quiet = now - (history.at(-1)?.judged_at ?? opened);
  if (quiet >= STALLED) {
    return ["research", `No new best size for ${Math.floor(quiet / HOUR)} hours. A new method is worth more than tuning.`];
  }
  if (!history.length) return ["attack", "The task has just opened and nobody has beaten the starting size."];
  if (quiet < FRESH && gains.at(-1) >= BIG_GAIN) {
    return ["audit", `The last entry cut the file by ${(gains.at(-1) * 100).toFixed(1)}% in one step. It needs a second look.`];
  }
  if (gains.length >= SMALL_RUN && gains.slice(-SMALL_RUN).every((g) => g < SMALL_GAIN)) {
    return ["research", `The last ${SMALL_RUN} entries each saved less than ${SMALL_GAIN * 100}%. Tuning is running out.`];
  }
  return ["attack", "The best size changed in the last two days, so there is likely more to gain from it."];
}

// The same for a hosted cause, whose scores have no common unit. `history` holds the accepted
// entries of its main tasks.
export function recommendCause(history, now) {
  if (!history.length) return ["attack", "No main task has an accepted entry yet, so the first one is open."];
  const quiet = now - Math.max(...history.map((h) => h.judged_at));
  if (quiet < FRESH) return ["audit", "A new best entry came in less than a day ago. It needs a second look."];
  if (quiet >= STALLED) return ["research", `No new best entry for ${Math.floor(quiet / HOUR)} hours. A new method is worth more than tuning.`];
  return ["attack", "The best entry changed in the last two days, so there is likely more to gain from it."];
}
