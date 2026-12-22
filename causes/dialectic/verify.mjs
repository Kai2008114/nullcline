// Verifier for formal arguments and for what two of them disagree on. See README.md.
//
//   node causes/dialectic/verify.mjs --topic T.json --entry E.json [--parent C.json]
//   node causes/dialectic/verify.mjs --topic T.json --pro P.json --con Q.json [--parent C.json]
//   add --smt2 to print the same questions as an SMT-LIB script for Z3 or cvc5
//
// It never says which side is right. It checks that premises are consistent, that they
// imply the claim, and which smallest sets of premises cannot all be true together.
// Exit code: 0 valid entry or finished comparison, 1 rejected, 2 usage.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Rejected, canonicalJson, sha256 } from "../hutter/verify.mjs";
import {
  Theory, isLower, isPrivate, isUpper, negate, newBudget, parseFormula, predicatesOf, print, rename,
} from "./logic.mjs";

export { Rejected };
export const VERIFIER_VERSION = "dialectic/1";
export const MAX_ENTRY_BYTES = 64 * 1024;
export const MIN_AXIOMS = 2;
export const MAX_AXIOMS = 8;
export const MAX_NEW_PREDICATES = 6;
export const MAX_ARITY = 4;
export const MAX_DEPTH = 16;
const MAX_PLAIN = 400;
const MAX_LISTED_CORES = 32;

const HASH = /^[0-9a-f]{64}$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isPlain = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_PLAIN
  && !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(v);
const hasOnly = (o, required, optional = []) => required.every((k) => Object.hasOwn(o, k))
  && Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
const hashOf = (value) => sha256(canonicalJson(value));
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- topics, which the project writes: a mistake in one is an error, not a rejection
function predicate(def, sorts) {
  return isObject(def) && hasOnly(def, ["args", "plain"]) && Array.isArray(def.args)
    && def.args.length <= MAX_ARITY && def.args.every((s) => sorts.has(s)) && isPlain(def.plain);
}

export function readTopic(topic) {
  const need = (ok, what) => { if (!ok) throw new TypeError(`invalid topic file: ${what}`); };
  need(isObject(topic) && hasOnly(topic, ["id", "title", "question", "sorts", "constants", "predicates", "claims"],
    ["notes"]), "fields");
  need(typeof topic.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(topic.id), "id");
  need(isPlain(topic.title) && isPlain(topic.question) && (topic.notes === undefined || isPlain(topic.notes)), "text");
  need([topic.sorts, topic.constants, topic.predicates, topic.claims].every(isObject), "signature");
  need(Object.entries(topic.sorts).every(([k, v]) => isUpper(k) && isPlain(v)), "sorts");
  const sorts = new Set(Object.keys(topic.sorts));
  need(Object.entries(topic.constants).every(([k, v]) => isLower(k) && !/^x\d+$/.test(k) && isObject(v)
    && hasOnly(v, ["sort", "plain"]) && sorts.has(v.sort) && isPlain(v.plain)), "constants");
  need(Object.entries(topic.predicates).every(([k, v]) => isUpper(k) && !sorts.has(k) && predicate(v, sorts)), "predicates");
  const signature = {
    sorts,
    constants: new Map(Object.entries(topic.constants).map(([k, v]) => [k, v.sort])),
    predicates: new Map(Object.entries(topic.predicates).map(([k, v]) => [k, v.args])),
  };
  need(hasOnly(topic.claims, ["pro", "con"]), "claims");
  const claims = {};
  for (const side of ["pro", "con"]) {
    const c = topic.claims[side];
    need(isObject(c) && hasOnly(c, ["formula", "plain"]) && isPlain(c.plain), `claim of ${side}`);
    try {
      claims[side] = parseFormula(c.formula, signature);
      const theory = new Theory(signature, [claims[side], negate(claims[side])], newBudget());
      need(theory.consistent([0]) && theory.consistent([1]), `claim of ${side} is not open`);
    } catch (err) {
      if (err instanceof Rejected) need(false, `claim of ${side}: ${err.code}`);
      throw err;
    }
  }
  return { id: topic.id, sha256: hashOf(topic), signature, claims };
}

