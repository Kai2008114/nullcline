// node --test tests/test_dialectic_verify.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_AXIOMS, MAX_ENTRY_BYTES, Rejected, collide, collisionSmt2, entrySmt2, readTopic, verifyEntry }
  from "../causes/dialectic/verify.mjs";
import { Theory, negate, newBudget, parseFormula, print } from "../causes/dialectic/logic.mjs";

const DIR = fileURLToPath(new URL("../causes/dialectic/", import.meta.url));
const load = (path) => JSON.parse(readFileSync(DIR + path, "utf8"));
const bytes = (entry) => Buffer.from(JSON.stringify(entry));
const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof Rejected && e.code === code, code);
const TOPICS = ["problem-of-evil", "free-will-determinism", "newcomb-decision"];
const sample = (id, name) => load(`examples/${id}/${name}.json`);

// A small topic: does Goal hold, or not?
const topic = () => ({
  id: "fixture", title: "Fixture", question: "Goal?", sorts: { Thing: "a thing" },
  constants: { a: { sort: "Thing", plain: "a" } },
  predicates: {
    Goal: { args: [], plain: "goal" }, A: { args: [], plain: "a" }, B: { args: [], plain: "b" }, C: { args: [], plain: "c" },
    P: { args: ["Thing"], plain: "p" }, Q: { args: ["Thing"], plain: "q" }, R: { args: ["Thing", "Thing"], plain: "r" },
  },
  claims: { pro: { formula: "Goal", plain: "yes" }, con: { formula: "(not Goal)", plain: "no" } },
});
const entry = (side, formulas, over = {}) => ({
  topic_id: "fixture", side, axioms: formulas.map((formula, i) => ({ name: `X${i + 1}`, formula, plain: "text" })),
  claim: side === "pro" ? "Goal" : "(not Goal)", ...over,
});
const check = (e, parent) => verifyEntry(topic(), bytes(e), parent);
const clash = (p, q, parent) => collide(topic(), bytes(p), bytes(q), parent);
const signature = () => readTopic(topic()).signature;

test("accepts valid arguments on both sides", () => {
  assert.equal(check(entry("pro", ["A", "(=> A Goal)"])).verdict, "valid");
  assert.equal(check(entry("con", ["(P a)", "(forall ((x Thing)) (=> (P x) (not Goal)))"])).verdict, "valid");
});

test("rejects contradictory premises, which would prove anything", () => {
  rejects(() => check(entry("pro", ["A", "(not A)"])), "contradictory_axioms");
  rejects(() => check(entry("pro", ["(exists ((x Thing)) (P x))", "(forall ((y Thing)) (not (P y)))"])), "contradictory_axioms");
});

test("rejects a claim that does not follow, with a counterexample", () => {
  assert.throws(() => check(entry("pro", ["(P a)", "(=> (Q a) Goal)"])),
    (e) => e.code === "claim_not_implied" && e.counterexample.join() === "(P a)");
  rejects(() => check(entry("pro", ["(exists ((x Thing)) (P x))", "(=> (P a) Goal)"])), "claim_not_implied");
});

test("rejects the claim as a premise, also in disguise, and empty or idle premises", () => {
  rejects(() => check(entry("pro", ["Goal", "A"])), "claim_is_axiom");
  rejects(() => check(entry("pro", ["(not (not Goal))", "A"])), "claim_is_axiom");
  rejects(() => check(entry("pro", ["(and Goal Goal)", "A"])), "claim_is_axiom");
  rejects(() => check(entry("pro", ["(and A Goal)", "B"])), "claim_restated");
  rejects(() => check(entry("pro", ["(=> (not Goal) Goal)", "B"])), "claim_restated");
  rejects(() => check(entry("pro", ["(or A (not A))", "A", "(=> A Goal)"])), "tautological_axiom");
  rejects(() => check(entry("pro", ["A", "(=> A Goal)", "B"])), "unused_axiom");
  rejects(() => check(entry("pro", ["(and A B)", "(and B A)", "(=> A Goal)"])), "duplicate_axiom");
});

