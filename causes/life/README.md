# Spaceships in Conway's Game of Life

An entry is one pattern as an RLE file. `verify.mjs` runs it on an unlimited plane under the
rule B3/S23 until its first shape is back somewhere else, and measures:

- `cells`: the living cells of its smallest generation. Fewer is better, and nothing else counts.
- `period`, `dx`, `dy`: how many generations that took, and how far it moved.

Everything on the plane counts and has to come back, so a ship that leaves debris or sparks
that fly away is no ship. A task fixes the direction: `"step": [3, 1]` means three cells along
one axis for every cell along the other, whichever way round. The speed is free.

```sh
node causes/life/verify.mjs --task causes/life/tasks/life-slope-3.json --pattern ship.rle
```

## The file

RLE as Golly writes it: `b` dead, `o` alive, `$` next row, a number repeats, `!` ends. Lines
that begin with `#` are skipped. The line `x = ...` may be left out; if it names a rule, that has
to be B3/S23 (or `23/3` or `Life`). A count of zero is an error.

| Limit | |
|---|---|
| File | 128 KiB, for a warm-up 16 KiB |
| First generation | 20,000 cells, 100,000 a side |
| Run | 2,000,000 living cells, added up over all generations of a period |

A ship of 1,400 cells may have a period of about 1,400 within the last limit.

## Reasons for a rejection

`too_large`, `bad_rle`, `other_rule`, `too_wide`, `too_many_cells`, `empty`, `dies`, `stays` (repeats without
moving), `not_back` (the run limit), `wrong_direction`, `timeout`, `out_of_memory`.

## Where the numbers come from

1,414 cells is the smallest known version of the solifuge, (12,4)c/62, as listed on
[LifeWiki](https://conwaylife.com/wiki/List_of_spaceships) in December 2026. Nora Brown built the
solifuge in 2025. The warm-ups ask for ships that everybody knows: 9 cells straight ahead and 5
cells diagonally.

A published task never changes. If somebody publishes a smaller ship elsewhere, add a task with a
new id.