// ---- collisions
// What the id of a collision covers. Wording, names of premises and the two entries
// are left out: the same clash found twice is one task.
const identityOf = (c) => ({
  verifier_version: c.verifier_version,
  topic_id: c.topic_id,
  topic_sha256: c.topic_sha256,
  depth: c.depth,
  parent_collision_id: c.parent_collision_id,
  contested_path: c.contested_path,
  predicates: c.predicates,
  core: c.core.map(({ id, formula, sides }) => ({ id, formula, sides })),
});

// Reads a collision this verifier wrote. Its hash and its clash are checked again; that
// it came from two accepted entries is for whoever stores collisions to know.
function readParent(topic, parent, budget) {
  const bad = () => new Rejected("bad_parent");
  if (!isObject(parent) || parent.relation !== "collision" || parent.verifier_version !== VERIFIER_VERSION) throw bad();
  if (parent.topic_id !== topic.id || parent.topic_sha256 !== topic.sha256) throw bad();
  if (!Number.isSafeInteger(parent.depth) || parent.depth < 1 || parent.depth > MAX_DEPTH) throw bad();
  if (!(parent.depth === 1 ? parent.parent_collision_id === null : HASH.test(parent.parent_collision_id))) throw bad();
  if (!isObject(parent.predicates) || !Object.entries(parent.predicates)
    .every(([k, v]) => isPrivate(k) && predicate(v, topic.signature.sorts))) throw bad();
  if (!Array.isArray(parent.contested_path) || parent.contested_path.length !== parent.depth - 1) throw bad();
  if (!Array.isArray(parent.core) || parent.core.length < 2 || parent.core.length > 2 * MAX_AXIOMS) throw bad();
  if (!parent.core.every((k, i) => isObject(k) && k.id === `k${i + 1}` && typeof k.formula === "string"
    && ["pro", "con", "pro,con"].includes(String(k.sides)))) throw bad();
  if (parent.collision_hash !== hashOf(identityOf(parent))) throw bad();
  const signature = extend(topic.signature, parent.predicates);
  const core = parent.core.map((k) => parseFormula(k.formula, signature));
  const path = parent.contested_path.map((f) => parseFormula(f, signature));
  const theory = new Theory(signature, core, budget);
  const all = core.map((_, i) => i);
  if (theory.consistent(all) || !all.every((i) => theory.consistent(all.filter((j) => j !== i)))) throw bad();
  return { id: parent.collision_hash, depth: parent.depth, predicates: parent.predicates, signature, core, path };
}

const extend = (signature, predicates) => ({
  ...signature,
  predicates: new Map([...signature.predicates, ...Object.entries(predicates).map(([k, v]) => [k, v.args])]),
});

// ---- entries
function readEntry(bytes) {
  if (bytes.length > MAX_ENTRY_BYTES) throw new Rejected("too_large");
  let e;
  try {
    e = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Rejected("bad_json");
  }
  const ok = isObject(e)
    && hasOnly(e, ["topic_id", "side", "axioms", "claim"], ["parent_collision_id", "contested_axiom", "predicates"])
    && typeof e.topic_id === "string" && typeof e.claim === "string"
    && Array.isArray(e.axioms) && e.axioms.every((a) => isObject(a) && hasOnly(a, ["name", "formula", "plain"])
      && typeof a.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(a.name) && isPlain(a.plain))
    && (e.predicates === undefined || isObject(e.predicates));
  if (!ok) throw new Rejected("bad_shape");
  if (!["pro", "con", "synthesis"].includes(e.side)) throw new Rejected("bad_side");
  if (e.axioms.length < MIN_AXIOMS && e.side !== "synthesis") throw new Rejected("too_few_axioms");
  if (e.axioms.length < 1) throw new Rejected("too_few_axioms");
  if (e.axioms.length > MAX_AXIOMS) throw new Rejected("too_many_axioms");
  if (new Set(e.axioms.map((a) => a.name)).size !== e.axioms.length) throw new Rejected("duplicate_name");
  return e;
}

