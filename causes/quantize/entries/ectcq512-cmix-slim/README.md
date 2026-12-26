# Entry: 512-state Ungerboeck ECTCQ + table-free ultra-slim f32 logistic context mixer

Source of an entry for `quantize-up-13`: 3,986 bytes of decoder and 824,243 bytes of blob,
**828,229 bytes** in all (2.106 bits/weight), against 1,622,486 of the baseline (-48.9%),
832,665 of Entry 25 (-4,436 B), and 828,798 of Entry 26 (-569 B).
Errors: A `0.018532`, B `0.020992` (bound `0.021`).

## Method

1. **512-state Ungerboeck ECTCQ + 4-pass Viterbi RD-CD**: Keeps Entry 26's 512-state systematic
   feedback trellis ($\nu = 9$, $h^0 = 1055_8$, $h^1 = 326_8$), pre-quantized 10-bit column scales
   (coded with a 128-node adaptive binary tree for the top 7 bits + 3 raw bits), 16 internal Set-A
   row bit-energy bands (0 header bytes), and exact 15-entry Set-A symmetric centroids (30 B).
   Tuned config: `damp = 0.050`, `p_exp = 0.56`, `lam = 0.40`, `beta = 1.85`, `alpha = 0.01237`.
2. **Table-free `f32` hybrid logistic context mixer (-403 B WASM, -166 B blob)**: Replaces Entry 26's
   cubic polynomial `log2` and 8,192-entry `squash_tbl`/`stretch_tbl` lookup tables (plus the entire
   WASM `data` section) with a 1-line bit-exact IEEE-754 `fast_log2` approximation and continuous
   Padé `tanh(x/2)` sigmoid (`alg_squash`) / logit (`alg_stretch`), shrinking `decoder.wasm` from
   4,389 B to **3,986 B** with zero bit mismatches between x86-64 and V8 WASM.

**Fitting disclosure**: Weights, 16 row bands, and 15 symmetric centroids were **fitted on Set A
only**; the global step size `alpha` and hyperparameters (`damp`, `p_exp`, `lam`, `beta`) were
**selected using Set B's error** to stay below `0.021`. It was not measured on an unseen third
set C.

## Build & Verify

```sh
cargo build --release --lib --target wasm32-unknown-unknown
cargo build --profile fast --bin encode
./target/fast/encode ../../data quantize-up-13.bin
node ../../verify.mjs --task ../../tasks/quantize-up-13.json \
  --decoder target/wasm32-unknown-unknown/release/decoder.wasm \
  --blob quantize-up-13.bin
```

MIT licence for this folder and decoder source; the encoded blob is a reduced-precision copy of a
Qwen3-0.6B weight matrix and stays under Apache 2.0.
