// Formulas and the decision procedure for the dialectic verifier. See README.md.
//
// The fragment is many-sorted first-order logic without functions, equality between
// things, or a quantifier of one kind inside the other. It is decidable: a set of such
// sentences has a model exactly when it has one whose things are the named constants
// and one witness per "exists". So every question becomes a finite propositional one,
// and the answer is a fact about the formulas, not about this solver.
//
// Work is limited by counting steps, never by a clock, so a refusal is reproducible too.
import { Rejected } from "../hutter/verify.mjs";

export const MAX_FORMULA_CHARS = 2000;
export const MAX_FORMULA_NODES = 200;
export const MAX_NESTING = 24;
export const MAX_GROUND = 100_000; // nodes of all formulas after quantifiers are expanded
export const MAX_STEPS = 20_000_000; // watched clauses visited, over a whole verification

const UPPER = /^[A-Z][A-Za-z0-9_]{0,39}$/; // sorts and predicates
const LOWER = /^[a-z][A-Za-z0-9_]{0,39}$/; // constants and variables
const PRIVATE = /^[A-Z][A-Za-z0-9_]{0,39}@[0-9a-f]{12}$/; // a predicate one entry brought along
const RESERVED = new Set(["and", "or", "not", "forall", "exists", "true", "false", "let", "ite", "xor",
  "distinct", "as", "par", "match", "assert", "abs", "div", "mod", "select", "store",
  "Bool", "Int", "Real", "Array", "String", "RegLan", "Seq", "BitVec", "FloatingPoint", "RoundingMode"]);
export const isUpper = (s) => typeof s === "string" && UPPER.test(s) && !RESERVED.has(s);
export const isLower = (s) => typeof s === "string" && LOWER.test(s) && !RESERVED.has(s);
export const isPrivate = (s) => typeof s === "string" && PRIVATE.test(s);

// ---- reading
// A signature is { sorts: Set, constants: Map(name -> sort), predicates: Map(name -> [sort]) }.
// A formula is ["atom", P, terms], ["not", f], ["and"|"or", fs], ["=>"|"=", f, g] or
// ["forall"|"exists", sort, f]. A term is a constant's name or, for a variable, the
// number of quantifiers around the one that binds it, so names of variables are gone.
export function parseFormula(text, signature) {
  if (typeof text !== "string" || text.length > MAX_FORMULA_CHARS) throw new Rejected("bad_formula");
  const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  let nodes = 0;
  const bad = () => new Rejected("bad_formula");
  const expect = (t) => { if (tokens[at++] !== t) throw bad(); };

  function term(sort, bound) {
    const name = tokens[at++];
    let found;
    let value;
    for (let i = bound.length - 1; i >= 0 && found === undefined; i--) {
      if (bound[i][0] === name) [found, value] = [bound[i][1], i];
    }
    if (found === undefined) [found, value] = [signature.constants.get(name), name];
    if (found === undefined) throw new Rejected("unknown_symbol");
    if (found !== sort) throw new Rejected("wrong_sort");
    return value;
  }

  function atom(name, bound, hasArguments) {
    const sorts = signature.predicates.get(name);
    if (sorts === undefined) throw new Rejected("unknown_symbol");
    if (hasArguments !== sorts.length > 0) throw new Rejected("wrong_arity");
    return ["atom", name, sorts.map((sort) => {
      if (tokens[at] === ")" || at >= tokens.length) throw new Rejected("wrong_arity");
      return term(sort, bound);
    })];
  }

  function formula(bound, depth) {
    if (++nodes > MAX_FORMULA_NODES || depth > MAX_NESTING) throw new Rejected("formula_too_large");
    const first = tokens[at++];
    if (first === undefined || first === ")") throw bad();
    if (first !== "(") return atom(first, bound, false);
    const head = tokens[at++];
    let out;
    if (head === "forall" || head === "exists") {
      const inner = [...bound];
      expect("(");
      while (tokens[at] === "(") {
        at++;
        const name = tokens[at++];
        const sort = tokens[at++];
        expect(")");
        if (!isLower(name)) throw bad();
        if (!signature.sorts.has(sort)) throw new Rejected("unknown_symbol");
        inner.push([name, sort]);
      }
      expect(")");
      if (inner.length === bound.length) throw bad();
      nodes += inner.length - bound.length;
      out = formula(inner, depth + inner.length - bound.length);
      for (let i = inner.length - 1; i >= bound.length; i--) out = [head, inner[i][1], out];
    } else if (head === "not") {
      out = ["not", formula(bound, depth + 1)];
    } else if (head === "and" || head === "or") {
      const parts = [];
      while (tokens[at] !== ")") parts.push(formula(bound, depth + 1));
      if (parts.length < 2) throw bad();
      out = [head, parts];
    } else if (head === "=>" || head === "=") {
      if (head === "=" && tokens[at] !== "(" && !signature.predicates.has(tokens[at])) {
        throw new Rejected("equality_not_supported");
      }
      out = [head, formula(bound, depth + 1), formula(bound, depth + 1)];
    } else {
      if (head === undefined || head === "(" || head === ")") throw bad();
      out = atom(head, bound, true);
    }
    if (tokens[at] !== ")" && out[0] === "atom") throw new Rejected("wrong_arity");
    expect(")");
    return out;
  }

  const f = formula([], 0);
  if (at !== tokens.length) throw bad();
  checkFragment(f, true, null);
  return canonical(f);
}

