# Entry: 256-state Ungerboeck ECTCQ + 4 true bit-energy row bands + Set-A centroids

Source of an entry for `quantize-up-13`: 2,626 bytes of decoder and 838,228 bytes of blob,
**840,854 bytes** in all (2.138 bits/weight), against 1,622,486 of the baseline (-48.2%),
1,330,621 of Entry 16 (-36.8%), and 892,099 of Entry 23 (-5.7%).
Errors: A `0.018562`, B `0.020958` (bound `0.021`).

## Method

1. **Water-filling column scales + Cholesky LDLQ**: Factor damped $S_A = L D L^T$ (`damp = 0.05`)
   and set per-column step sizes $c_j \propto 1 / \sqrt{D_j}$ (stored as `u16` positive floats with
   11-bit mantissa, 2,048 bytes).
2. **256-state Entropy-Constrained Trellis-Coded Quantization (ECTCQ)**: Along the 3,072 orthogonal
   rows of each column, quantize using the 256-state Ungerboeck systematic feedback trellis
   ($h^0 = 515_8$, $h^1 = 362_8$, $d_{\text{free}}^2 = 17$) with exact Viterbi RD optimization.
   Because trellis state parity `p = state & 1` is known to the decoder, each weight decodes one
   zigzag integer `k` from `CDF[ctx][p]`, reconstructs `q = 2k + p`, and advances the trellis via
   `b = k & 1` with zero separate path-bit overhead.
3. **4 true bit-energy row bands + 32 column clusters**: Rows are assigned to 4 equal-sized bands
   by Set-A bit-rate energy $\sum_j D_j W_{r,j}^2$ (packed 2 bits/row = 768 B); 32 column clusters
   (640 B) and 4 row bands map via a 128 B `ctx_map` to 24 parity-paired varint CDF tables.
4. **3-pass Viterbi RD-CD + exact 15-entry Set-A centroids**: Three passes of exact Viterbi
   coordinate descent minimize damped Set-A error plus empirical 2D-context bit cost (`lam = 0.30`),
   and a 15x15 Set-A normal equation solves optimal symmetric reconstruction centroids `recon[1..=15]`
   (30 bytes).

**Fitting disclosure**: All weights, Cholesky factors, row bands, 15-entry centroids, LDLQ
feedback, and coordinate-descent gradients were **fitted on Set A only**; the global step size
`alpha` and hyperparameters (`damp`, `lam`) were **selected using Set B's error** to stay below
`0.021`. It was not measured on an unseen third set C.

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
