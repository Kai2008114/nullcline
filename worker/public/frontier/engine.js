// Frontier: five problems in which a strategy plays against a simulated population. The page, the
// verifier, the command line and the tests run this same file. The same strategy gives the same
// score everywhere: random numbers are 32-bit integers, and only + - * / and Math.floor touch
// the state, because the last bit of Math.exp or Math.pow differs between platforms.
// The models are standard theory with illustrative, uncalibrated constants: no forecasts, and no
// advice for a real population, a real patient or a real release.
//
// A problem never changes. A change to what one computes needs a new entry in VERSIONS and a new
// task file; a change to the shared part (Rng, chance, expMinus) needs that for all of them.
export const VERSIONS = {
  "ark-founders": "ark-founders/1",
  "drive-spread": "drive-spread/1",
  "dose-schedule": "dose-schedule/1",
  "adaptive-therapy": "adaptive-therapy/1",
  "rewild-release": "rewild-release/1",
};

export class NoStrategy extends Error {
  constructor(code) { super(code); this.code = code; }
}

export class Rng { // sfc32, seeded from a text
  constructor(text) {
    let h = 2166136261;
    const next = () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
      return (h ^= h >>> 16) >>> 0;
    };
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    this.a = next(); this.b = next(); this.c = next(); this.d = 1;
    for (let i = 0; i < 16; i++) this.u32();
  }
  u32() {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }
  below(n) { return Math.floor(this.u32() * n / 4294967296); } // n < 2^21
}
const chance = (rng, p) => rng.u32() < p * 4294967296;
function binomial(rng, n, p) {
  if (p <= 0) return 0;
  const limit = p * 4294967296;
  let k = 0;
  for (let i = 0; i < n; i++) if (rng.u32() < limit) k++;
  return k;
}
function shuffle(rng, list) {
  for (let i = list.length - 1; i > 0; i--) { const j = rng.below(i + 1), t = list[i]; list[i] = list[j]; list[j] = t; }
}
// e^-x from its series, for 0 <= x <= 8.
function expMinus(x) {
  let a = 1;
  for (let n = 60; n > 0; n--) a = 1 + a * x / n;
  return 1 / a;
}

// --- what a strategy file may hold ------------------------------------------------------------
const whole = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
function record(value, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NoStrategy("not_an_object");
  const has = Object.keys(value);
  if (has.length !== keys.length || keys.some((k) => !has.includes(k))) throw new NoStrategy("wrong_fields");
  return value;
}
function list(value, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new NoStrategy("wrong_length");
  return value;
}
const need = (ok, code) => { if (!ok) throw new NoStrategy(code); };

