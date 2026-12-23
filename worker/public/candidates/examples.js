// Answers to look at and to start from. None of them is a record; check.js checks each of them.
import { BREMNER, primes } from "./check.js";

// Paley's construction: a Hadamard matrix of order q + 1 for a prime q that leaves 3 when divided by 4.
export function paley(q) {
  const square = new Uint8Array(q);
  for (let i = 1; i < q; i++) square[i * i % q] = 1;
  return Array.from({ length: q + 1 }, (_, i) => Array.from({ length: q + 1 }, (_, j) =>
    (i === 0 || (j > 0 && (i === j || square[(j - i + q) % q])) ? "+" : "-")).join(""));
}

// 3456 = 12 x 12 x 24, so products of Paley's matrices give that order. Without its last four rows
// and columns it is a matrix of order 3452 in which any two rows are nearly orthogonal.
export function trimmed(order = 3452) {
  const twelve = paley(11), all = paley(23), minus = { "+": "-", "-": "+" };
  const grow = (outer, inner) => outer.flatMap((row) => inner.map((r) => {
    const flipped = r.replace(/[+-]/g, (s) => minus[s]);
    return [...row].map((s) => (s === "+" ? r : flipped)).join("");
  }));
  return grow(twelve, grow(twelve, all)).slice(0, order).map((row) => row.slice(0, order));
}

// Takes the line with the most points left, again and again.
export function greedy(n) {
  const p = primes(n), left = new Set(p.keys()), best = [];
  const score = (i, seen) => { // the fullest line through point i and later ones
    const count = new Map();
    let top = 0, other = -1;
    for (const j of seen) {
      if (j <= i) continue;
      const slope = (p[j] - p[i]) / (j - i), c = (count.get(slope) || 0) + 1;
      count.set(slope, c);
      if (c > top) { top = c; other = j; }
    }
    return { i, j: other, points: top + 1 };
  };
  const bound = p.map((_, i) => score(i, left)); // can only fall, so most need no second look
  while (left.size > 1) {
    let pick = null;
    for (const i of left) {
      if (pick && bound[i].points <= pick.points) continue;
      if (bound[i].j < 0 || !left.has(bound[i].j) || bound[i].stale) bound[i] = score(i, left);
      if (bound[i].j >= 0 && (!pick || bound[i].points > pick.points)) pick = bound[i];
    }
    const { i, j } = pick;
    best.push([i + 1, j + 1]);
    for (const k of [...left]) if ((p[j] - p[i]) * (k - i) === (p[k] - p[i]) * (j - i)) left.delete(k);
    for (const k of left) bound[k].stale = true;
  }
  for (const k of left) best.push(k ? [k, k + 1] : [1, 2]);
  return best;
}

// The first 100 primes on 15 lines, the fewest possible.
export const HUNDRED = [[4, 23], [6, 21], [8, 15], [3, 25], [2, 28], [26, 61], [28, 35], [29, 48], [30, 98], [42, 99], [45, 97], [46, 90], [60, 91], [1, 92], [24, 100]];

// The smallest known network for 13 wires, layer by layer, from Bert Dobbelaere's list.
export const THIRTEEN = [
  [[0, 12], [1, 10], [2, 9], [3, 7], [5, 11], [6, 8]], [[1, 6], [2, 3], [4, 11], [7, 9], [8, 10]],
  [[0, 4], [1, 2], [3, 6], [7, 8], [9, 10], [11, 12]], [[4, 6], [5, 9], [8, 11], [10, 12]],
  [[0, 5], [3, 8], [4, 7], [6, 11], [9, 10]], [[0, 1], [2, 5], [6, 9], [7, 8], [10, 11]],
  [[1, 3], [2, 4], [5, 6], [9, 10]], [[1, 2], [3, 4], [5, 7], [6, 8]], [[2, 3], [4, 5], [6, 7], [8, 9]], [[3, 4], [5, 6]],
];

// 37 points from a one-minute search of our own, in units of 10^-15.
export const POINTS = [
  [147107055762160, 665349481986415], [97584123313516, 169948908421367], [316824377940425, 567363140340651], [499381073333562, 496100628712030],
  [1000000000000000, 195972683291528], [352274017571401, 366621646859877], [169717322178265, 437884158488498], [655571750065801, 1000000000000000],
  [166977402015276, 897414231919285], [0, 535870500134262], [391945366583056, 0], [1000000000000000, 804027316708472], [649966706894348,
  370684283837935], [0, 1000000000000000], [783890733166112, 0], [333954804030553, 1000000000000000], [673776903069474, 176163418235852], [0,
  794828463838569], [827785875032900, 906471460193705], [666977402015276, 794462855157210], [0, 339897816842734], [1000000000000000, 1000000000000000],
  [830233582128126, 490016744464584], [494755351445764, 692018711832242], [1000000000000000, 588088171587288], [836452257742381, 696057744147880],
  [830331816159454, 294044085793644], [666738249432517, 598065662937810], [1000000000000000, 392115488295760], [0, 0], [293556806605044,
  169948908421367], [195972683291528, 0], [314084457777436, 767935250067130], [494763277048177, 887991394963505], [482891014808892, 220524101948462],
  [1000000000000000, 0], [587918049874584, 0],
];

// Three colours on four vertices: each perfect matching of K4 has one colour, weight 1.
export const K4 = [[0, 1, 0, 0, 1], [2, 3, 0, 0, 1], [0, 2, 1, 1, 1], [1, 3, 1, 1, 1], [0, 3, 2, 2, 1], [1, 2, 2, 2, 1]];
// Two colours on six vertices: a hexagon, whose two perfect matchings have one colour each.
export const HEXAGON = [[0, 1, 0, 0, 1], [2, 3, 0, 0, 1], [4, 5, 0, 0, 1], [1, 2, 1, 1, 1], [3, 4, 1, 1, 1], [5, 0, 1, 1, 1]];

export const EXAMPLES = {
  hadamard: () => ({ rows: paley(83) }),
  primes: () => ({ n: 100, lines: HUNDRED }),
  sorting: () => ({ n: 13, comparators: THIRTEEN.flat() }),
  circles: () => ({ points: POINTS }),
  magic: () => ({ enigma: "1", rows: BREMNER }),
  krenn: () => ({ n: 4, edges: K4 }),
};
// Where a search for a record can start.
export const STARTS = { ...EXAMPLES, hadamard: () => ({ rows: trimmed() }), primes: () => ({ n: 2000, lines: greedy(2000) }), krenn: () => ({ n: 6, field: [1, 0, 1], edges: HEXAGON }) };
