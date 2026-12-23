// Service rounds (causes/rounds): bases, and rounds that visit every site once. The verifier, the
// page and the tests share this file. Whole numbers only, so every computer gets the same length.

export class NoPlan extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// One site a line: metres east and north on Taiwan's grid (TWD97 / TM2, central meridian 121).
export const parseSites = (text) => text.trimEnd().split("\n").map((line) => line.split(" ").map(Number));

// The straight line between two sites, to the nearest metre. A square root is rounded correctly
// everywhere (IEEE 754), these squares stay far below 2^53, and a half cannot occur.
export function metres([ax, ay], [bx, by]) {
  const square = (ax - bx) ** 2 + (ay - by) ** 2;
  const root = Math.floor(Math.sqrt(square));
  return square - root * root > root ? root + 1 : root;
}

const isList = (value, max) => Array.isArray(value) && value.length > 0 && value.length <= max;

// Measures a plan {"bases": [line, ...], "rounds": [[line, ...], ...]}; sites are line numbers from 1.
// A round starts and ends at whichever base makes it shortest, so a plan does not name it.
export function measure(plan, sites, { bases, max_stops: maxStops }) {
  const isPlan = plan !== null && typeof plan === "object" && !Array.isArray(plan)
    && Object.keys(plan).sort().join() === "bases,rounds" && isList(plan.bases, bases) && isList(plan.rounds, sites.length);
  if (!isPlan) throw new NoPlan("bad_plan");
  const isSite = (n) => Number.isInteger(n) && n >= 1 && n <= sites.length;
  if (!plan.bases.every(isSite) || new Set(plan.bases).size !== plan.bases.length) throw new NoPlan("bad_base");
  const home = plan.bases.map((n) => sites[n - 1]);
  const seen = new Uint8Array(sites.length + 1);
  const from = []; // the base of each round, as an index into plan.bases
  let total = 0;
  let longest = 0;
  for (const round of plan.rounds) {
    if (!Array.isArray(round) || !round.length) throw new NoPlan("bad_plan");
    if (round.length > maxStops) throw new NoPlan("too_many_stops");
    for (const n of round) {
      if (!isSite(n)) throw new NoPlan("bad_site");
      if (seen[n]) throw new NoPlan("visited_twice");
      seen[n] = 1;
    }
    const stops = round.map((n) => sites[n - 1]);
    let length = Infinity;
    let best = 0;
    for (const [i, base] of home.entries()) {
      const ends = metres(base, stops[0]) + metres(stops.at(-1), base);
      if (ends < length) [length, best] = [ends, i];
    }
    for (let i = 1; i < stops.length; i++) length += metres(stops[i - 1], stops[i]);
    from.push(best);
    total += length;
    longest = Math.max(longest, length);
  }
  if (seen.reduce((n, v) => n + v, 0) !== sites.length) throw new NoPlan("site_missing");
  return { metres: total, rounds: plan.rounds.length, longest, from };
}