// Allowed: no "for all" in the scope of a "there is" or the reverse, counted after
// negations are pushed inwards. The rule is the same for a formula and its negation.
function checkFragment(f, positive, scope) {
  switch (f[0]) {
    case "atom": return;
    case "not": checkFragment(f[1], !positive, scope); return;
    case "=>": checkFragment(f[1], !positive, scope); checkFragment(f[2], positive, scope); return;
    case "=":
      if (hasQuantifier(f)) throw new Rejected("quantifier_in_equivalence");
      return;
    case "forall": case "exists": {
      const kind = (f[0] === "forall") === positive;
      if (scope !== null && scope !== kind) throw new Rejected("quantifier_alternation");
      checkFragment(f[2], positive, kind);
      return;
    }
    default: for (const g of f[1]) checkFragment(g, positive, scope);
  }
}
const hasQuantifier = (f) => {
  switch (f[0]) {
    case "atom": return false;
    case "not": return hasQuantifier(f[1]);
    case "forall": case "exists": return true;
    case "=>": case "=": return hasQuantifier(f[1]) || hasQuantifier(f[2]);
    default: return f[1].some(hasQuantifier);
  }
};

// One spelling for formulas that differ only in names of variables, order or
// repetition of parts, or double negation. Anything deeper is left to the solver.
function canonical(f) {
  const key = (g) => JSON.stringify(g);
  const byKey = (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  switch (f[0]) {
    case "atom": return f;
    case "not": {
      const g = canonical(f[1]);
      return g[0] === "not" ? g[1] : ["not", g];
    }
    case "=>": return ["=>", canonical(f[1]), canonical(f[2])];
    case "=": return ["=", ...[canonical(f[1]), canonical(f[2])].sort(byKey)];
    case "forall": case "exists": return [f[0], f[1], canonical(f[2])];
    default: {
      const parts = f[1].map(canonical).flatMap((g) => (g[0] === f[0] ? g[1] : [g])).sort(byKey);
      const unique = parts.filter((g, i) => i === 0 || key(g) !== key(parts[i - 1]));
      return unique.length === 1 ? unique[0] : [f[0], unique];
    }
  }
}

// Writes a formula as SMT-LIB text. parseFormula(print(f)) is f again.
export function print(f, depth = 0) {
  const term = (t) => (typeof t === "number" ? `x${t}` : t);
  switch (f[0]) {
    case "atom": return f[2].length ? `(${f[1]} ${f[2].map(term).join(" ")})` : f[1];
    case "not": return `(not ${print(f[1], depth)})`;
    case "=>": case "=": return `(${f[0]} ${print(f[1], depth)} ${print(f[2], depth)})`;
    case "forall": case "exists": return `(${f[0]} ((x${depth} ${f[1]})) ${print(f[2], depth + 1)})`;
    default: return `(${f[0]} ${f[1].map((g) => print(g, depth)).join(" ")})`;
  }
}

export const negate = (f) => (f[0] === "not" ? f[1] : ["not", f]);

export function rename(f, names) {
  switch (f[0]) {
    case "atom": return ["atom", names.get(f[1]) ?? f[1], f[2]];
    case "not": return ["not", rename(f[1], names)];
    case "=>": case "=": return canonical([f[0], rename(f[1], names), rename(f[2], names)]);
    case "forall": case "exists": return [f[0], f[1], rename(f[2], names)];
    default: return canonical([f[0], f[1].map((g) => rename(g, names))]);
  }
}

export function predicatesOf(f, into = new Set()) {
  switch (f[0]) {
    case "atom": into.add(f[1]); break;
    case "not": predicatesOf(f[1], into); break;
    case "=>": case "=": predicatesOf(f[1], into); predicatesOf(f[2], into); break;
    case "forall": case "exists": predicatesOf(f[2], into); break;
    default: for (const g of f[1]) predicatesOf(g, into);
  }
  return into;
}

// ---- deciding
export const newBudget = () => ({ steps: MAX_STEPS });

// A fixed list of sentences, of which any selection can be tested together.
export class Theory {
  constructor(signature, sentences, budget) {
    this.budget = budget;
    this.atoms = new Map();
    this.names = [null]; // variable -> atom text, or null for a helper variable
    this.clauses = [];
    this.units = [];
    this.nodes = 0;
    this.things = new Map([...signature.sorts].map((s) => [s, []]));
    for (const [name, sort] of signature.constants) this.things.get(sort).push(name);
    let witnesses = 0;
    const witness = (sort) => {
      const name = `${sort}!${++witnesses}`; // no user can write this name
      this.things.get(sort).push(name);
      return name;
    };
    // Witnesses first: a "for all" must range over those of every sentence. The two
    // kinds never nest, so a witness depends on nothing.
    const skolem = (f, positive, env) => {
      switch (f[0]) {
        case "atom": return positive ? ["atom", f[1], f[2].map((t) => (typeof t === "number" ? env[t] ?? t : t))]
          : ["not", skolem(f, true, env)];
        case "not": return skolem(f[1], !positive, env);
        case "=>": return [positive ? "or" : "and", [skolem(f[1], !positive, env), skolem(f[2], positive, env)]];
        case "=": return ["and", [
          ["or", [skolem(f[1], false, env), skolem(f[2], positive, env)]],
          ["or", [skolem(f[1], true, env), skolem(f[2], !positive, env)]]]];
        case "forall": case "exists":
          if ((f[0] === "exists") === positive) return skolem(f[2], positive, [...env, witness(f[1])]);
          return ["all", env.length, f[1], skolem(f[2], positive, [...env, undefined])];
        default: return [(f[0] === "and") === positive ? "and" : "or", f[1].map((g) => skolem(g, positive, env))];
      }
    };
    const ready = sentences.map((f) => { this.spend(); return skolem(f, true, []); });
    for (const [sort, list] of this.things) if (list.length === 0) list.push(`${sort}!0`); // no sort is empty
    this.selectors = ready.map((f) => {
      const v = this.variable(null);
      this.emit(-v, f, []);
      return v;
    });
    this.prepare();
  }

  spend(n = 1) {
    this.nodes += n;
    if (this.nodes > MAX_GROUND) throw new Rejected("too_large_when_expanded");
  }

  variable(name) { return this.names.push(name) - 1; }

  literal(f, env) {
    if (f[0] === "not") return -this.literal(f[1], env);
    const args = f[2].map((t) => (typeof t === "number" ? env[t] : t));
    const name = args.length ? `(${f[1]} ${args.join(" ")})` : f[1];
    if (!this.atoms.has(name)) this.atoms.set(name, this.variable(name));
    return this.atoms.get(name);
  }

  // Adds clauses that force f whenever the literal `off` is false.
  emit(off, f, env) {
    this.spend();
    if (f[0] === "atom" || f[0] === "not") {
      this.clauses.push([off, this.literal(f, env)]);
    } else if (f[0] === "and") {
      for (const g of f[1]) this.emit(off, g, env);
    } else if (f[0] === "all") {
      for (const thing of this.things.get(f[2])) {
        const inner = env.slice();
        inner[f[1]] = thing;
        this.emit(off, f[3], inner);
      }
    } else {
      const clause = [off];
      this.disjuncts(f, env, clause);
      this.clauses.push(clause);
    }
  }

  disjuncts(f, env, clause) {
    for (const g of f[1]) {
      this.spend();
      if (g[0] === "atom" || g[0] === "not") clause.push(this.literal(g, env));
      else if (g[0] === "or") this.disjuncts(g, env, clause);
      else {
        const v = this.variable(null);
        clause.push(v);
        this.emit(-v, g, env);
      }
    }
  }

  prepare() {
    const kept = [];
    for (const raw of this.clauses) {
      const c = [...new Set(raw)];
      if (c.some((l) => c.includes(-l))) continue;
      if (c.length === 1) this.units.push(c[0]);
      else kept.push(c);
    }
    this.clauses = kept;
    this.watches = Array.from({ length: 2 * this.names.length }, () => []);
    for (const c of kept) for (const l of [c[0], c[1]]) this.watches[slot(l)].push(c);
  }

  // Can the chosen sentences (indices) all be true together? Returns the true atoms of
  // a model, or null. Plain DPLL with watched literals.
  model(chosen) {
    const value = new Int8Array(this.names.length); // 1 true, -1 false, 0 open
    const trail = [];
    const levels = []; // [trail length before the decision, variable, tried both]
    let head = 0;
    const holds = (l) => (l > 0 ? value[l] : -value[-l]);
    const set = (l) => {
      if (holds(l) !== 0) return holds(l) === 1;
      value[Math.abs(l)] = l > 0 ? 1 : -1;
      trail.push(l);
      return true;
    };
    const propagate = () => {
      while (head < trail.length) {
        const wrong = -trail[head++];
        const list = this.watches[slot(wrong)];
        let kept = 0;
        for (let i = 0; i < list.length; i++) {
          if (--this.budget.steps < 0) throw new Rejected("too_hard");
          const c = list[i];
          if (c[0] === wrong) [c[0], c[1]] = [c[1], c[0]];
          let moved = false;
          if (holds(c[0]) !== 1) {
            for (let k = 2; k < c.length && !moved; k++) {
              if (holds(c[k]) !== -1) {
                [c[1], c[k]] = [c[k], c[1]];
                this.watches[slot(c[1])].push(c);
                moved = true;
              }
            }
          }
          if (moved) continue;
          list[kept++] = c;
          if (!set(c[0])) {
            while (++i < list.length) list[kept++] = list[i];
            list.length = kept;
            return false;
          }
        }
        list.length = kept;
      }
      return true;
    };
    let fine = [...this.units, ...chosen.map((i) => this.selectors[i])].every(set) && propagate();
    let next = 1;
    for (;;) {
      if (!fine) {
        while (levels.length && levels.at(-1)[2]) levels.pop();
        if (!levels.length) return null;
        const level = levels.at(-1);
        while (trail.length > level[0]) value[Math.abs(trail.pop())] = 0;
        head = trail.length;
        level[2] = true;
        next = level[1];
        fine = set(level[1]) && propagate();
        continue;
      }
      if (--this.budget.steps < 0) throw new Rejected("too_hard");
      while (next < value.length && value[next] !== 0) next++;
      if (next === value.length) return this.names.filter((n, v) => n !== null && value[v] === 1).sort();
      levels.push([trail.length, next, false]);
      fine = set(-next) && propagate(); // false first: models with little in them
    }
  }

  consistent(chosen) { return this.model(chosen) !== null; }

  // Every minimal inconsistent selection of the first n sentences, as sorted lists of
  // indices. The set of them does not depend on how it is searched for.
  minimalCores(n) {
    const done = new Uint8Array(2 ** n);
    const cores = [];
    const members = (mask) => Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i));
    for (let mask = 2 ** n - 1; mask > 0; mask--) {
      if (done[mask]) continue;
      if (this.consistent(members(mask))) {
        for (let sub = mask; sub > 0; sub = (sub - 1) & mask) done[sub] = 1;
        continue;
      }
      let core = mask;
      for (const i of members(mask)) if (!this.consistent(members(core & ~(1 << i)))) core &= ~(1 << i);
      cores.push(members(core));
      const rest = (2 ** n - 1) & ~core;
      for (let add = rest; ; add = (add - 1) & rest) {
        done[core | add] = 1;
        if (add === 0) break;
      }
      mask++; // the seed itself is marked now; look at it again and move on
    }
    return cores;
  }
}
const slot = (l) => (l > 0 ? 2 * l : -2 * l + 1);
