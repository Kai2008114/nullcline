# Cause: formal arguments and where they clash

Goal: write both sides of an old question as premises a machine can check, and find the
fewest premises that cannot all be true. That is where the two sides disagree.

**Status: not open.** The verifier, three topics, samples and tests are done. The Desk
does not accept these entries (see "Not done"), so the folder has no `cause.json`.

## What the machine says, and what it does not

It checks three things: the premises of an entry are consistent, they imply its claim,
and which smallest sets of premises from two entries contradict each other.

- It never says that a premise is true, that a side is right, or that a religious,
  moral or political view is better. A valid argument can have false premises.
- It cannot tell whether a formula says what its plain text says. People have to read
  that, and may disagree about it.
- It cannot tell a deep argument from a shallow one. "A" and "if A then the claim" pass
  every check. For that reason accepted entries are not ranked and earn no credit.
- Nothing promises that digging deeper ends, or that it ends in "basic values".

No page may present a result as proof or disproof of a position.

## Try it

```sh
cd causes/dialectic
E=examples/problem-of-evil
node verify.mjs --topic topics/problem-of-evil.json --entry $E/depth1-pro.json
node verify.mjs --topic topics/problem-of-evil.json --pro $E/depth1-pro.json --con $E/depth1-con.json > c.json
node verify.mjs --topic topics/problem-of-evil.json --parent c.json --pro $E/depth2-pro.json --con $E/depth2-con.json
```

The second command finds that two premises of one side, "all suffering is a price of
free will" and "free will justifies its price", cannot stand with one of the other,
"some suffering has no sufficient reason". The third argues about one of these.

| Topic | Pro | Con | The samples clash over |
|---|---|---|---|
| `problem-of-evil` | free-will theodicy | Mackie's and Rowe's arguments | 3 premises |
| `free-will-determinism` | hard determinism | compatibilism | 5, of which both share one |
| `newcomb-decision` | evidential decision theory | causal decision theory | 5 |

In `newcomb-decision`, `depth1-pro-compatible.json` leaves out that only one choice is rational.
Then both sides can be true together, and the result is `compatible`.

## Entries

Shortened; the full file is `examples/free-will-determinism/depth1-pro.json`.

```json
{
  "topic_id": "free-will-determinism",
  "side": "pro",
  "axioms": [
    { "name": "Determinism", "formula": "(forall ((a Act)) (Determined a))", "plain": "Every act is determined." }
  ],
  "claim": "(not (exists ((a Act)) (Responsible a)))"
}
```

`side` is `pro`, `con` or `synthesis`. An entry has 2 to 8 axioms (a synthesis 1 to 8).
Its claim must be the one the topic gives for that side, so nobody can prove something
easier. The topic also fixes the vocabulary and what each word means.

Formulas are SMT-LIB terms: `and`, `or`, `not`, `=>`, `=` between formulas, `forall` and
`exists`. Two things are left out so that every question has a computable answer:

- `forall` inside the scope of `exists`, or the reverse, counted after negations are
  pushed inwards. Give the inner statement a predicate of its own instead.
- Equality between things, functions and numbers. Two constants may name one thing.

An entry may bring up to 6 predicates of its own, each with its argument sorts and its
meaning: `"predicates": { "Outweighed": { "args": ["Suffering"], "plain": "..." } }`. In a
comparison they become `Outweighed@` plus 12 digits of the entry's hash, so that two
entries never clash, or agree, because they chose the same word.

## Rejections

| Reason | Meaning |
|---|---|
| `contradictory_axioms` | The premises contradict each other, and would prove anything |
| `claim_not_implied` | The claim can be false while all premises are true; a `counterexample` lists the true atoms |
| `claim_is_axiom` | The claim is a premise, up to order, repetition, names of variables and double negation |
| `claim_restated` | One premise alone implies the claim |
| `unused_axiom` | The claim follows without this premise |
| `tautological_axiom`, `tautological_claim` | True whatever the words mean |
| `wrong_claim` | Not the claim of that side |
| `circular_axiom` | A deeper entry assumes, or denies, a sentence contested above it |
| `not_weaker` | A synthesis has a premise that the contested one does not imply |
| `too_large_when_expanded`, `too_hard` | Over a work limit, see below |

The others name a mistake in the file.

## Collisions and deeper levels

A comparison of a valid `pro` and a valid `con` is `compatible`, with one situation in
which all premises hold, or a `collision`. A collision lists every smallest clashing set
(`cores`, up to 32, and `core_count`). The main one, `core`, has the fewest premises, and
comes first in alphabetical order among equals. `collision_hash` covers the topic, the
level, the formulas of the core and who holds them, but no wording, names or order:
the same clash found twice is one task.

Two claims that contradict each other always collide. `compatible` is only possible
where a topic's claims leave room for it, as in `newcomb-decision`.

`next_tasks` has one task per premise `k1`, `k2`, ... of the core. An entry for it names
`parent_collision_id` and `contested_axiom`. Its `pro` argues for that premise and its
`con` for the negation. A `synthesis` replaces the premise by something weaker that is
consistent with the rest of the core, and derives a claim of its own choice from both.
A synthesis is checked but not compared. There are at most 16 levels.

The verifier recomputes the hash and the clash of a parent file. It cannot know whether
the parent came from two accepted entries; whoever stores collisions must look it up.

## Why not Z3

An unsat core from Z3 need not be minimal, and which one it returns can change with the
version. In this fragment a set of sentences is consistent exactly when it has a model
made of the named constants and one witness per `exists`, so `logic.mjs` decides it with
a small search and lists all minimal cores. That list is a property of the formulas, not
of the solver. Work is limited by counted steps, never by time, so the refusals are
reproducible too. `node:crypto` is the only import beyond files and arguments.

Add `--smt2` to print the same questions as an SMT-LIB script, with the expected answers,
for Z3 or cvc5. On 2026-12-22 Z3 5.5.0 agreed on every question of the samples, and on 149 random sets of six
sentences with their 193 minimal cores. The test
suite compares random sentences with a list of all possible small worlds instead, so it
needs no other solver.

## Not done

- The Desk: an entry kind, a table of collisions, and a page with the tree.
- Limits against floods. Any true-looking pair of premises passes, so one account could
  add thousands of valid entries. At least a limit per account and task is needed, and
  somebody has to review plain text before it is shown.
- Topics whose formulas have been read by people who know the literature. The samples
  are simplified illustrations by this project.

## Licence

Original work under this repository's MIT licence.
