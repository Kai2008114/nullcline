# Entry: mixed 2, 3 and 4 bits with fitted scales

Source of an entry for `quantize-up-13`: 413 bytes of decoder and 1,330,208 bytes of blob, 1,330,621 in all,
against 1,622,486 of the baseline. Errors: A 0.020990, B 0.020863; the bound is 0.021.

Like the baseline, it rounds every 128 weights of a row with one scale. Two things differ:

- The scale of a group is not its largest weight divided by the top step. `encode.mjs` tries 21 scales from 0.5
  to 1.0 times that and keeps the one with the smallest error inside the group's own block of the moments.
  That alone lets most groups do with 3 bits.
- Each group has 2, 3 or 4 bits a weight. Starting from 4 bits everywhere, the encoder moves the cheapest
  groups down one step at a time for as long as both errors stay under 0.02099. 18,170 of 24,576 groups end at
  3 bits, 34 at 2 and 6,372 at 4. The top two bits of the group's 16-bit scale hold the choice.

**It is fitted to both sets, A and B.** The scales and the choice of bits use the public moments of both, so on
text that nobody measured this entry is somewhat worse than its numbers say; the cause's README explains why.
It was not measured on a third set. The codes are not entropy coded, and no error is passed on from one
weight to the next as GPTQ does; both are open.

```sh
cargo build --release --lib --target wasm32-unknown-unknown
node encode.mjs ../../data/reference.bin ../../data/moments-a.bin ../../data/moments-b.bin 3072 quantize-up-13.bin search
node ../../verify.mjs --task ../../tasks/quantize-up-13.json --decoder target/wasm32-unknown-unknown/release/decoder.wasm --blob quantize-up-13.bin
```

The encoder takes about two minutes. MIT, like the rest of this folder; the blob is a copy of a Qwen3-0.6B
matrix with less precision and stays under Apache 2.0.
