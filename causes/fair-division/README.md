# Cause: how unfair can a fair division be?

Four people inherit eleven things and disagree about what each is worth. Everybody asks
only for a fair share: what they could be sure of if they made four piles themselves and
got the worst one. Sometimes no way of handing the things out gives everybody that much.
How far short must somebody fall?

Goal: find instances where somebody must fall further short than in any published one.

**Status: not open.** The verifier, the tasks and their tests are done. The Desk does not
accept these entries yet (see "Not done"), so the folder has no `cause.json`.

## The problem

Every person has a value for every thing, and a pile is worth the sum. With `n` people, the
*fair share* of a person is the most that the worst of `n` piles can be worth to them, if
they make the piles. The research name is maximin share, MMS.

For **goods** the score of an instance is the best that any division can do for whoever gets
the smallest fraction of their fair share. Lower is more unfair, and below 1 somebody must
fall short. For **chores** the numbers are costs, a fair share is the least that the
costliest pile can cost, and the score is the smallest possible value of the largest
fraction. Higher is more unfair.

| Task | People | Things to share | Start | Where it stands |
|---|---|---|---|---|
| `warmup-mms-3-goods` | 3 | goods | 39/40 | A 2026 preprint proves that nothing lower exists |
| `warmup-mms-3-chores` | 3 | chores | 44/43 | The same preprint, for 44/43 |
| `mms-4-goods` | 4 | goods | 20/21 | Open. Needs at least 11 goods |
| `mms-4-chores` | 4 | chores | 31/30 | Open |
| `mms-5-goods` | 5 | goods | 624/625 | Open. Needs at least 11 goods |

Sources: [Feige, Sapir and Tauber](https://arxiv.org/abs/2104.04977) for three people and
for the bound 1 - 1/n^4 behind 624/625; [Ezra and Garbuz](https://arxiv.org/abs/2609.15085)
for four people; [Li, Zhang and He](https://arxiv.org/abs/2612.32199) for the proof. The
starts are the best that this project found in print on 2026-12-22. Nobody promises that
better instances exist. `known/` has the published instances for three and four people, and
the verifier confirms their scores. No instance for five people has been checked here.

## Files

```json
{"values": [[1, 16, 23, 26, 4, 10, 12, 19, 9],
            [1, 16, 22, 26, 4, 9, 13, 20, 9],
            [1, 15, 23, 25, 4, 10, 13, 20, 9]]}
```

One row per person, one column per thing, integers from 0.

```sh
node causes/fair-division/verify.mjs --task causes/fair-division/tasks/mms-4-goods.json --instance i.json
node causes/fair-division/verify.mjs --items goods --instance causes/fair-division/known/goods-4.json
```

Verdicts: `improves` (better than the start by at least 1/10,000 of a fair share, so that
nobody creeps ahead in tiny steps), `no_gain`, or `rejected` with a reason. Warm-ups ask for
a known result and are `reached` at the start or better. Exit code 0 for `improves`,
`reached` and a valid measurement, 1 otherwise, 2 usage.

The output also has `best_division`, one division that attains the score, and
`share_divisions`, for each person `n` piles that prove their fair share. Both can be
checked by hand. That no division does better is what the verifier computes.

`state_hash` is the sha256 of the canonical result, which holds the sha256 of the file and
of the task. It holds no floats, no timings and neither of the two divisions, where ties
are possible.

## How it is checked

For every set of things the verifier computes the best result for one, two or three people
who share just that set, by trying every way to split the set in two. That covers every
division without listing them one by one: 3^things steps for each group of people instead
of people^things. Fractions are compared with exact integers. The tests compare the results
with plain enumeration of all divisions.

## Limits

3 to 6 people, at most 18 things, 64 KiB, and at most 2^26 for the sum of one person's
values. The work, counted before it starts, may be at most 4e9 splits, about a minute on a
laptop. People with equal rows share their work: four people of two kinds may use 18 things.

## Where to start

- Divide each row by the fair share. In the best known instances every fair share is also
  exactly 1/n of the total, so every person's best piles are all equal.
- With all people alike, or all but one, everybody can get a fair share. The known instances
  for four people have two kinds of two.
- The order of the things can be the same for everybody without loss (Proposition 8 in
  Feige, Sapir and Tauber).
- For a fixed choice of piles the best values follow from a linear program. That searches
  better than changing one number at a time: a minute of that from each known instance for
  four people found nothing.

## Not done

- The Desk. It needs an entry kind for a score that is a fraction. The kind for matrix
  schemes counts multiplications, so it should be made general instead of copied. Credit
  could be the part of a fair share gained over the best entry, in millionths.
- A related open question is whether some four people with additive values have no division
  that is envy-free up to any good (EFX). The same kind of verifier could check that.
- Records found here should also be written up for the research community.

## Licence

Original work under this repository's MIT licence. The instances in `known/` are numbers
from the papers above.
