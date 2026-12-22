# OpenEvo (working title)

Distributed, reproducible evolution experiments. Contributors run small
deterministic simulations; a result counts once two different handles submit the
same sha256. MIT licensed.

**The models use standard population-genetics and ecology theory with
illustrative, uncalibrated constants. They explore qualitative regimes and are
not forecasts about Mars settlers or real oceans.**

| Path | Purpose |
|---|---|
| `sim/engine.py` | Deterministic engine, version 0.1.0 (Python 3.8+, standard library) |
| `worker/` | Cloudflare Worker + D1 Desk API, schema and 200 seed tasks |
| `cli/openevo_worker.py` | Contributor worker (standard library) |
| `tests/test_e2e.py` | End-to-end tests against a local Worker |

## Run a simulation

```sh
python sim/engine.py --scenario mars-038g-human --seed 42 --params '{"initial_pop":200,"radiation_mut_mult":2,"selection_strength":0.1,"inbreeding_depression_B":2}'
```

Windows PowerShell 5.1 strips the inner quotes; pipe the JSON instead:

```powershell
'{"warming_rate_c_per_century":4,"ph_drop":0.3,"heritability_h2":0.3,"dispersal_rate":0.1}' | python sim/engine.py --scenario ocean-plus4c --params - --seed 42
```

`state_hash` is the sha256 of the canonical JSON (sorted keys, no spaces, floats
rounded to 6 decimals) without the `state_hash` key. Rounding alone does not make
runs portable, so the engine also avoids libm functions, `random` and float
`sum()`; see the header of `sim/engine.py` before editing it.

## Run the Desk locally

Needs Node and wrangler 4.

```sh
cd worker
npx wrangler d1 execute openevo --local --file schema.sql
npx wrangler d1 execute openevo --local --file seed.sql
npx wrangler dev
```

Then, from the repository root:

```sh
python cli/openevo_worker.py --desk http://127.0.0.1:8787 --handle mygithub --max-tasks 5
```

## API

| Endpoint | Notes |
|---|---|
| `GET /desk/next?handle=&kind=compute\|evidence` | Leases a task for 20 minutes, at most 3 per handle (429). `task` is null when none is available |
| `POST /desk/beat?lease=` | Renews for 20 minutes; 410 once expired |
| `POST /desk/submit` | `{lease_id, handle, state_hash, result_json, doi_citations}`. `result_json` is the canonical JSON **string** that was hashed |
| `GET /api/summary` | Totals, progress, latest 30 submissions, top 50 contributors |
| `GET /api/phase-map?scenario=` | Verified parameter points and their phase |

Evidence tasks take `result_json` of exactly
`{"task_id":"...","verdict":"supported|contradicted|inconclusive"}` plus 1-10 DOIs,
and reach consensus on the verdict. DOIs are checked for format only.

Points: compute 10, evidence 15, discovery +25. A discovery is a verified
`adapted_stable`, `coexistence_adapted` or `bottleneck_fragile` result, or a
`trophic_shift` in which no guild was lost. It is credited to the first handle
that submitted the agreed hash.

## Known limits

- **Handles are not authenticated.** One person using two handles can satisfy
  2-of-2 consensus, or claim someone else's handle. Add GitHub sign-in and rate
  limiting before a public launch.
- Hashes of open tasks are never published, so results cannot be copied from the API.

## Tests

```sh
python tests/test_e2e.py
```

## Model sources

Lande 1976 (selection and drift on quantitative traits); Kimura 1962 (fixation
probability); Morton, Crow & Muller 1956 (inbreeding load); Garcia-Dorado 2012
(inbreeding purging); Lynch & Lande 1993 (evolution under a moving optimum);
Lotka-Volterra food-chain dynamics.