function checkEntry(topic, bytes, parentRecord, budget) {
  const e = readEntry(bytes);
  if (e.topic_id !== topic.id) throw new Rejected("wrong_topic");
  const deeper = e.parent_collision_id !== undefined;
  if (deeper !== (e.contested_axiom !== undefined)) throw new Rejected("bad_shape");
  if (e.side === "synthesis" && !deeper) throw new Rejected("synthesis_needs_parent");
  if (deeper !== (parentRecord !== undefined)) throw new Rejected(deeper ? "parent_missing" : "parent_not_named");
  const parent = deeper ? readParent(topic, parentRecord, budget) : null;
  if (parent && parent.id !== e.parent_collision_id) throw new Rejected("wrong_parent");
  if (parent && parent.depth >= MAX_DEPTH) throw new Rejected("too_deep");
  const at = parent ? parent.core.findIndex((_, i) => e.contested_axiom === `k${i + 1}`) : -1;
  if (parent && at < 0) throw new Rejected("unknown_contested_axiom");

  const known = parent ? parent.signature : topic.signature;
  const own = Object.entries(e.predicates ?? {});
  if (own.length > MAX_NEW_PREDICATES) throw new Rejected("too_many_predicates");
  for (const [name, def] of own) {
    if (!isUpper(name) || known.predicates.has(name) || known.sorts.has(name) || !predicate(def, known.sorts)) {
      throw new Rejected("bad_predicate");
    }
  }
  const signature = extend(known, Object.fromEntries(own));
  const axioms = e.axioms.map((a) => parseFormula(a.formula, signature));
  const claim = parseFormula(e.claim, signature);
  const used = axioms.reduce((set, f) => predicatesOf(f, set), new Set());
  if (own.some(([name]) => !used.has(name))) throw new Rejected("unused_predicate");
  const text = axioms.map((f) => print(f));
  if (new Set(text).size !== text.length) throw new Rejected("duplicate_axiom");

  // The claim is fixed, so nobody can prove something easier and call it the answer.
  const contested = parent && parent.core[at];
  const expected = e.side === "synthesis" ? null
    : !parent ? topic.claims[e.side] : e.side === "pro" ? contested : negate(contested);
  if (expected && print(claim) !== print(expected)) throw new Rejected("wrong_claim");
  if (text.includes(print(claim))) throw new Rejected("claim_is_axiom");

  // A synthesis puts something weaker in place of the contested axiom, and argues from
  // that and from the rest of the clash.
  const rest = e.side === "synthesis" ? parent.core.filter((_, i) => i !== at) : [];
  const n = axioms.length;
  const premises = [...axioms, ...rest];
  const path = parent ? [...parent.path, contested] : [];
  const theory = new Theory(signature, [
    ...premises, negate(claim), ...axioms.map(negate), ...path, ...path.map(negate)], budget);
  const everything = premises.map((_, i) => i);
  const denial = premises.length;
  const denied = (i) => denial + 1 + i;
  const pathAt = denial + 1 + n;

  if (!theory.consistent(everything)) throw new Rejected("contradictory_axioms");
  for (let i = 0; i < n; i++) if (!theory.consistent([denied(i)])) throw new Rejected("tautological_axiom");
  if (!theory.consistent([denial])) throw new Rejected("tautological_claim");
  const counterexample = theory.model([...everything, denial]);
  if (counterexample) {
    const err = new Rejected("claim_not_implied");
    err.counterexample = counterexample;
    throw err;
  }
  if (everything.some((i) => !theory.consistent([i, denial]))) throw new Rejected("claim_restated");
  for (let i = 0; i < n; i++) {
    if (!theory.consistent([...everything.filter((j) => j !== i), denial])) throw new Rejected("unused_axiom");
  }
  if (e.side === "synthesis") {
    const contestedAt = pathAt + path.length - 1;
    for (let i = 0; i < n; i++) if (theory.consistent([contestedAt, denied(i)])) throw new Rejected("not_weaker");
  } else {
    // Nor may a premise be, in other words, a sentence already argued about above.
    for (let i = 0; i < n; i++) {
      for (let p = 0; p < path.length; p++) {
        const yes = pathAt + p;
        const no = pathAt + path.length + p;
        const same = !theory.consistent([i, no]) && !theory.consistent([denied(i), yes]);
        const opposite = !theory.consistent([i, yes]) && !theory.consistent([denied(i), no]);
        if (same || opposite) throw new Rejected("circular_axiom");
      }
    }
  }

  const hash = hashOf({
    verifier_version: VERIFIER_VERSION,
    topic_sha256: topic.sha256,
    parent_collision_id: parent?.id ?? null,
    contested_axiom: e.contested_axiom ?? null,
    side: e.side,
    predicates: e.predicates ?? {},
    axioms: [...text].sort(),
    claim: print(claim),
  });
  return { entry: e, hash, parent, contested, own, signature, axioms, claim, premises };
}

