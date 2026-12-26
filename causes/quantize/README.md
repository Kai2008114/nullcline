# Cause: shrink a layer of Qwen3 within an error bound

The main task is `quantize-up-13`: a decoder and blob, as small as possible, whose output is a weight
matrix of the open model [Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B) that need not be exact,
only close enough. This is what quantization does to every large model that runs on a phone or a laptop.

```sh
node causes/quantize/verify.mjs --task causes/quantize/tasks/quantize-up-13.json --decoder d.wasm --blob b.bin
```

The decoder has the interface of the Hutter tasks, in [../hutter/README.md](../hutter/README.md). Its
output is the matrix as bfloat16, little-endian, row by row: 3,072 rows of 1,024 weights, 6,291,456 bytes.

## The rule

The matrix W is `model.layers.13.mlp.up_proj.weight`. On an input x, a vector of 1,024 numbers, the
layer computes W x. For a decoded matrix W', the verifier measures how much that output changes,
relative to its size, added up over many real inputs:

```
error = sum over inputs x of |W' x - W x|^2  /  sum over inputs x of |W x|^2
```

It does that for two sets of inputs, A and B. Each is what the model itself computed in front of this
layer while it read six public books, 24,576 tokens per set; the books of A and B are different. Both
errors have to be at most `max_error`, 0.021. That is just above what the baseline reaches: plain
rounding to 4 bits. So the task asks for the quality of 4-bit rounding in fewer bytes.

The verifier does not need the inputs, only their second moments: for each set, the mean of x x^T, a
1,024 x 1,024 matrix S. Then error = sum over rows r of d_r S d_r^T / sum over rows of w_r S w_r^T,
where d_r is row r of W' - W. It computes this in float64 and in a fixed order, so every computer gets
the same number. An output with an infinite or NaN weight is rejected.

## The files

| File | What it is |
|---|---|
| `data/reference.bin` | W, 6,291,456 bytes, copied unchanged from `model.safetensors` of revision `c1899de2` |
| `data/moments-a.bin`, `data/moments-b.bin` | S for each set: the upper triangle, row by row, as float32 |
| `moments.py` | How the two moment files were made, from the model and the books |
| `baseline/` | The baseline: encoder and decoder in Rust |

Set A is made of Pride and Prejudice, Moby Dick, Frankenstein, War and Peace, 西遊記 and Les trois
mousquetaires. Set B is made of The Adventures of Sherlock Holmes, A Tale of Two Cities, Alice's
Adventures in Wonderland, Ulysses, 紅樓夢 and Faust. All are from Project Gutenberg. Eight windows of
512 tokens are spread over each book.

To check that the model was run right, the same code ran all 28 layers on a window of Pride and
Prejudice: it predicts the next token with a loss of 3.72 nats, and its first guess is right 30.5% of the
time, which is what a model of this size does.

## The baseline

| | Bytes | Bits per weight | Error A | Error B |
|---|---|---|---|---|
| Target, bfloat16 | 6,291,456 | 16 | 0 | 0 |
| Baseline: 470 decoder + 1,622,016 blob | 1,622,486 | 4.13 | 2.074e-2 | 2.034e-2 |

`baseline/` rounds every 128 weights of a row to 16 steps of one scale: the largest weight of the group
divided by 7. It stores the scale as bfloat16 and the steps as 4 bits each.

```sh
cd causes/quantize/baseline
cargo build --release --lib --target wasm32-unknown-unknown
cargo run --release --bin encode -- ../data/reference.bin 3072 quantize-up-13.bin
```

## The warm-up

`warmup-quantize-16` asks for the first 16 rows only, with the same bound, in at most 8,999 bytes.
The baseline gets there with 8,918 (`... encode -- ../data/reference.bin 16 warmup-quantize-16.bin`), so
it is a first run through every step. Solutions stay private.

## How much room there is

We measured what better known rules reach under the same bound, without building a decoder for them.
Their sizes are those of the codes alone, as an ideal entropy coder would write them, plus one step size
per row; a real entry also needs a decoder. Error C is measured on a third set of six other books, made
the same way by `moments.py` and used for nothing else: it shows how a method does on text that it never
saw.

| Rule | Error A | Error B | Error C | Bytes |
|---|---|---|---|---|
| Plain 4-bit rounding, the baseline | 0.0207 | 0.0203 | 0.0209 | 1,622,486 |
| Rounding to one step per row, entropy coded | 0.0210 | 0.0206 | 0.0211 | 1,317,133 |
| [GPTQ](https://arxiv.org/abs/2210.17323), fitted on A, entropy coded | 0.0181 | 0.0210 | 0.0213 | 978,782 |
| GPTQ, fitted on A and B together | 0.0210 | 0.0209 | 0.0233 | 948,704 |
| Best entry so far (entry 27, decoder included), fitted on A, step chosen on B | 0.0185 | 0.0210 | 0.0214 | 828,229 |

So a known method already saves about 40%. The best entry, measured on C on 2026-12-26, is 1.7% over the bound there: about as accurate as GPTQ on new text, in about 15% fewer bytes. Vector quantization, trellis codes, outliers kept apart and
low-rank corrections were not tried here.

Fitting to the public moments helps more than it should, and this is the weak point of the task. GPTQ
fitted on A has a 14% lower error on A than on B; on C its error is only 1.4% higher than on B, so the set
it did not use kept it honest. Fitted on both, it saves another 3% and passes, but on C its error is 11%
over the bound. So an entry that fits both sets is a little worse on new text than its numbers say.
Moments from many more tokens would shrink that gap; they would come as a new task, because a published
task never changes. An entry that says which set it fitted, if any, helps the next reader. Both sets
also share three directions in which the inputs almost never point, so a row can move along them at
almost no cost on either set; the gain is small, and it is the same weakness seen from another side.

## What a win means

It is practice. Nobody publishes results for this one matrix, so there is no outside record to beat.
What carries over is the method: a rule that keeps the error of 4-bit rounding in fewer bits would
shrink whole models as well. The moments are public, and a method that fits them too closely gains
here more than it would on text that nobody measured.

## Source and terms

Qwen3-0.6B is by the Qwen team of Alibaba Cloud, under the Apache License 2.0, which is copied in
`data/LICENSE-Qwen3`. `data/reference.bin` is part of that model and stays under that licence, and so does
the blob of an entry, which holds a copy of it with less precision. The rest of this folder, and the
source of a decoder, are under this repository's MIT licence. The books are in the public domain in the
United States; only numbers computed from them are stored here. This project is not affiliated with
Alibaba Cloud or Project Gutenberg, nor endorsed by them.