// --- 1. ark-founders --------------------------------------------------------------------------
// A closed habitat with room for 80, for 40 generations. Pedigree kinship (Malecot) is kept for every pair of
// individuals; a newborn whose parents have kinship F survives with 0.9 * e^(-B F), the
// lethal-equivalents model of Morton, Crow and Muller, with B = 2. No purging, no mutation.
export const ARK = { room: 80, generations: 40, runs: 100, needed: 95, load: 2, survive: 0.9, maxChildren: 4, maxPhases: 6 };
function arkCheck(s) {
  record(s, ["founders", "plan"]);
  need(whole(s.founders, 2, ARK.room), "founders_out_of_range");
  list(s.plan, 1, ARK.maxPhases).forEach((p, i) => {
    record(p, ["from", "pairing", "limit", "children"]);
    need(whole(p.from, 1, ARK.generations) && (i ? p.from > s.plan[i - 1].from : p.from === 1), "phases_out_of_order");
    need(p.pairing === "random" || p.pairing === "least-related", "unknown_pairing");
    need(whole(p.limit, 0, 500) && whole(p.children, 1, ARK.maxChildren), "phase_out_of_range");
  });
}
function arkPlay(s, run) {
  const rng = new Rng(`${VERSIONS["ark-founders"]}/${run}`), R = ARK.room;
  let kin = new Float64Array(R * R), next = new Float64Array(R * R), size = s.founders;
  let sex = Array.from({ length: size }, (_, i) => i % 2); // 0 is female
  for (let i = 0; i < size; i++) kin[i * R + i] = 0.5;
  for (let g = 1; g <= ARK.generations; g++) {
    const phase = s.plan.findLast((p) => p.from <= g);
    const females = [], males = [], pairs = [];
    for (let i = 0; i < size; i++) (sex[i] ? males : females).push(i);
    shuffle(rng, females); shuffle(rng, males);
    if (phase.pairing === "random") {
      for (let i = 0; i < females.length && i < males.length; i++) {
        if (kin[females[i] * R + males[i]] * 1000 <= phase.limit) pairs.push([females[i], males[i]]);
      }
    } else { // each female in turn takes the free male least related to her
      const free = males.slice();
      for (const f of females) {
        let best = -1;
        for (let j = 0; j < free.length; j++) if (best < 0 || kin[f * R + free[j]] < kin[f * R + free[best]]) best = j;
        if (best >= 0 && kin[f * R + free[best]] * 1000 <= phase.limit) pairs.push([f, free.splice(best, 1)[0]]);
      }
    }
    let young = [];
    for (let p = 0; p < pairs.length; p++) {
      const keep = ARK.survive * expMinus(ARK.load * kin[pairs[p][0] * R + pairs[p][1]]);
      for (let c = 0; c < phase.children; c++) if (chance(rng, keep)) young.push(p);
    }
    if (young.length > R) { shuffle(rng, young); young = young.slice(0, R); }
    if (!young.length) return { ended: g, inbreeding: 0 };
    for (let a = 0; a < young.length; a++) {
      const [fa, ma] = pairs[young[a]];
      for (let b = 0; b < a; b++) {
        const [fb, mb] = pairs[young[b]];
        next[a * R + b] = next[b * R + a] = (kin[fa * R + fb] + kin[fa * R + mb] + kin[ma * R + fb] + kin[ma * R + mb]) / 4;
      }
      next[a * R + a] = (1 + kin[fa * R + ma]) / 2;
    }
    size = young.length;
    sex = young.map(() => rng.u32() >>> 31);
    [kin, next] = [next, kin];
  }
  let inbred = 0;
  for (let i = 0; i < size; i++) inbred += 2 * kin[i * R + i] - 1;
  return { ended: 0, inbreeding: inbred / size };
}
function arkTotal(s, outcomes) {
  const lasted = outcomes.filter((o) => !o.ended);
  let sum = 0;
  for (const o of lasted) sum += o.inbreeding;
  const inbreeding = lasted.length ? Math.floor(1000 * sum / lasted.length) : 1000; // thousandths, at the end
  const viable = lasted.length >= ARK.needed;
  return { score: viable ? s.founders * 1000 + inbreeding : 1000000, lasted: lasted.length, inbreeding_permille: inbreeding };
}

