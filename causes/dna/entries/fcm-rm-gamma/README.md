# Entry: 10 fwd+RC FCMs + 2 TM + 4-way un-capped CpG-aware RM + gamma-Bayes mixture

Source of an entry for `dna-chr21-1`: 11,226 bytes of decoder and 2,163,618 bytes of blob,
**2,174,844 bytes** in all (1.731 bits/base), saving **187,999 bytes** against the baseline
(2,362,843 B) and **203,104 bytes** against `xz -9e` (2,377,948 B).
Verified in 157 s (limit 300 s, max memory 1,024 MiB).

## Method

1. **10 forward + reverse-complement Finite-Context Models (FCMs)**: Exact direct tables for
   `k = 1, 3, 5, 7, 9, 11, 12` (including 64 MB collision-free `k = 12`) plus 8M-slot 16-bit-tagged
   hash tables for `k = 14, 17, 21`. Unseen contexts back off to a running AT-rich global prior.
2. **2 Tolerant FCMs (`TM14`, `TM17`)**: Share hash tables with `h14`/`h17` and skip single SNP
   mismatches via parallel predicted-base shift registers.
3. **4 Repeat Models (`k = 10, 12, 15, 19`)**: 2-way (`k = 10, 19`) and 4-way (`k = 12, 15`)
   forward/reverse-complement position caches with up to 16 active pointers per tier, un-capped
   exact probability `(hits + 0.12) / (hits + misses + 0.24)` up to `0.9985`, CpG transition-aware
   SNP miss bias (`A↔G`, `C↔T` = 62%), and 1-bp indel recovery on strong pointers.
4. **Dual-timescale `gamma`-forgetting Bayes mixture + 4-symbol range coder**: Combines fast
   (`gamma = 0.88`) and slow (`gamma = 0.965`) log-odds mixtures using bit-exact IEEE-754 `f32`
   `fast_log2`/`fast_exp2` (zero `libm`, zero tables) fed into a 4-symbol 32-bit carryless range
   coder.

## Build & Verify

```sh
cargo build --release --lib --target wasm32-unknown-unknown
cargo build --profile fast --bin encode
./target/fast/encode ../../target.txt blob.bin 10000000
node ../../hutter/verify.mjs --task ../../tasks/dna-chr21-1.json \
  --decoder target/wasm32-unknown-unknown/release/decoder.wasm \
  --blob blob.bin
```

MIT licence for this folder and decoder source; the encoded blob encodes GRCh38.p14 `NC_000021.9`
bases 20,000,001–30,000,000 (NCBI public domain/terms).
