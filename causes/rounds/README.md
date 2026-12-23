# Service rounds

An entry is one plan as a JSON file: which sites are bases, and which sites each round visits, in
order. `verify.mjs` adds up the distance in whole metres. Fewer metres are better, and nothing else counts.

```json
{ "bases": [3021, 77], "rounds": [[5, 9, 12], [40, 38]] }
```

- A site is a line number of the task's site file, counted from 1. Bases are sites too.
- Every site is on exactly one round, also a site that is a base.
- A round starts at a base, visits at most `max_stops` sites and returns to the same base. The
  verifier takes the base that makes the round shortest, so the plan does not name it.
- A plan has at least one base and at most as many as the task allows.
- A distance is the straight line between two sites, rounded to the nearest metre.

```sh
node causes/rounds/start.mjs electronics 4 12 > plan.json
node causes/rounds/verify.mjs --task causes/rounds/tasks/rounds-electronics.json --plan plan.json
```

## Tasks

| Task | Sites | Bases | Stops a round | Start |
|---|---|---|---|---|
| `warmup-rounds-hsinchu` | 77 | 2 | 8 | reach 58,500 m |
| `rounds-electronics` | 851 | 4 | 12 | 3,296,843 m |
| `rounds-taiwan` | 4,584 | 6 | 12 | 15,665,657 m |

An entry has to be at least 100 metres shorter than the best one. For the warm-up, reaching the
number is enough.

The start of the two large tasks is what `start.mjs` finds: bases in the middle of clusters, then the
savings method of Clarke and Wright (1964). For the warm-up it finds 58,799 m, which is not quite
enough. **The starts can be beaten.** In a trial, a search that takes a few neighbouring rounds
apart and puts them together again (Christiaens and Vanden Berghe, 2020) reached about 15,121,000 m
and 3,157,000 m within some minutes. Runs with other random numbers ended with other bases and other
lengths, so these are not the shortest either. Nobody knows how short a plan can be.

These are our own tasks, so there is no published record to beat. For the plain problem with one
depot, [CVRPLIB](https://galgos.inf.puc-rio.br/cvrplib/en/) collects the records.

## Limits and reasons for a rejection

A file may have 256 KiB, for the warm-up 16 KiB.

`too_large`, `bad_json`, `bad_plan` (not the two lists above, an empty round, or too many bases), `bad_base`,
`bad_site`, `too_many_stops`, `visited_twice`, `site_missing`, `timeout`, `out_of_memory`.

## Where the sites come from

`worker/public/rounds/*.txt`, one site a line: metres east and north on Taiwan's grid (TWD97 / TM2 zone 121).
`sites.py` made them in December 2026 from two open datasets, by joining them on the number of the factory:

- 環境部資源循環署 (Resource Circulation Administration, Ministry of Environment), 2026,
  [環境保護許可管理系統(暨解除列管)對象基本資料](https://data.gov.tw/dataset/118447), as downloaded in November 2026
- 經濟部產業發展署 (Industrial Development Administration, Ministry of Economic Affairs), 2026,
  [登記工廠名錄](https://data.gov.tw/dataset/6569), list of November 2026

The Open Data is made available to the public under the Open Government Data License, version 1.0. Users can make use of
it when complying to the condition and obligation of its terms: <https://data.gov.tw/license>

The files hold positions and nothing else: no name, no address, no number of a register.

What they are not:

- **Not all factories.** Of 101,664 in operation, 4,870 have a usable position in the first dataset. It lists
  places with environmental permits, so industries with more of those are over-represented. Sites at
  the same position count once.
- **Not roads.** A straight line crosses mountains and water. A short plan here is not a schedule for real vans.

A published task never changes, and neither does a site file: the task names it by sha256.
