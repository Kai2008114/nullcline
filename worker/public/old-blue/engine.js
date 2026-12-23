// Old Blue: how many founders does an animal population need? Every individual and every harmful
// gene copy is simulated. The page, the command line and the tests run this same file, and the
// same inputs give the same numbers in all of them: only + - * / touch the state, because the
// last bit of Math.exp or Math.log differs between platforms. Constants are illustrative.
export const VERSION = "old-blue-1";
export const GENERATIONS = 500;
export const RUNS = 200;
export const ROOM = 200;         // individuals the habitat holds
export const FOUNDERS = [2, 4, 6, 10, 20, 50, 100];
export const YOUNG = [2.5, 3, 4, 5, 6, 8]; // young per pair that grow up, if nothing harmful shows. 2 replaces the pair
export const LOADS = [3, 7, 12]; // lethal equivalents that a founder carries hidden
const CHROMOSOMES = 40;          // 32 places each, so that one integer is one chromosome
const LETHAL = 0x11111111;       // every fourth place kills when both copies are harmful
const LETHALS = CHROMOSOMES * 8, MILDS = CHROMOSOMES * 24;
const MILD = 0.1;                // the others cost a tenth of survival each
const MUTATIONS = 0.1;           // new harmful copies per newborn

export class Rng { // sfc32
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
  u() { return (this.u32() + 0.5) / 4294967296; }
  int(n) { return Math.floor(this.u() * n); }
}

// e^-x from its series; x is small here.
function expMinus(x) {
  let a = 1;
  for (let n = 40; n > 0; n--) a = 1 + a * x / n;
  return 1 / a;
}
function poisson(rng, p0) { // p0 = e^-mean
  let n = 0;
  for (let p = rng.u(); p > p0; p *= rng.u()) n++;
  return n;
}
function bits(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
const KEEP = [1]; // chance to survive with n mild places where both copies are harmful
for (let n = 1; n <= MILDS; n++) KEEP.push(KEEP[n - 1] * (1 - MILD));

// Half of a parent's chromosomes, with one crossover in each.
function gamete(rng, from, parent, to, at) {
  let pool = 0;
  for (let c = 0; c < CHROMOSOMES; c++) {
    if (c % 5 === 0) pool = rng.u32();
    const mask = (-1 << (pool & 31)) ^ -((pool >>> 5) & 1);
    pool >>>= 6;
    to[at + c] = (from[parent + c] & mask) | (from[parent + CHROMOSOMES + c] & ~mask);
  }
}
// How many mild places have two harmful copies, or -1 if a lethal one has.
function harm(genes, at) {
  let n = 0;
  for (let c = 0; c < CHROMOSOMES; c++) {
    const both = genes[at + c] & genes[at + CHROMOSOMES + c];
    if (both & LETHAL) return -1;
    if (both) n += bits(both);
  }
  return n;
}

// One population. Returns the generation in which it died out (0 = it lasted), and fills `trace` with its size over
// time. `until` stops the same run early.
export function simulate({ founders, young, load, room = ROOM, generations = GENERATIONS, seed }, trace = null, until = generations) {
  const rng = new Rng(`${VERSION}/${founders}/${young}/${load}/${room}/${generations}/${seed}`);
  const C = CHROMOSOMES, W = 2 * C;
  // Half of the load is in lethal places and half in mild ones.
  const lethal = load / 2 / LETHALS, mild = load / 2 / MILD / MILDS;
  // An unrelated pair's young can still get two harmful copies; `young` already counts that loss.
  let usual = 1;
  for (let i = 0; i < LETHALS; i++) usual *= 1 - lethal * lethal / 4;
  for (let i = 0; i < MILDS; i++) usual *= 1 - MILD * mild * mild / 4;
  const births = expMinus(young / usual), mutate = expMinus(MUTATIONS);
  let now = new Int32Array(room * W), next = new Int32Array(room * W);
  let males = [], females = [];
  for (let i = 0; i < founders; i++) { // unrelated and not inbred: at most one harmful copy in a place
    (i % 2 ? males : females).push(i);
    for (let c = 0; c < C; c++) for (let b = 0; b < 32; b++) {
      if (rng.u() < ((LETHAL >>> b) & 1 ? lethal : mild)) now[i * W + c + (rng.u32() >>> 31) * C] |= 1 << b;
    }
  }
  const shuffle = (list) => { for (let i = list.length - 1; i > 0; i--) { const j = rng.int(i + 1), t = list[i]; list[i] = list[j]; list[j] = t; } };
  trace?.push({ size: founders, pairs: 0 });
  for (let g = 1; g <= until; g++) {
    shuffle(males); shuffle(females); // new pairs in every generation
    const pairs = males.length < females.length ? males.length : females.length;
    const sons = [], daughters = [];
    let size = 0, born = 0;
    for (let p = 0; p < pairs; p++) born += poisson(rng, births);
    // Newborns come one by one, each from a random pair, until the habitat is full. This is the same
    // as raising all of them and giving every survivor the same chance of a place, only faster.
    for (; born > 0 && size < room; born--) {
      const p = rng.int(pairs);
      const at = size * W;
      gamete(rng, now, males[p] * W, next, at); gamete(rng, now, females[p] * W, next, at + C);
      for (let m = poisson(rng, mutate); m > 0; m--) next[at + rng.int(W)] |= 1 << (rng.u32() >>> 27);
      const n = harm(next, at);
      if (n === 0 || (n > 0 && rng.u() < KEEP[n])) size++;
    }
    for (let i = 0; i < size; i++) (rng.u32() >>> 31 ? sons : daughters).push(i);
    [now, next, males, females] = [next, now, sons, daughters];
    trace?.push({ size, pairs }); // the pairs are the parents of these
    if (!sons.length || !daughters.length) return g;
  }
  return 0;
}

// The cells of the published map, in the order of map.json.
export const CELLS = LOADS.flatMap((load) => YOUNG.flatMap((young) => FOUNDERS.map((founders) => ({ load, young, founders }))));
