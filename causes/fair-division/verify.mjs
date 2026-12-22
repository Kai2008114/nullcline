// Verifier for unfair instances of fair division. See README.md in this folder.
//
//   node causes/fair-division/verify.mjs --task causes/fair-division/tasks/ID.json --instance i.json
//   node causes/fair-division/verify.mjs --items goods|chores --instance i.json     (measure only)
//
// An instance says what every thing is worth to every person. The score is the best that
// any way of handing the things out can do for the person who fares worst, as a fraction of
// that person's fair share. It is exact: all ways are covered, with integers and without
// sampling. Exit code: 0 improves or reaches, 1 rejected or no gain, 2 usage.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Rejected, canonicalJson, sha256 } from "../hutter/verify.mjs";

export { Rejected };
export const VERIFIER_VERSION = "fair-division/1";
export const ITEMS = ["goods", "chores"];
export const MIN_PEOPLE = 3; // two people can always both get their fair share
export const MAX_PEOPLE = 6;
export const MAX_THINGS = 18;
export const MAX_TOTAL = 2 ** 26; // of one person's values, so that products of two stay exact
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_WORK = 4e9; // splits looked at: 3^things for each table of splits
export const MIN_GAIN = [1, 10_000]; // an improvement is at least this much of a fair share

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };

export function checkTask(task) {
  const ok = isObject(task) && Object.keys(task).length === 5
    && typeof task.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id)
    && Number.isSafeInteger(task.people) && task.people >= MIN_PEOPLE && task.people <= MAX_PEOPLE
    && ITEMS.includes(task.items)
    && Array.isArray(task.baseline) && task.baseline.length === 2
    && task.baseline.every((x) => Number.isSafeInteger(x) && x > 0 && x <= MAX_TOTAL)
    && gcd(...task.baseline) === 1
    && (task.items === "goods" ? task.baseline[0] <= task.baseline[1] : task.baseline[0] >= task.baseline[1])
    && typeof task.source === "string" && /^https:\/\/[\x21-\x7e]{1,300}$/.test(task.source);
  if (!ok) throw new TypeError("invalid task file");
}

function parse(bytes) {
  if (bytes.length > MAX_FILE_BYTES) throw new Rejected("too_large");
  let file;
  try {
    file = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Rejected("bad_json");
  }
  if (!isObject(file) || Object.keys(file).join() !== "values" || !Array.isArray(file.values)) throw new Rejected("bad_shape");
  const { values } = file;
  if (values.length < MIN_PEOPLE || values.length > MAX_PEOPLE) throw new Rejected("bad_people");
  if (!values.every((row) => Array.isArray(row) && row.length === values[0].length)) throw new Rejected("bad_shape");
  if (values[0].length < 1 || values[0].length > MAX_THINGS) throw new Rejected("bad_things");
  if (!values.flat().every((x) => Number.isSafeInteger(x) && x >= 0)) throw new Rejected("bad_value");
  if (values.some((row) => row.reduce((a, b) => a + b, 0) > MAX_TOTAL)) throw new Rejected("value_too_large");
  return values;
}

// ---- tables over all sets of things, a set being a bit mask
// A table holds, for every set, the best worst-off score when some people share that set.
// Two tables combine by trying every split of every set, 3^things in all.
function sums(row) {
  const table = new Int32Array(2 ** row.length);
  for (let set = 1; set < table.length; set++) {
    const low = 31 - Math.clz32(set & -set);
    table[set] = table[set & (set - 1)] + row[low];
  }
  return table;
}

function combine(a, b) {
  const out = new Int32Array(a.length);
  for (let set = 0; set < out.length; set++) {
    let best = Math.min(a[0], b[set]);
    for (let part = set; part > 0; part = (part - 1) & set) {
      const x = a[part];
      if (x > best) {
        const y = b[set ^ part];
        const worse = x < y ? x : y;
        if (worse > best) best = worse;
      }
    }
    out[set] = best;
  }
  return out;
}

// The split of `set` that combine() found the best value for, and that value.
function bestSplit(a, b, set) {
  let best = [Math.min(a[0], b[set]), 0];
  for (let part = set; part > 0; part = (part - 1) & set) {
    const worse = Math.min(a[part], b[set ^ part]);
    if (worse > best[0]) best = [worse, part];
  }
  return best;
}

// People are joined two by two, so that the last step needs one set only, the full one.
// `tables` has one table per person. Returns the best score and who gets what.
function share(tables) {
  const full = tables[0].length - 1;
  const cache = new Map();
  const kinds = tables.map((t) => tables.indexOf(t));
  const join = (from, to) => {
    if (to - from === 1) return { table: tables[from], from };
    const key = kinds.slice(from, to).join();
    const middle = from + ((to - from) >> 1);
    const [left, right] = [join(from, middle), join(middle, to)];
    if (!cache.has(key)) cache.set(key, combine(left.table, right.table));
    return { table: cache.get(key), from, left, right };
  };
  const middle = tables.length >> 1;
  const [left, right] = [join(0, middle), join(middle, tables.length)];
  const [best, part] = bestSplit(left.table, right.table, full);
  const parts = [];
  const unfold = (node, set) => {
    if (!node.left) { parts[node.from] = set; return; }
    const mine = bestSplit(node.left.table, node.right.table, set)[1];
    unfold(node.left, mine);
    unfold(node.right, set ^ mine);
  };
  unfold(left, part);
  unfold(right, full ^ part);
  return { best, parts };
}

