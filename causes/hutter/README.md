# Cause: Hutter Prize

Goal: help get lossless compression of `enwik9` below 90 MB. This is an independent
project, not affiliated with the Hutter Prize; its committee alone decides awards.

Status on 2026-12-22 (check again before quoting):

| | Total size S |
|---|---|
| Last awarded record, fx2-cmix-T | 100,424,672 B |
| cmix-neif 2.0, passed testing, in public comment | 93,388,956 B |
| cmix-neif-brainfreeze, passed technical judging, not awarded yet | 92,377,889 B |
| 1% below brainfreeze: needed for the next award if it is awarded | 91,454,110 B |

Rules: <http://prize.hutter1.net/hrules.htm>. Benchmark table:
<https://mattmahoney.net/dc/text.html>.

## L1 tasks: repack a file losslessly

An entry carries fixed data, such as the weights of its transformer. The weights
sit in both the compressor and the archive, so one byte saved there counts twice.
An L1 task fixes the unpacked bytes of such a part. A submission is a smaller blob
plus the decoder that turns it back into exactly those bytes.

```sh
node causes/hutter/verify.mjs --task task.json --decoder d.wasm --blob b.bin
```

Exit code 0: exact and smaller than the baseline. 1: rejected or no gain. 2: usage.

The decoder is a WebAssembly module (Node 24 or later runs it) with **no imports**,
one memory with a declared maximum, and these exports:

| Export | Meaning |
|---|---|
| `memory` | 32-bit, unshared |
| `alloc(blob_len) -> ptr` | Where the host copies the blob |
| `decode(ptr, blob_len, out_len) -> ptr` | Returns the start of `out_len` decoded bytes |

Task file:

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and `-` |
| `target_sha256`, `target_bytes` | The exact output |
| `baseline_bytes` | Blob + decoder of the best verified submission, measured the same way |
| `copies` | How often the part counts in S (1 or 2) |
| `max_memory_mib`, `max_seconds` | Limits for one run |

`saved_bytes` = (`baseline_bytes` - blob - decoder) x `copies`.

### Published tasks

| Task | Target | Baseline |
|---|---|---|
| `tasks/hutter-weights-1.json` | Transformer weights of cmix-neif-brainfreeze, 9,530,220 B | 3,231,847 B |

The target, the baseline blob and its decoder source are in the separate GPL-3.0
repository `nullcline-hutter`. Reaching the 1% award threshold from this task alone
would take a blob about 14% smaller, so it is one contribution among several.

### What the verifier guarantees

- Sizes and hashes come from the submitted bytes. The whole module counts, custom
  sections included, so data cannot be hidden in the decoder.
- A module without imports has no files, network, clock or randomness. It also runs in
  a child process without the caller's environment, under Node's permission model.
- `result_json` has no timings, so two honest runs give the same `state_hash`.

### What it does not

- `saved_bytes` estimates the gain in S. A real entry needs the decoder ported to its
  C++ code and packed, and a full run of about 104 hours.
- The sandbox is as strong as the V8 engine in the installed Node. Keep Node updated.
- Relaxed SIMD may differ between CPUs. A decoder that uses it can fail elsewhere.
- Some weight rows can be reordered without changing the model. A task fixes one
  order, so savings from choosing another order need a separate task.

## Licences

The verifier is original work under this repository's MIT licence. The entries above
are GPL-3.0: do not copy their code here. Work derived from them belongs in a
separate GPL-3.0 repository.
