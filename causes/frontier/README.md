# Frontier: a strategy against a population that evolves

Five problems from population genetics and ecology. A strategy is a small JSON file, a simulated
population answers it, and the score is a whole number that anybody can compute again.

**Status: not open.** The models, the verifier, the tasks, the page (`/frontier`) and their tests
are done. The Desk does not accept these entries yet (see "Not done"), so the folder has no
`cause.json`.

**Models, not forecasts and not advice.** Each problem is standard theory with illustrative
constants that were not fitted to any data. A score is a statement about the published runs of one
simplified model. Nothing here is guidance for a real patient, a real species or a real release.
`drive-spread` holds allele frequencies only: it describes no organism, no construct and no method.

## The problems

| Task | Problem version | Runs | Better | Start |
|---|---|---|---|---|
| `ark-founders-1` | `ark-founders/1` | 100 | lower | 16212 |
| `drive-spread-1` | `drive-spread/1` | 40 | higher | 11310 |
| `dose-schedule-1` | `dose-schedule/1` | 40 | higher | 1774 |
| `adaptive-therapy-1` | `adaptive-therapy/1` | 40 | higher | 2162 |
| `rewild-release-1` | `rewild-release/1` | 200 | higher | 58048 |

The starting strategies are in `baselines/`. All constants are at the top of each problem in
`worker/public/frontier/engine.js`, which the verifier, the page, `cli/frontier.mjs` and the tests share.

### `ark-founders`: fewest founders for a closed habitat

Room for 80, 40 generations, 100 runs. Kinship is kept for every pair of individuals; a newborn
whose parents have kinship `F` survives with `0.9 * e^(-2F)`.

```json
{"founders": 16, "plan": [{"from": 1, "pairing": "random", "limit": 500, "children": 4}]}
```

`founders` 2 to 80, half of them female. `plan` has 1 to 6 phases; the first is `from` generation 1
and the others follow in rising order. `pairing` is `random` or `least-related` (each female in
turn takes the free male least related to her), `limit` is the largest kinship of a pair in
thousandths (0 to 500), `children` is how many young a pair tries to raise (1 to 4).
Score: `founders * 1000 + mean inbreeding of the last generation in thousandths`, or 1000000 if
the population lasts in fewer than 95 runs.

### `drive-spread`: release plan for a gene drive that meets resistance

Eight demes on a ring, 60 generations, 40 runs. A deme holds 300 individuals when
`(generation + 2 * deme) % 8 < 5` and 30 otherwise. Wild type, drive and resistant allele; a
wild-type copy next to a drive copy is converted with 0.9, and 5% of conversions give the resistant
allele instead. A drive copy costs 10% of fitness, a resistant copy 2%.

```json
{"releases": [{"generation": 1, "deme": 0, "count": 48}]}
```

1 to 12 releases of drive homozygotes, ordered by generation and then by deme, `count` at most 48
in all. Score: deme-generations in which the drive is at least half of the gene copies.

### `dose-schedule`: dose schedule that delays resistance

Four genotypes, 120 steps, 40 runs, a limit of 1,000 cells. Start: 270, 20, 8 and 2 cells.

```json
{"doses": [1, 1, 1, "... 120 whole numbers from 0 to 4, at most 180 in all"]}
```

Score: the step in which the population reaches 500, summed over the runs; 120 for a run that never does.

### `adaptive-therapy`: on-off rule for adaptive therapy

590 sensitive and 10 resistant cells, 400 steps, 40 runs. The burden is sorted into 16 bins of 45
cells (bin 15 is everything from 675).

```json
{"while_off": "0000000000000011", "while_on": "0000000000000011"}
```

Digit `b` of `while_off` says whether the drug is on in the next step when the burden is in bin
`b` and the drug is off; `while_on` says the same while it is on. Score: the step in which the
burden reaches 720, summed over the runs; 400 for a run that never does.

### `rewild-release`: release schedule for a reintroduced population

40 years, 200 runs, 60 animals in all.

```json
{"releases": [10, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0]}
```

15 whole numbers, one for each of the years 0 to 14. Up to year `y` at most `10 + 5y` animals can
have been released, and at most 60. Score: `1000 * runs with both sexes alive in year 40 + mean
size of those populations`.

## Check a strategy

```sh
node cli/frontier.mjs score dose-schedule strategy.json
node causes/frontier/verify.mjs --task causes/frontier/tasks/dose-schedule-1.json --strategy strategy.json
```

The verifier prints the verdict (`improves`, `no_gain` or `rejected` with a reason), the numbers
and `state_hash`, the sha256 of the canonical result. The result names `outcomes_sha256`, a hash of
every single run, so two verifiers agree on more than the sum. A strategy file is at most 64 KiB.

## Why the same file gives the same score everywhere

Random numbers are 32-bit integers from sfc32, seeded with the problem's version and the number of
the run. The strategy is not part of the seed. Only `+ - * /`, `Math.floor` and comparisons touch
the state; `e^-x` is a fixed series. `Math.exp`, `Math.pow`, `Math.log` and `Math.random` are not
used, and a test reads the file to make sure.

A problem never changes. A different constant or rule is a new entry in `VERSIONS` and a new task
file. A change to the shared part (`Rng`, `chance`, `binomial`, `shuffle`, `expMinus`) changes
every problem, so it needs that for all five.

## Where the models come from

The names below are the standard models that each problem simplifies. None of these sources was
looked up again while this folder was written, so check each entry against its source before the
page cites it with a link; those marked "to be verified" are the ones we are least sure of.

- Kinship and inbreeding coefficients: G. Malécot, *Les mathématiques de l'hérédité* (1948).
- Survival against inbreeding, lethal equivalents: Morton, Crow and Muller, PNAS (1956).
- Wright–Fisher sampling: Fisher (1930), Wright (1931).
- Homing gene drive as allele frequencies: Deredec, Burt and Godfray, Genetics (2008).
- Resistance formed at conversion: Unckless, Clark and Messer, Genetics (2017).
- Kill as a Hill curve of the dose: Regoes and colleagues, Antimicrobial Agents and Chemotherapy (2004). To be verified.
- Lotka–Volterra competition of sensitive and resistant cells, adaptive therapy: Gatenby, Silva, Gillies and Frieden, Cancer Research (2009); Zhang, Cunningham, Brown and Gatenby, Nature Communications (2017).
- Mate-finding Allee effect of the form `N / (N + a)`: Dennis, Natural Resource Modeling (1989). To be verified.

## Not done

- The Desk has no entry kind for these. Build it on the kind for service rounds (`worker/src/rounds.js`):
  two tables, a score that is a whole number, and `better` per task because `ark-founders` counts down.
- No minimum gain yet: any better score is `improves`. A Desk needs one per task, or one saving can be
  split into many entries.
- Scores are fitted to published runs. A second, hidden set of runs drawn after an entry closes
  (as `/world` does with drand) would tell luck from a better strategy.