// How many tables share() builds for these people; equal rows are one kind of person.
function tablesBuilt(kinds) {
  const seen = new Set();
  const join = (from, to) => {
    if (to - from === 1) return;
    const middle = from + ((to - from) >> 1);
    seen.add(kinds.slice(from, to).join());
    join(from, middle);
    join(middle, to);
  };
  join(0, kinds.length >> 1);
  join(kinds.length >> 1, kinds.length);
  return seen.size;
}

const things = (set) => Array.from({ length: MAX_THINGS }, (_, i) => i).filter((i) => set & (1 << i));

// Costs are handled as negative values: then "best for the worst off" means the same.
export function measure(values, items) {
  if (!ITEMS.includes(items)) throw new TypeError("items must be goods or chores");
  const people = values.length;
  const rows = [...new Set(values.map((row) => row.join()))];
  const kinds = values.map((row) => rows.indexOf(row.join()));
  // Equal people next to each other, so that their tables can be shared.
  const order = kinds.map((_, i) => i).sort((a, b) => kinds[a] - kinds[b] || a - b);
  const sorted = order.map((i) => kinds[i]);
  const work = 3 ** values[0].length
    * (rows.length * tablesBuilt(sorted.map(() => 0)) + tablesBuilt(sorted));
  if (work > MAX_WORK) throw new Rejected("too_much_work");

  const sign = items === "goods" ? 1 : -1;
  const worth = rows.map((_, k) => sums(values[kinds.indexOf(k)].map((x) => sign * x)));
  const shares = worth.map((table) => {
    const { best, parts } = share(Array(people).fill(table));
    if (best === 0) throw new Rejected("zero_share"); // no fraction of it can be formed
    return { size: Math.abs(best), parts };
  });

  // Fractions of different people's shares are compared exactly, then replaced by their
  // place in the order, which is what the tables hold.
  const seen = new Map();
  worth.forEach((table, k) => {
    const g = shares[k].size;
    for (const x of new Set(table)) {
      const d = gcd(Math.abs(x), g);
      seen.set(`${x / d}/${g / d}`, [x / d, g / d]);
    }
  });
  const fractions = [...seen.values()].sort(([a, b], [c, d]) => a * d - c * b);
  const place = new Map(fractions.map(([a, b], i) => [`${a}/${b}`, i]));
  const placed = worth.map((table, k) => {
    const g = shares[k].size;
    const memo = new Map();
    return table.map((x) => {
      if (!memo.has(x)) { const d = gcd(Math.abs(x), g); memo.set(x, place.get(`${x / d}/${g / d}`)); }
      return memo.get(x);
    });
  });
  const { best, parts } = share(sorted.map((k) => placed[k]));
  const [a, b] = fractions[best];
  const handedOut = [];
  order.forEach((person, i) => { handedOut[person] = things(parts[i]); });
  return {
    result: { items, people, things: values[0].length, shares: kinds.map((k) => shares[k].size), score: [Math.abs(a), b] },
    // One best way, and for every person a division into equal claims that shows the share.
    // Ties are possible, so neither is part of the hashed result.
    best_division: handedOut,
    share_divisions: kinds.map((k) => shares[k].parts.map(things)),
  };
}

// Below the baseline for goods, above it for chores, by at least MIN_GAIN.
export function verdictOf(task, [a, b]) {
  const [c, d] = task.baseline.map(BigInt);
  const [p, q] = MIN_GAIN.map(BigInt);
  const [x, y] = [BigInt(a), BigInt(b)];
  const gain = task.items === "goods" ? c * y - x * d : x * d - c * y; // over d * y
  if (task.id.startsWith("warmup-")) return gain >= 0n ? "reached" : "no_gain";
  return gain * q >= p * d * y ? "improves" : "no_gain";
}

export function verify(task, bytes) {
  checkTask(task);
  const values = parse(bytes);
  if (values.length !== task.people) throw new Rejected("wrong_people");
  const { result: measured, ...shown } = measure(values, task.items);
  const result = {
    ...measured,
    instance_bytes: bytes.length,
    instance_sha256: sha256(bytes),
    task_id: task.id,
    task_sha256: sha256(canonicalJson(task)),
    verifier_version: VERIFIER_VERSION,
  };
  const resultJson = canonicalJson(result);
  return { result, result_json: resultJson, state_hash: sha256(resultJson), verdict: verdictOf(task, result.score), ...shown };
}

function main() {
  let v;
  let task;
  let bytes;
  try {
    const string = { type: "string" };
    ({ values: v } = parseArgs({ options: { task: string, instance: string, items: string } }));
    if (!v.instance || !v.task === !v.items || (v.items && !ITEMS.includes(v.items))) {
      throw new TypeError("usage: verify.mjs --task task.json --instance i.json | --items goods|chores --instance i.json");
    }
    if (v.task) checkTask(task = JSON.parse(readFileSync(v.task, "utf8")));
    if (statSync(v.instance).size > MAX_FILE_BYTES) {
      console.log(JSON.stringify({ verdict: "rejected", reason: "too_large" }));
      return 1;
    }
    bytes = readFileSync(v.instance);
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  try {
    if (v.items) {
      const { result, ...shown } = measure(parse(bytes), v.items);
      console.log(JSON.stringify({ verdict: "valid", result, ...shown }));
      return 0;
    }
    const { result_json: _, ...out } = verify(task, bytes);
    console.log(JSON.stringify(out));
    return out.verdict === "no_gain" ? 1 : 0;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code }));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