// --- 2. drive-spread --------------------------------------------------------------------------
// Three alleles in a ring of eight demes: wild type W, a homing drive D and a resistant allele R
// (the model of Deredec, Burt and Godfray, with resistance as in Unckless, Clark and Messer).
// Wright-Fisher sampling of gametes in every deme and generation. Allele frequencies only.
export const DRIVE = {
  demes: 8, generations: 60, runs: 40, budget: 48, maxReleases: 12, wet: 300, dry: 30,
  migration: 0.04, conversion: 0.9, resistance: 0.05, costD: 0.1, costR: 0.02,
};
export const driveSize = (deme, generation) => ((generation + 2 * deme) % 8 < 5 ? DRIVE.wet : DRIVE.dry);
function driveCheck(s) {
  record(s, ["releases"]);
  let total = 0, last = -1;
  for (const r of list(s.releases, 1, DRIVE.maxReleases)) {
    record(r, ["generation", "deme", "count"]);
    need(whole(r.generation, 1, DRIVE.generations) && whole(r.deme, 0, DRIVE.demes - 1) && whole(r.count, 1, DRIVE.budget), "release_out_of_range");
    const at = r.generation * DRIVE.demes + r.deme;
    need(at > last, "releases_out_of_order");
    last = at; total += r.count;
  }
  need(total <= DRIVE.budget, "over_budget");
}
function drivePlay(s, run) {
  const rng = new Rng(`${VERSIONS["drive-spread"]}/${run}`), { demes: D, conversion: c, resistance: d } = DRIVE;
  // genotypes: WW WD WR DD DR RR, as counts in every deme
  let now = Array.from({ length: D }, (_, i) => [driveSize(i, 0), 0, 0, 0, 0, 0]);
  const wD = 1 - DRIVE.costD, wR = 1 - DRIVE.costR;
  const fit = [1, wD, wR, wD * wD, wD * wR, wR * wR];
  const toD = 0.5 + 0.5 * c * (1 - d), toR = 0.5 * c * d, toW = 0.5 * (1 - c); // gametes of a WD parent
  const INDEX = [[0, 1, 2], [1, 3, 4], [2, 4, 5]];
  let held = 0, peak = 0;
  for (let g = 1; g <= DRIVE.generations; g++) {
    for (const r of s.releases) if (r.generation === g) now[r.deme][3] += r.count;
    const pool = now.map((n) => {
      const ww = n[0] * fit[0], wd = n[1] * fit[1], wr = n[2] * fit[2], dd = n[3] * fit[3], dr = n[4] * fit[4], rr = n[5] * fit[5];
      const W = ww + wd * toW + wr / 2, Dd = wd * toD + dd + dr / 2, Rr = wd * toR + wr / 2 + dr / 2 + rr, all = W + Dd + Rr;
      return [W / all, Dd / all];
    });
    let drive = 0, copies = 0;
    now = now.map((_, i) => {
      const left = pool[(i + D - 1) % D], right = pool[(i + 1) % D], m = DRIVE.migration;
      const w = ((1 - m) * pool[i][0] + m / 2 * (left[0] + right[0])) * 4294967296;
      const wd = w + ((1 - m) * pool[i][1] + m / 2 * (left[1] + right[1])) * 4294967296;
      const n = [0, 0, 0, 0, 0, 0], size = driveSize(i, g);
      let count = 0;
      for (let k = 0; k < size; k++) {
        const u = rng.u32(), v = rng.u32(), a = u < w ? 0 : u < wd ? 1 : 2, b = v < w ? 0 : v < wd ? 1 : 2;
        n[INDEX[a][b]]++;
        count += (a === 1) + (b === 1);
      }
      if (count >= size) held++; // the drive is at least half of this deme's gene copies
      drive += count; copies += 2 * size;
      return n;
    });
    if (drive * 1000 > peak * copies) peak = Math.floor(drive * 1000 / copies);
  }
  return { held, peak };
}
function driveTotal(s, outcomes) {
  let held = 0, peak = 0;
  for (const o of outcomes) { held += o.held; peak += o.peak; }
  return { score: held, mean_peak_permille: Math.floor(peak / outcomes.length) };
}

// --- 3. dose-schedule -------------------------------------------------------------------------
// Four genotypes on a ladder of rising resistance and rising cost, in one logistic population with
// mutation between neighbours (a Wright-Fisher style birth-death chain). A dose kills genotype g
// with 0.6 d^2 / (d^2 + H_g), a Hill curve. A reservoir that the drug does not reach adds a few
// sensitive cells in every step. The run fails when the population reaches 500.
export const DOSE = {
  room: 1000, steps: 120, runs: 40, maxDose: 4, budget: 180, start: [270, 20, 8, 2], fail: 500,
  birth: [0.30, 0.27, 0.24, 0.21], death: 0.05, kill: 0.6, half: [1, 4, 16, 64], mutation: 0.02, reservoir: 8,
};
function doseCheck(s) {
  record(s, ["doses"]);
  let total = 0;
  for (const d of list(s.doses, DOSE.steps, DOSE.steps)) { need(whole(d, 0, DOSE.maxDose), "dose_out_of_range"); total += d; }
  need(total <= DOSE.budget, "over_budget");
}
function dosePlay(s, run) {
  const rng = new Rng(`${VERSIONS["dose-schedule"]}/${run}`), n = DOSE.start.slice(), L = n.length;
  for (let t = 0; t < DOSE.steps; t++) {
    const d = s.doses[t], all = n[0] + n[1] + n[2] + n[3], room = 1 - all / DOSE.room, add = [0, 0, 0, 0];
    for (let g = 0; g < L; g++) {
      const born = binomial(rng, n[g], DOSE.birth[g] * room);
      const up = g < L - 1 ? binomial(rng, born, DOSE.mutation) : 0, down = g > 0 ? binomial(rng, born - up, DOSE.mutation) : 0;
      add[g] += born - up - down - binomial(rng, n[g], DOSE.death + DOSE.kill * d * d / (d * d + DOSE.half[g]));
      if (up) add[g + 1] += up;
      if (down) add[g - 1] += down;
    }
    add[0] += binomial(rng, DOSE.reservoir, 0.5); // sensitive cells from a place that the drug does not reach
    let sum = 0;
    for (let g = 0; g < L; g++) sum += n[g] += add[g];
    if (sum >= DOSE.fail) return { failed: t + 1, top: n[L - 1] };
  }
  return { failed: 0, top: n[L - 1] };
}
function doseTotal(s, outcomes) {
  let score = 0, held = 0;
  for (const o of outcomes) { score += o.failed || DOSE.steps; if (!o.failed) held++; }
  return { score, held_to_the_end: held };
}