test("the claim is the topic's, not the entry's", () => {
  rejects(() => check(entry("pro", ["A", "(=> A B)"], { claim: "B" })), "wrong_claim");
  rejects(() => check(entry("pro", ["A", "(=> A (not Goal))"], { claim: "(not Goal)" })), "wrong_claim");
  rejects(() => check(entry("pro", ["A", "(=> A Goal)"], { topic_id: "other" })), "wrong_topic");
});

test("rejects files and formulas of the wrong form", () => {
  const good = entry("pro", ["A", "(=> A Goal)"]);
  rejects(() => verifyEntry(topic(), Buffer.from("{")), "bad_json");
  rejects(() => verifyEntry(topic(), Buffer.from([0x22, 0xff, 0x22])), "bad_json");
  rejects(() => verifyEntry(topic(), Buffer.alloc(MAX_ENTRY_BYTES + 1, 32)), "too_large");
  for (const e of [null, [], { ...good, extra: 1 }, { ...good, axioms: {} }, { ...good, claim: 1 },
    { ...good, axioms: [{ name: "X1", formula: "A" }] }, { ...good, contested_axiom: "k1" }]) rejects(() => check(e), "bad_shape");
  rejects(() => check({ ...good, side: "judge" }), "bad_side");
  rejects(() => check(entry("pro", ["A"])), "too_few_axioms");
  rejects(() => check(entry("pro", Array(MAX_AXIOMS + 1).fill("A"))), "too_many_axioms");
  rejects(() => check({ ...good, axioms: good.axioms.map((a) => ({ ...a, name: "X" })) }), "duplicate_name");
  for (const [formula, code] of [
    ["", "bad_formula"], ["(", "bad_formula"], ["(and A)", "bad_formula"], ["A B", "bad_formula"],
    ["(forall () A)", "bad_formula"], ["(not A B)", "bad_formula"], ["constructor", "unknown_symbol"], ["(P b)", "unknown_symbol"],
    ["(forall ((x Being)) (P x))", "unknown_symbol"], ["P", "wrong_arity"], ["(A)", "wrong_arity"], ["(P a a)", "wrong_arity"],
    ["(R a)", "wrong_arity"], ["(= a a)", "equality_not_supported"], ["(P Goal)", "unknown_symbol"],
    ["(forall ((x Thing)) (exists ((y Thing)) (R x y)))", "quantifier_alternation"],
    ["(forall ((x Thing)) (not (forall ((y Thing)) (R x y))))", "quantifier_alternation"],
    ["(= A (forall ((x Thing)) (P x)))", "quantifier_in_equivalence"],
    ["(not ".repeat(100) + "A" + ")".repeat(100), "formula_too_large"], [" ".repeat(3000), "bad_formula"],
  ]) rejects(() => check(entry("pro", [formula, "(=> A Goal)"])), code);
});

test("new predicates must be new, explained and used", () => {
  const e = (predicates, formulas) => entry("pro", formulas, { predicates });
  const def = { args: ["Thing"], plain: "new" };
  assert.equal(check(e({ New: def }, ["(New a)", "(=> (New a) Goal)"])).verdict, "valid");
  rejects(() => check(e({ P: def }, ["(P a)", "(=> (P a) Goal)"])), "bad_predicate");
  rejects(() => check(e({ new: def }, ["A", "(=> A Goal)"])), "bad_predicate");
  rejects(() => check(e({ New: { args: ["Thing"] } }, ["(New a)", "(=> (New a) Goal)"])), "bad_predicate");
  rejects(() => check(e({ New: def }, ["A", "(=> A Goal)"])), "unused_predicate");
});

