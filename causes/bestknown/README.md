# Numbers from other people's record tables

Each task takes one number from a public table that somebody else keeps, with the day it was
read (`as_of`) and the address of the table (`source`). An entry is one JSON file. `verify.mjs`
measures its score with `worker/public/bestknown/engine.js`, in whole numbers only, and an entry
is accepted if the score is better than the number of the table and than every entry before it.

```sh
node causes/bestknown/verify.mjs --task causes/bestknown/tasks/sorting-17.json --answer answer.json
```

Nullcline checks an answer and keeps a public record of it. It sends nothing to the keeper of a
table: whoever beats a number sends the answer there themselves, under the rules of that table.
An accepted entry is better than the table's number on the day in `as_of`. It is not called a
world record here, because the table may have moved since.

## The three problems

| `problem` | `params` | An answer | Score | Better |
|---|---|---|---|---|
| `sorting` | `[n]` | `{"comparators": [[i, j], ...]}`: wires 0 to n - 1, i < j, the smaller value goes to wire i | comparators | fewer |
| `covering` | `[v, k, t]` | `{"blocks": [[a, b, ...], ...]}`: k different points from 1 to v in a block | blocks | fewer |
| `kissing` | `[dim]` | `{"points": [[x, ...], ...]}`: whole numbers, or digit strings of up to 40 digits | points | more |

- **Sorting.** By the 0-1 principle a network sorts every input if it sorts all 2^n rows of zeros
  and ones. The verifier runs all of them, 32 at a time. Comparators that do nothing still count.
- **Covering.** Every set of t points has to lie in at least one block. The verifier marks every
  set of t points of every block and counts what is left. `schonheim()` in the engine is
  Schönheim's lower bound, which no covering can beat.
- **Kissing.** The answer is valid if no two points are closer to each other than the farthest
  point is from the origin. Then spheres that touch a sphere of the same size in the directions of
  the points do not overlap: two directions less than 60 degrees apart, with lengths a <= b, would
  be closer than b. Squared distances are compared as exact whole numbers, so an answer found in
  floating point has to be scaled up and rounded, with a little room.

## The tables

| Tasks | Table | Takes improvements | Terms |
|---|---|---|---|
| `sorting-*` | [Bert Dobbelaere's list](https://bertdobbelaere.github.io/sorting_networks.html), updated 2026-12-24 | by mail to its keeper, whose address is on the page | none stated |
| `covering-*` | [Covering Repository](https://www.coveringrepository.com/), which continues Dan Gordon's La Jolla Covering Repository | from subscribers only, through its own Windows program | no redistribution of its files, no mirror, no unlimited automated access |
| `kissing-*` | [Henry Cohn's table](https://cohn.mit.edu/kissing-numbers/) | "Please let me know of any improvements" | none stated; cite <https://dspace.mit.edu/handle/1721.1/153312> |

Numbers as of 2026-12-25. Sorting: 45, 71, 77, 85 and 91 comparators for 13, 17, 18, 19 and 20
wires; the proven lower bounds are 43, 60, 65, 70 and 75. Covering: 552 blocks for (28,13,6), 806
for (34,12,5) and 2,310 for (35,10,5), all in its list of latest improvements with that date; Schönheim's bounds are 233,
383 and 1,537. Kissing: 604 in 11 dimensions (Bianchi, Kwon, Pappu and Zou, arXiv:2606.10402) and
841 in 12 (Takhanov, Assylbekov and Yun, arXiv:2606.18984); the upper bounds are 867 and 1,354.

Dan Gordon's repository took no changes after 1 March 2026. Its data, up to then, is on
[Zenodo](https://doi.org/10.5281/zenodo.10779736) under CC BY 4.0. The Covering Repository says
that newer coverings are not under that licence, so no covering from it is in this repository:
the tasks hold its numbers and a link. The only answer here that comes from a table is the
13-wire network of Dobbelaere's list in `worker/public/candidates/examples.js`. The warm-ups ask
for answers that every textbook has: the Fano plane, and the 24 points of the D4 lattice.

Before a new task: read the table again, and write the day into `as_of`. A published task file
never changes; a number that has moved needs a task with a new id.

## A search to start from

`cli/bestknown_cover.mjs` is a small simulated annealing for covering designs (Nurmela and
Östergård, 1993): a fixed number of blocks, one point moved at a time. It finds the Fano plane
at once. On the open tasks it is far from the table: 8 seconds on one core of a laptop, with one
block fewer than the table, left 10,054 of 278,256 sets uncovered for (34,12,5), 11,066 of
376,740 for (28,13,6) and 24,637 of 324,632 for (35,10,5). `.github/workflows/bestknown-search.yml`
runs it for longer on GitHub's computers, by hand only, and keeps what it finds as a file of the
run. It sends nothing to the Desk.

## Limits

| Limit | |
|---|---|
| File | 1 MiB, for a warm-up 16 KiB on the Desk |
| Sorting | 22 wires, 1,000 comparators |
| Covering | v < 100, k <= 25, t <= 8; 20,000,000 sets of t points; 200,000 blocks; 100,000,000 sets to mark |
| Kissing | 24 dimensions, 3,000 points, 40 digits a coordinate |

## Reasons for a rejection

`too_large`, `bad_json`, `bad_format` (not an object, or without the list of the problem), `too_many`,
`bad_comparator`, `unsorted`, `bad_block`, `uncovered`, `bad_point` (also the origin, or no point at
all), `too_close`, `timeout`, `out_of_memory`.