// --- 4. adaptive-therapy ----------------------------------------------------------------------
// Sensitive and resistant cells in Lotka-Volterra competition, as in the adaptive-therapy models
// of Gatenby and colleagues. The drug kills sensitive cells only. The strategy sees the total
// burden alone, in 16 bins, and whether the drug is on. Progression is a burden of 720.
export const THERAPY = {
  room: 1000, steps: 400, runs: 40, sensitive: 590, resistant: 10, progression: 720, bins: 16,
  birthS: 0.30, birthR: 0.20, death: 0.04, kill: 0.25, crowding: 1.2, mutation: 0.002,
};
function therapyCheck(s) {
  record(s, ["while_off", "while_on"]);
  for (const row of [s.while_off, s.while_on]) need(typeof row === "string" && /^[01]{16}$/.test(row), "rows_need_16_digits");
}
function therapyPlay(s, run) {
  const rng = new Rng(`${VERSIONS["adaptive-therapy"]}/${run}`), T = THERAPY;
  let S = T.sensitive, R = T.resistant, on = 0, dosed = 0;
  for (let t = 1; t <= T.steps; t++) {
    const bin = Math.min(T.bins - 1, Math.floor((S + R) * T.bins / T.progression));
    on = (on ? s.while_on : s.while_off).charCodeAt(bin) - 48;
    dosed += on;
    const bornS = binomial(rng, S, T.birthS * (1 - (S + R) / T.room)), turned = binomial(rng, bornS, T.mutation);
    const bornR = binomial(rng, R, T.birthR * (1 - (R + T.crowding * S) / T.room));
    S += bornS - turned - binomial(rng, S, T.death + on * T.kill);
    R += bornR + turned - binomial(rng, R, T.death);
    if (S + R >= T.progression) return { progressed: t, dosed };
  }
  return { progressed: 0, dosed };
}
function therapyTotal(s, outcomes) {
  let score = 0, dosed = 0, held = 0;
  for (const o of outcomes) { score += o.progressed || THERAPY.steps; dosed += o.dosed; if (!o.progressed) held++; }
  return { score, held_to_the_end: held, steps_on_drug: dosed };
}

// --- 5. rewild-release ------------------------------------------------------------------------
// A stock of 60 animals, a habitat that is restored from room for 20 to room for 120, a
// mate-finding Allee effect, random bad years and a loss on release. Births, deaths and sexes are
// drawn one animal at a time (demographic stochasticity). The strategy says how many to release
// in each of the first 15 years; the breeding programme has 10 at the start and 5 more every
// year. What counts is the population in year 40.
export const REWILD = {
  years: 40, releaseYears: 15, runs: 200, stock: 60, ready: 10, perYear: 5, roomStart: 20, roomEnd: 120, restored: 20,
  survive: 0.8, settle: 0.5, badYear: 0.15, badSurvive: 0.4, allee: 20, litter: 4, young: 0.5,
};
export const rewildRoom = (year) => (year >= REWILD.restored ? REWILD.roomEnd
  : REWILD.roomStart + Math.floor((REWILD.roomEnd - REWILD.roomStart) * year / REWILD.restored));