test("finds the smallest clash, and all others", () => {
  const t = topic();
  t.claims = { pro: { formula: "(and A B)", plain: "both" }, con: { formula: "(and (not A) (not B))", plain: "neither" } };
  const p = entry("pro", ["(P a)", "(=> (P a) A)", "B"], { claim: t.claims.pro.formula });
  const q = entry("con", ["C", "(=> C (not A))", "(not B)"], { claim: t.claims.con.formula });
  const c = collide(t, bytes(p), bytes(q));
  assert.equal(c.relation, "collision");
  assert.equal(c.core_count, 2);
  assert.deepEqual(c.cores.map((core) => [...core].sort()), [["con.X3", "pro.X3"], ["con.X1", "con.X2", "pro.X1", "pro.X2"]]);
  assert.deepEqual(c.core.map((k) => [k.id, k.formula, k.sides]), [["k1", "(not B)", ["con"]], ["k2", "B", ["pro"]]]);
  assert.deepEqual(c.next_tasks.map((n) => [n.pro_claim, n.con_claim]), [["(not B)", "B"], ["B", "(not B)"]]);
});

test("a clash has one id, whatever the wording, order or names of premises", () => {
  const p = entry("pro", ["(forall ((x Thing)) (=> (P x) Goal))", "(and (P a) (Q a))"]);
  const q = entry("con", ["(P a)", "(=> (P a) (not Goal))"]);
  const first = clash(p, q);
  const other = structuredClone(p);
  other.axioms = [
    { name: "Z", formula: "(and (Q a)\n (P a) (P a))", plain: "other words" },
    { name: "Y", formula: "(forall ((thing Thing)) (=> (P thing) Goal))", plain: "more words" }];
  const second = clash(other, q);
  assert.equal(second.collision_hash, first.collision_hash);
  assert.equal(second.entries.pro, first.entries.pro);
  assert.notEqual(clash(entry("pro", ["A", "(=> A Goal)"]), q).collision_hash, first.collision_hash);
});

test("tells a verbal disagreement from a real one", () => {
  const t = load("topics/newcomb-decision.json");
  const [con, mild, strict] = ["con", "pro-compatible", "pro"].map((n) => bytes(sample(t.id, `depth1-${n}`)));
  const c = collide(t, mild, con);
  assert.equal(c.relation, "compatible");
  assert.ok(c.both_hold_when.includes("(Rational oneBox)") && c.both_hold_when.includes("(Rational twoBox)"));
  assert.equal(collide(t, strict, con).relation, "collision");
});

test("predicates that two entries bring along do not clash by name", () => {
  const t = topic();
  t.claims.con = { formula: "A", plain: "something else" };
  const def = { New: { args: [], plain: "one meaning" } };
  const p = entry("pro", ["New", "(=> New Goal)"], { predicates: def });
  const q = entry("con", ["(not New)", "(=> (not New) A)"], { predicates: def, claim: "A" });
  assert.equal(collide(t, bytes(p), bytes(q)).relation, "compatible");
});

test("a premise both sides use appears once", () => {
  const c = sample("free-will-determinism", "depth1-collision");
  assert.deepEqual(c.shared_axioms, ["(forall ((x0 Act)) (Determined x0))"]);
  assert.deepEqual(c.core.find((k) => k.formula === c.shared_axioms[0]).sides, ["pro", "con"]);
});

test("sides cannot be swapped or mixed", () => {
  const p = entry("pro", ["A", "(=> A Goal)"]);
  const q = entry("con", ["B", "(=> B (not Goal))"]);
  rejects(() => clash(q, p), "needs_pro_and_con");
  rejects(() => clash(p, p), "needs_pro_and_con");
});

test("the samples run from arguments to a clash to the next level, with the stored hashes", () => {
  assert.deepEqual(readdirSync(DIR + "topics").sort(), TOPICS.map((t) => `${t}.json`).sort());
  for (const id of TOPICS) {
    const t = load(`topics/${id}.json`);
    const run = (prefix, parent) => {
      const [pro, con] = ["pro", "con"].map((s) => bytes(sample(id, prefix + s)));
      assert.equal(verifyEntry(t, pro, parent).verdict, "valid");
      const c = collide(t, pro, con, parent);
      assert.deepEqual(c, sample(id, `${prefix}collision`), `${id} ${prefix}`);
      return c;
    };
    const first = run("depth1-");
    const second = run("depth2-", first);
    assert.equal(second.depth, 2);
    assert.equal(second.parent_collision_id, first.collision_hash);
    assert.ok(first.next_tasks.some((n) => n.contested_axiom === sample(id, "depth2-pro").contested_axiom));
  }
});

