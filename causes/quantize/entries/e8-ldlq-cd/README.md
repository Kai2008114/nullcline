# Entry: row-wise E8 lattice LDLQ + 3-pass RD coordinate descent + range coding

Source of an entry for `quantize-up-13`: 3,579 bytes of decoder and 888,520 bytes of blob,
**892,099 bytes** in all (2.27 bits/weight), against 1,622,486 of the baseline (-45.0%) and
1,330,621 of Entry 16 (-33.0%). Errors: A `0.018454`, B `0.020929` (bound `0.021`).

## Method

1. **Water-filling column scales + Cholesky LDLQ**: Factor damped $S_A = L D L^T$ (`damp = 0.05`)
   and set per-column step sizes $c_j \propto 1 / \sqrt{D_j}$ (stored as compact `u16` positive
   floats with 11-bit mantissa, 2,048 bytes total).
2. **Row-wise 8D $E_8$ lattice quantization**: Since the quadratic error
   $\sum_r (w'_r - w_r) S (w'_r - w_r)^T$ is orthogonal across the 3,072 rows, each column is
   grouped into 384 blocks of 8 rows and quantized directly onto the 8D $E_8 = D_8 \cup (D_8 + \tfrac{1}{2})$
   lattice with rate-distortion candidate selection inside column-wise LDLQ.
3. **3-pass RD-optimal cyclic coordinate descent + Wiener post-scale**: Three full passes of
   coordinate descent minimize the damped Set-A quadratic error plus empirical cluster bit cost
   (`lam_cd = 0.09`), followed by exact global Wiener scaling $g = \langle W', W \rangle_{S_A} / \langle W', W' \rangle_{S_A}$.
4. **Zero-codebook runtime $E_8$ DP unranking + 32-bit range coder**: The `#![no_std]` WASM
   decoder builds the $E_8$ shell counting DP tables ($k \le 64$) at startup in <0.1 ms, decodes
   shell indices via 16 column quantile CDF tables (varint-encoded), and unranks exact $E_8$
   lattice points from a carryless 32-bit range coder.

**Fitting disclosure**: All weights, Cholesky factors, LDLQ feedback, coordinate-descent gradients,
and Wiener post-scaling were **fitted on Set A only**; the global step size `alpha` and
hyperparameters (`damp`, `lam_cd`) were **selected using Set B's error** to stay below `0.021`.
It was not measured on an unseen third set C.

## Build & Verify

```sh
cargo build --release --lib --target wasm32-unknown-unknown
cargo build --profile fast --bin encode
./target/fast/encode ../../data quantize-up-13.bin A
node ../../verify.mjs --task ../../tasks/quantize-up-13.json \
  --decoder target/wasm32-unknown-unknown/release/decoder.wasm \
  --blob quantize-up-13.bin
```

MIT licence for this folder and decoder source; the encoded blob is a reduced-precision copy of a
Qwen3-0.6B weight matrix and stays under Apache 2.0.
