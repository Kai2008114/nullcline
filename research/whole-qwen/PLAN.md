# Whole Qwen3-0.6B: 4-bit quality in fewer bytes?

Written 2026-12-25, before any perplexity was measured.

**Question.** One layer (`quantize-up-13`) fits in about 2.3 bits a weight with the output error of plain 4-bit
rounding. Does the whole model keep its perplexity when every layer is stored that way?

**Variants**, each quantizing all 196 matrices of the 28 layers, first layer first, with moments taken from the model
as quantized so far. The embedding (26% of all weights, also the output layer) has 4 bits in all of them.
- `fp`: the original
- `rtn4`: 4 bits, 128 weights a group, the rule of the baseline
- `z`: LDLQ, whole-number steps, entropy coded; each matrix has the error on set A that rtn4 has there
- `e8`: the same with the E8 lattice

**Text.** Moments: books of set A. Perplexity: books of set C and the first 40 windows of 2,048 tokens of WikiText-2 raw
test, neither used for fitting.

**Go on only if** on both texts the loss of `e8` is at most that of `rtn4` plus 0.01 nats, and its layers take at most
2.6 bits a weight. Otherwise stop, and write down why.
**Before anything is published as news** it also has to beat, at equal file size, a method people use (GGUF Q3/Q4 with an
importance matrix) and one from papers (QTIP or LLVQ). Beating our own rtn4 is not news.

Sizes are ideal codes without tables or decoder until a real file exists.
Known on up_proj 13 (`check_one.py`): z 939,685 B, e8 897,462 B, so E8 itself gives 4.5%; the rest comes from LDLQ,
steps by column and entropy coding, all known methods.