test("a deeper entry argues about one premise of a real clash", () => {
  const id = "problem-of-evil";
  const t = load(`topics/${id}.json`);
  const parent = sample(id, "depth1-collision");
  const e = sample(id, "depth2-pro");
  const at = (change, p = parent) => () => verifyEntry(t, bytes({ ...e, ...change }), p);
  assert.equal(at({})().depth, 2);
  rejects(() => verifyEntry(t, bytes(e)), "parent_missing");
  rejects(() => verifyEntry(t, bytes(sample(id, "depth1-pro")), parent), "parent_not_named");
  rejects(at({ parent_collision_id: "0".repeat(64) }), "wrong_parent");
  rejects(at({ contested_axiom: "k9" }), "unknown_contested_axiom");
  rejects(at({ contested_axiom: "k1" }), "wrong_claim");
  rejects(() => collide(t, bytes(e), bytes({ ...sample(id, "depth1-con") }), parent), "parent_not_named");
  // A record that was changed, with or without a new hash of its own.
  for (const change of [{ depth: 2 }, { core: parent.core.slice(1) }, { predicates: { "X@000000000000": { args: [], plain: "x" } } },
    { relation: "compatible" }, { topic_sha256: "0".repeat(64) }, { contested_path: ["A"] }, { core: null }]) {
    rejects(at({}, { ...parent, ...change }), "bad_parent");
  }
});

test("an argument may not go in circles through earlier levels", () => {
  const first = clash(entry("pro", ["A", "(=> A Goal)"]), entry("con", ["(P a)", "(=> (P a) (not Goal))"]));
  const id = first.core.find((k) => k.formula === "A").id;
  const base = { parent_collision_id: first.collision_hash, contested_axiom: id };
  const p = entry("pro", ["B", "(=> B A)"], { ...base, claim: "A" });
  const q = entry("con", ["C", "(=> C (not A))"], { ...base, claim: "(not A)" });
  const second = clash(p, q, first);
  const b = second.core.find((k) => k.formula === "B").id;
  const third = (formulas) => entry("pro", formulas,
    { parent_collision_id: second.collision_hash, contested_axiom: b, claim: "B" });
  assert.equal(check(third(["(Q a)", "(=> (Q a) B)"]), second).depth, 3);
  rejects(() => check(third(["A", "(=> A B)"]), second), "circular_axiom");
  rejects(() => check(third(["(=> (not A) A)", "(=> A B)"]), second), "circular_axiom");
});

test("a synthesis weakens the contested premise until the clash is gone", () => {
  const id = "problem-of-evil";
  const t = load(`topics/${id}.json`);
  const parent = sample(id, "depth1-collision");
  const s = sample(id, "depth2-synthesis");
  const at = (change) => () => verifyEntry(t, bytes({ ...s, ...change }), parent);
  assert.equal(at({})().side, "synthesis");
  const kept = parent.core.find((k) => k.id === s.contested_axiom).formula;
  const axiom = (formula) => [{ name: "S", formula, plain: "text" }];
  rejects(at({ axioms: axiom(kept), predicates: {}, claim: "(exists ((s Suffering)) (Occurs s))" }), "contradictory_axioms");
  rejects(at({ axioms: axiom("(forall ((s Suffering)) (=> (Accepted s) (Justified s)))") }), "not_weaker");
  rejects(() => verifyEntry(topic(), bytes(entry("synthesis", ["A", "(=> A Goal)"]))), "synthesis_needs_parent");
  rejects(() => collide(t, bytes(s), bytes(sample(id, "depth2-con")), parent), "needs_pro_and_con");
});

