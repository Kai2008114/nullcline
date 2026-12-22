# Cause: fast matrix multiplication

Goal: find schemes that multiply small matrices with fewer multiplications, or with
fewer additions at the same number of multiplications, than any published one.
Strassen's 7 products for 2x2 matrices is the classic example; the best known counts
for most formats up to 32x32 are still being improved, in 2026 by individuals with
ordinary computers as well as by DeepMind's AlphaTensor and AlphaEvolve.

**Status: not open.** The verifier, the task files and their tests are done. The Desk
does not accept these entries yet (see "Not done" below), so there is no page and no
`join.txt`, and the folder has no `cause.json`.

## The problem

A scheme for the format `<a,b,c>` computes C = AB, with A of size a x b and B of size
b x c, from `m` products

    M_r = (sum_x u[r][x] A_x) * (sum_y v[r][y] B_y)
    C^T_z = sum_r w[r][z] M_r

where A, B and C^T are read row by row. `m` is the rank. A scheme is correct when
this equals the matrix product for every A and B, which is an identity between
polynomials: the verifier checks it coefficient by coefficient, with exact integer
arithmetic, and never by testing random matrices.

## File format

The verifier reads both formats of the catalogue at
<https://github.com/dronperminov/FastMatrixMultiplication> (MIT), so its files can be
checked as they are and an improvement can be sent there unchanged.

**Full.** `{"n": [a,b,c], "m": m, "u": [...], "v": [...], "w": [...]}`. `u` has m rows of
a*b coefficients, `v` m rows of b*c, `w` m rows of c*a over C transposed.

**Reduced.** A straight-line program that shares sums between products. Rows are
lists of `{"index": i, "value": c}`.

| Key | Rows | Index i refers to |
|---|---|---|
| `u_fresh` | any | A_0 .. A_{ab-1}, then earlier `u_fresh` rows: row k is index ab+k |
| `v_fresh` | any | B_0 .. B_{bc-1}, then earlier `v_fresh` rows from bc |
| `w_fresh` | any | M_0 .. M_{m-1}, then earlier `w_fresh` rows from m |
| `u`, `v` | m | the same variables as their fresh rows |
| `w` | c*a, one per entry of C^T | the same variables as `w_fresh` |

A fresh row may only use earlier variables, so a program has no cycles. `z2`,
`complexity`, `multiplications` and `elements` are ignored: every count is
recomputed. Other keys are rejected.

Coefficients are JSON integers or strings such as `"-3/4"`, with numerator and
denominator below 2^64, also after the program is expanded. Other numbers are rejected.

## What is counted

- `rank`: m.
- `additions`: for every written row (u, v, w and the fresh rows) its number of terms
  minus one. For the full format the w rows are the columns of `w`. This reproduces
  the catalogue's published counts (15 for its 2x2x2 scheme, 17 for 2x2x3), which a
  test pins.
- `scalar_multiplications`: coefficients other than 1 and -1. Reported, not scored.

Rings: `ZT` every coefficient of the expanded scheme in {-1, 0, 1}, and of the
program in {-1, 1}; `Z` integers; `Q` rationals; `Z2` integers, checked modulo 2.
The expanded scheme is checked, so a ternary program whose sums add up to a 2 is
not ternary.

## Tasks

A task fixes a format and a ring, and the best rank and additions published when it
was written. The starting values below are the catalogue's own claims on
2026-12-22 (`docs/ranks.md` and `docs/additions.md`); the files behind them have not
been checked here yet. `baseline_additions` of `null` means additions are not
scored for that task.

| Task | Format | Ring | Start rank | Start additions |
|---|---|---|---|---|
| `warmup-fmm-2x2x3` | 2x2x3 | ZT | 11 | |
| `warmup-fmm-3x3x3` | 3x3x3 | ZT | 23 | |
| `fmm-3x3x3-zt` | 3x3x3 | ZT | 23 | 55 |
| `fmm-3x4x5-zt` | 3x4x5 | ZT | 47 | 154 |
| `fmm-4x4x4-zt` | 4x4x4 | ZT | 49 | 156 |
| `fmm-4x5x6-zt` | 4x5x6 | ZT | 90 | 313 |
| `fmm-5x5x5-zt` | 5x5x5 | ZT | 93 | 315 |
| `fmm-6x7x9-zt` | 6x7x9 | ZT | 264 | |
| `fmm-9x11x11-zt` | 9x11x11 | ZT | 721 | |
| `fmm-14x15x16-zt` | 14x15x16 | ZT | 2043 | |

4x4x4 has rank 48 over Q (AlphaEvolve, 2025) but 49 over ZT. The three large formats
have published Q or Z schemes far below their ZT records. A published task file never
changes; a new record gets a new id.

```sh
node causes/fmm/verify.mjs --task causes/fmm/tasks/fmm-4x4x4-zt.json --scheme s.json
node causes/fmm/verify.mjs --ring ZT --scheme s.json      # measure only, no task
```

Verdicts: `improves` (lower rank, or the same rank and fewer additions where the task
counts them), `no_gain`, or `rejected` with a reason. Warm-ups, whose ids start with
`warmup-`, are `reached` at the starting rank or below; they ask for a known result.
Exit code 0 for `improves`, `reached` and a valid measurement, 1 otherwise, 2 usage.

`state_hash` is the sha256 of the canonical result, which holds the sha256 of the
file's bytes and of the task. Two honest runs give the same hash on any platform:
there are no floats in the result and no timings.

## Limits

Formats up to 32 in each dimension, files up to 64 MiB, m at most a*b*c, at most
1,000,000 fresh rows of each kind, coefficients up to 40 digits, and at most 4e9
coefficient products in the check (the sum over r of the terms in u, v and w of
product r), about a minute on a laptop; 5e8 when the numbers need more than 53 bits,
fewer in proportion past 64 bits; at
most 4e6 terms copied while a reduced program is rewritten over A, B and the
products, a quarter of that when it needs rationals or values past 2^32; and a common
denominator below 2^256 for each of u, v and w. A 16x16x16 scheme of rank 2401 takes
about 2 s.

## Where to start

Flip-graph search (Kauers and Moosbauer, 2022) walks between schemes of one format
and lowers the rank when two products merge. Perminov's MIT-licensed
`ternary_flip_graph` and the catalogue's schemes are a starting point. An entry that
starts from a published scheme earns only its own gain.

## Not done

- The Desk: an entry kind for schemes next to the Hutter bundles. Its credit would be
  multiplications saved against the best verified entry, then additions at equal
  rank. The judge can run this verifier in-process: it reads JSON and runs no
  submitted code.
- A pending entry may show handle, task and time, never its rank or file, as for
  Hutter.
- Checking the starting values against the catalogue's files.
- A record found here should also go to the catalogue (an issue on its repository)
  and to <https://fmm.univ-lille.fr/>.

## Licences

The verifier is original work under this repository's MIT licence.
`tests/fmm_fixture.mjs` holds three schemes from the catalogue above, MIT License,
Copyright (c) 2025 Andrew Perminov, with that notice.