function rewildCheck(s) {
  record(s, ["releases"]);
  let total = 0;
  list(s.releases, REWILD.releaseYears, REWILD.releaseYears).forEach((n, year) => {
    need(whole(n, 0, REWILD.stock), "release_out_of_range");
    total += n;
    need(total <= Math.min(REWILD.stock, REWILD.ready + REWILD.perYear * year), "not_bred_yet");
  });
  need(total > 0, "nothing_released");
}
function rewildPlay(s, run) {
  const rng = new Rng(`${VERSIONS["rewild-release"]}/${run}`), W = REWILD;
  let females = 0, males = 0;
  for (let year = 0; year < W.years; year++) {
    const bad = chance(rng, W.badYear), keep = bad ? W.survive * W.badSurvive : W.survive;
    females = binomial(rng, females, keep); males = binomial(rng, males, keep);
    for (let n = year < W.releaseYears ? binomial(rng, s.releases[year], W.settle) : 0; n > 0; n--) (rng.u32() >>> 31 ? males++ : females++);
    const all = females + males, room = rewildRoom(year);
    if (females && males) {
      const mothers = binomial(rng, females, all / (all + W.allee));
      for (let n = binomial(rng, mothers * W.litter, all < room ? W.young * (1 - all / room) : 0); n > 0; n--) (rng.u32() >>> 31 ? males++ : females++);
    }
  }
  return females && males ? { ended: 0, size: females + males } : { ended: W.years, size: 0 };
}
function rewildTotal(s, outcomes) {
  let lasted = 0, size = 0;
  for (const o of outcomes) if (!o.ended) { lasted++; size += o.size; }
  const mean = lasted ? Math.floor(size / lasted) : 0;
  return { score: lasted * 1000 + Math.min(999, mean), lasted, mean_size: mean };
}

for (const constants of [ARK, DRIVE, DOSE, THERAPY, REWILD]) Object.freeze(constants);

// --- the list ---------------------------------------------------------------------------------
const steady = (n, value) => Array.from({ length: n }, () => value);
export const PROBLEMS = {
  "ark-founders": {
    title: "Fewest founders for a closed habitat", better: "lower", runs: ARK.runs, check: arkCheck, play: arkPlay, total: arkTotal,
    baseline: { founders: 16, plan: [{ from: 1, pairing: "random", limit: 500, children: 4 }] },
  },
  "drive-spread": {
    title: "Release plan for a gene drive that meets resistance", better: "higher", runs: DRIVE.runs, check: driveCheck, play: drivePlay, total: driveTotal,
    baseline: { releases: [{ generation: 1, deme: 0, count: 48 }] },
  },
  "dose-schedule": {
    title: "Dose schedule that delays resistance", better: "higher", runs: DOSE.runs, check: doseCheck, play: dosePlay, total: doseTotal,
    baseline: { doses: steady(DOSE.steps, 1) },
  },
  "adaptive-therapy": {
    title: "On-off rule for adaptive therapy", better: "higher", runs: THERAPY.runs, check: therapyCheck, play: therapyPlay, total: therapyTotal,
    baseline: { while_off: "1".repeat(16), while_on: "1".repeat(16) },
  },
  "rewild-release": {
    title: "Release schedule for a reintroduced population", better: "higher", runs: REWILD.runs, check: rewildCheck, play: rewildPlay, total: rewildTotal,
    baseline: { releases: [10, ...steady(10, 5), ...steady(4, 0)] },
  },
};

// The score of a strategy: every run of the problem is played, in order, and nothing else counts.
export function evaluate(id, strategy, runs) {
  const problem = PROBLEMS[id];
  if (!problem) throw new NoStrategy("unknown_problem");
  problem.check(strategy);
  const outcomes = [];
  for (let run = 0; run < (runs ?? problem.runs); run++) outcomes.push(problem.play(strategy, run));
  return { ...problem.total(strategy, outcomes), outcomes };
}
export const beats = (id, score, other) => (PROBLEMS[id].better === "lower" ? score < other : score > other);