test("work is limited by counting, so a hard file is refused the same way everywhere", () => {
  // Nine pigeons in eight holes: easy to state, very long to refute by search.
  const t = topic();
  const holes = 8;
  t.sorts.Hole = "a hole";
  t.predicates.In = { args: ["Thing", "Hole"], plain: "in" };
  for (let i = 0; i < holes; i++) t.constants[`h${i}`] = { sort: "Hole", plain: "h" };
  for (let i = 0; i <= holes; i++) t.constants[`p${i}`] = { sort: "Thing", plain: "p" };
  const sig = readTopic(t).signature;
  const each = [...Array(holes).keys()];
  const sentences = [];
  for (let p = 0; p <= holes; p++) sentences.push(`(or ${each.map((h) => `(In p${p} h${h})`).join(" ")})`);
  for (let p = 0; p <= holes; p++) for (let q = 0; q < p; q++) {
    sentences.push(`(forall ((h Hole)) (not (and (In p${p} h) (In p${q} h))))`);
  }
  const left = () => {
    const budget = { steps: 100_000 };
    const theory = new Theory(sig, sentences.map((s) => parseFormula(s, sig)), budget);
    rejects(() => theory.consistent(sentences.map((_, i) => i)), "too_hard");
    return budget.steps;
  };
  assert.equal(left(), left());
  const wide = "(forall ((a Thing) (b Thing) (c Thing) (d Thing) (e Thing) (f Thing)) (or (R a b) (R c d) (R e f)))";
  rejects(() => new Theory(sig, [parseFormula(wide, sig)], newBudget()), "too_large_when_expanded");
});

test("agrees with trying every small world, on random sentences", () => {
  const sig = signature();
  let state = 12345;
  const pick = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 16) % n; };
  // With one-place predicates only, two things that agree on P and Q cannot be told
  // apart, so a world is: the kind of a, the other kinds that exist, and A and B.
  const matrix = (v, depth) => {
    const leaf = [`(P ${v})`, `(Q ${v})`, "(P a)", "A", "B"];
    if (depth === 0) return leaf[pick(leaf.length)];
    const [x, y] = [matrix(v, depth - 1), matrix(v, depth - 1)];
    return [`(and ${x} ${y})`, `(or ${x} ${y})`, `(=> ${x} ${y})`, `(= ${x} ${y})`, `(not ${x})`][pick(5)];
  };
  const sentence = () => [`(exists ((x Thing)) ${matrix("x", 2)})`, `(forall ((x Thing)) ${matrix("x", 2)})`,
    `(=> ${matrix("a", 1)} (forall ((x Thing)) ${matrix("x", 1)}))`, `(not (exists ((x Thing)) ${matrix("x", 1)}))`,
    matrix("a", 2)][pick(5)];
  const holds = (f, w, env) => {
    const [op, x, y] = f;
    if (op === "atom") return x === "A" ? w.A : x === "B" ? w.B : Boolean(w[x] & (1 << (y[0] === "a" ? 0 : env[y[0]])));
    if (op === "not") return !holds(x, w, env);
    if (op === "and") return x.every((g) => holds(g, w, env));
    if (op === "or") return x.some((g) => holds(g, w, env));
    if (op === "=>") return !holds(x, w, env) || holds(y, w, env);
    if (op === "=") return holds(x, w, env) === holds(y, w, env);
    const things = Array.from({ length: w.size }, (_, i) => i);
    return things[op === "forall" ? "every" : "some"]((i) => holds(y, w, [...env, i]));
  };
  const worlds = [];
  for (let kind = 0; kind < 4; kind++) for (let others = 0; others < 16; others++) for (let ab = 0; ab < 4; ab++) {
    const things = [kind, ...[0, 1, 2, 3].filter((k) => others & (1 << k))];
    const mask = (bit) => things.reduce((m, k, i) => m | (k & bit ? 1 << i : 0), 0);
    worlds.push({ size: things.length, A: Boolean(ab & 1), B: Boolean(ab & 2), P: mask(1), Q: mask(2) });
  }
  const seen = { yes: 0, no: 0 };
  for (let round = 0; round < 1000; round++) {
    const fs = Array.from({ length: 4 }, () => parseFormula(sentence(), sig));
    const possible = new Set(); // which sentences each world makes true, as a mask
    for (const w of worlds) possible.add(fs.reduce((m, f, i) => m | (holds(f, w, []) ? 1 << i : 0), 0));
    const expected = (mask) => [...possible].some((m) => (m & mask) === mask);
    const theory = new Theory(sig, fs, newBudget());
    const cores = [];
    for (let mask = 1; mask < 16; mask++) {
      const chosen = [0, 1, 2, 3].filter((i) => mask & (1 << i));
      assert.equal(theory.consistent(chosen), expected(mask), fs.map((f) => print(f)).join("\n"));
      seen[expected(mask) ? "yes" : "no"]++;
      if (!expected(mask) && chosen.every((i) => mask === 1 << i || expected(mask & ~(1 << i)))) cores.push(chosen.join());
    }
    assert.deepEqual(theory.minimalCores(4).map((c) => c.join()).sort(), cores.sort());
    for (const f of fs) assert.deepEqual(parseFormula(print(f), sig), f);
    for (const f of fs) assert.deepEqual(negate(negate(f)), f);
  }
  assert.ok(seen.yes > 2000 && seen.no > 800, JSON.stringify(seen));
});