const report = (topic, c) => ({
  verdict: "valid",
  topic_id: topic.id,
  topic_sha256: topic.sha256,
  side: c.entry.side,
  depth: (c.parent?.depth ?? 0) + 1,
  axioms: c.axioms.length,
  entry_hash: c.hash,
  verifier_version: VERIFIER_VERSION,
});

export function verifyEntry(topicFile, bytes, parent) {
  const topic = readTopic(topicFile);
  return report(topic, checkEntry(topic, bytes, parent, newBudget()));
}

// ---- comparing two entries
// Both arguments, over one signature: a predicate that an entry brought along gets a
// name of its own, so two entries cannot clash, or agree, by a coincidence of names.
function join(topic, pro, con) {
  if (pro.entry.side !== "pro" || con.entry.side !== "con") throw new Rejected("needs_pro_and_con");
  if (pro.entry.contested_axiom !== con.entry.contested_axiom) throw new Rejected("different_questions");
  const predicates = { ...(pro.parent?.predicates ?? {}) };
  const merged = new Map(); // text -> { formula, from: { side: axiom } }
  for (const c of [pro, con]) {
    const names = new Map(c.own.map(([name]) => [name, `${name}@${c.hash.slice(0, 12)}`]));
    for (const [name, def] of c.own) predicates[names.get(name)] = def;
    c.axioms.forEach((f, i) => {
      const formula = rename(f, names);
      const text = print(formula);
      if (!merged.has(text)) merged.set(text, { text, formula, from: {} });
      merged.get(text).from[c.entry.side] = c.entry.axioms[i];
    });
  }
  const items = [...merged.values()].sort((a, b) => compare(a.text, b.text));
  return { predicates, items, signature: extend(topic.signature, predicates) };
}

export function collide(topicFile, proBytes, conBytes, parentRecord) {
  const topic = readTopic(topicFile);
  const budget = newBudget();
  const pro = checkEntry(topic, proBytes, parentRecord, budget);
  const con = checkEntry(topic, conBytes, parentRecord, budget);
  const { predicates, items, signature } = join(topic, pro, con);
  const theory = new Theory(signature, items.map((x) => x.formula), budget);
  const common = {
    verifier_version: VERIFIER_VERSION,
    topic_id: topic.id,
    topic_sha256: topic.sha256,
    depth: (pro.parent?.depth ?? 0) + 1,
    parent_collision_id: pro.parent?.id ?? null,
    entries: { pro: pro.hash, con: con.hash },
  };
  const shared = items.filter((x) => x.from.pro && x.from.con).map((x) => x.text);
  const model = theory.model(items.map((_, i) => i));
  if (model) return { relation: "compatible", ...common, shared_axioms: shared, both_hold_when: model };

  // All smallest clashes are found; the one with the fewest premises is the main one,
  // and the first in alphabetical order among equals.
  const cores = theory.minimalCores(items.length)
    .map((core) => core.sort((a, b) => a - b))
    .sort((a, b) => a.length - b.length || a.reduce((r, x, i) => r || x - b[i], 0));
  const core = cores[0].map((i, k) => {
    const { text, from } = items[i];
    return { id: `k${k + 1}`, formula: text, sides: Object.keys(from), stated_as: from };
  });
  const path = pro.parent ? [...pro.parent.path, pro.contested] : [];
  const needed = [...cores[0].map((i) => items[i].formula), ...path]
    .reduce((set, f) => predicatesOf(f, set), new Set());
  const collision = {
    relation: "collision",
    ...common,
    contested_path: path.map((f) => print(f)),
    predicates: Object.fromEntries(Object.entries(predicates).filter(([name]) => needed.has(name))),
    core,
    shared_axioms: shared,
    core_count: cores.length,
    cores: cores.slice(0, MAX_LISTED_CORES).map((c) => c.map((i) => Object.entries(items[i].from)
      .map(([side, a]) => `${side}.${a.name}`).join("="))),
  };
  collision.collision_hash = hashOf(identityOf(collision));
  collision.next_tasks = collision.depth >= MAX_DEPTH ? [] : core.map(({ id, formula }) => ({
    topic_id: topic.id,
    parent_collision_id: collision.collision_hash,
    contested_axiom: id,
    pro_claim: formula,
    con_claim: print(negate(parseFormula(formula, signature))),
  }));
  return collision;
}