test("prints the same questions for other solvers", () => {
  const id = "problem-of-evil";
  const t = load(`topics/${id}.json`);
  const one = entrySmt2(t, bytes(sample(id, "depth1-pro")));
  assert.equal(one.match(/\(check-sat\)/g).length, 2);
  const two = collisionSmt2(t, bytes(sample(id, "depth1-pro")), bytes(sample(id, "depth1-con")));
  assert.equal(two.match(/:status unsat/g).length, 2);
  assert.equal(two.match(/:status sat/g).length, 3);
});

test("topics are checked, and the folder is not a hosted cause yet", () => {
  for (const change of [{ id: "Bad Id" }, { extra: 1 }, { sorts: { thing: "x" } }, { constants: { a: { sort: "No", plain: "x" } } },
    { predicates: { Goal: { args: ["No"], plain: "x" } } }, { claims: { pro: topic().claims.pro } },
    { claims: { ...topic().claims, pro: { formula: "(or Goal (not Goal))", plain: "x" } } }]) {
    assert.throws(() => readTopic({ ...topic(), ...change }), TypeError);
  }
  // Windows cannot open con.json: CON is a device there.
  for (const id of TOPICS) assert.ok(readdirSync(`${DIR}examples/${id}`).every((f) => !/^con\./i.test(f)));
  // With a cause.json, seed_hutter.mjs would read this folder as a compression cause.
  assert.equal(existsSync(DIR + "cause.json"), false);
});

test("command line: verdicts and exit codes", () => {
  const ex = `${DIR}examples/newcomb-decision/`;
  const run = (...args) => spawnSync(process.execPath, [`${DIR}verify.mjs`, ...args], { encoding: "utf8" });
  const t = ["--topic", `${DIR}topics/newcomb-decision.json`];
  const ok = run(...t, "--entry", `${ex}depth1-pro.json`);
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).verdict, "valid");
  const c = run(...t, "--pro", `${ex}depth2-pro.json`, "--con", `${ex}depth2-con.json`, "--parent", `${ex}depth1-collision.json`);
  assert.deepEqual(JSON.parse(c.stdout), sample("newcomb-decision", "depth2-collision"));
  const no = run(...t, "--entry", `${ex}depth2-pro.json`);
  assert.equal(no.status, 1);
  assert.deepEqual(JSON.parse(no.stdout), { verdict: "rejected", reason: "parent_missing" });
  assert.equal(run(...t).status, 2);
  assert.equal(run(...t, "--entry", `${ex}missing.json`).status, 2);
});