// ---- the same questions for another solver
function declarations(signature) {
  return ["(set-logic UF)",
    ...[...signature.sorts].map((s) => `(declare-sort ${s} 0)`),
    ...[...signature.constants].map(([c, s]) => `(declare-const ${c} ${s})`),
    ...[...signature.predicates].map(([p, args]) => `(declare-fun ${p} (${args.join(" ")}) Bool)`)];
}
const question = (formulas, expected) => ["(push 1)", ...formulas.map((f) => `(assert ${print(f)})`),
  `(set-info :status ${expected})`, "(check-sat)", "(pop 1)"];

export function entrySmt2(topicFile, bytes, parentRecord) {
  const topic = readTopic(topicFile);
  const c = checkEntry(topic, bytes, parentRecord, newBudget());
  return [...declarations(c.signature),
    "; the premises are consistent", ...question(c.premises, "sat"),
    "; they imply the claim", ...question([...c.premises, negate(c.claim)], "unsat"), ""].join("\n");
}

export function collisionSmt2(topicFile, proBytes, conBytes, parentRecord) {
  const result = collide(topicFile, proBytes, conBytes, parentRecord);
  const topic = readTopic(topicFile);
  const budget = newBudget();
  const { items, signature } = join(topic, checkEntry(topic, proBytes, parentRecord, budget),
    checkEntry(topic, conBytes, parentRecord, budget));
  const out = [...declarations(signature), "; all premises of both sides",
    ...question(items.map((x) => x.formula), result.relation === "collision" ? "unsat" : "sat")];
  if (result.relation === "collision") {
    const core = result.core.map((k) => parseFormula(k.formula, signature));
    out.push(`; the clash ${result.collision_hash}`, ...question(core, "unsat"));
    core.forEach((_, i) => out.push(`; without k${i + 1} it is gone`, ...question(core.filter((_, j) => j !== i), "sat")));
  }
  return [...out, ""].join("\n");
}

function main() {
  let v;
  let read;
  let topic;
  let parent;
  try {
    const string = { type: "string" };
    ({ values: v } = parseArgs({ options: {
      topic: string, entry: string, pro: string, con: string, parent: string, smt2: { type: "boolean" } } }));
    if (!v.topic || !(v.entry ? !v.pro && !v.con : v.pro && v.con)) {
      throw new TypeError("usage: verify.mjs --topic T.json (--entry E.json | --pro P.json --con Q.json) [--parent C.json] [--smt2]");
    }
    topic = JSON.parse(readFileSync(v.topic, "utf8"));
    readTopic(topic);
    if (v.parent) parent = JSON.parse(readFileSync(v.parent, "utf8"));
    read = (v.entry ? [v.entry] : [v.pro, v.con]).map((file) => readFileSync(file));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  try {
    const run = v.entry ? (v.smt2 ? entrySmt2 : verifyEntry) : (v.smt2 ? collisionSmt2 : collide);
    const out = run(topic, ...read, parent);
    if (v.smt2) process.stdout.write(out);
    else console.log(JSON.stringify(out, null, 2));
    return 0;
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    console.log(JSON.stringify({ verdict: "rejected", reason: err.code, counterexample: err.counterexample }));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
