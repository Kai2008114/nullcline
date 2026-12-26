# Cause: pack half a second from a brain probe

Two main tasks on one recording. `probe-exact-1` asks for a smaller decoder and blob that restore
the target exactly; the interface and the checks are in [../hutter/README.md](../hutter/README.md).
`probe-near-1` asks for the same recording with every number at most 2 away from the original.

```sh
node causes/probe/rebuild.mjs target.bin
node causes/probe/rebuild.mjs start.bin warmup-probe-1k
node causes/probe/verify.mjs --task causes/probe/tasks/probe-near-1.json --decoder d.wasm --blob b.bin
```

## The target

Half a second from a Neuropixels 1.0 probe in the brain of a mouse, recorded by the International
Brain Laboratory: 15,000 instants at 30,000 per second, 384 channels each. The file has 11,520,000
bytes: one row per instant, 384 numbers per row, each a signed 16-bit number with the low byte
first. One step of a number is 2.34375 microvolts. The numbers lie between -353 and 165.

It is the file `ephys-compression/ibl-np1/CSHZAD026_2020-09-04_probe00/traces_cached_seg0.raw` of
the Allen Institute's compression benchmark, bytes 1,382,400,000 to 1,393,919,999, which is the
half second that starts 60 seconds into the recording. We had measured compressors on the four
seconds from that point, on all 16 recordings of the benchmark, before we fixed this piece.

## The two tasks

| Task | The output has to | Start |
|---|---|---|
| `probe-exact-1` | equal the target, byte for byte | 2,985,533 bytes |
| `probe-near-1` | be 5,760,000 numbers, each at most 2 away from the target's | 1,431,569 bytes |

Two steps are 4.6875 microvolts. The verifier of `probe-near-1` compares whole numbers, so two
people always get the same answer. An entry may use the allowed difference any way it likes.

## The warm-up

`warmup-probe-1k` asks for the first 1,000 instants, 768,000 bytes, exactly. Decoder and blob
together may have at most 389,999 bytes. From one instant to the next no channel of this piece moves
by more than 127 steps, so one byte per number does it: 384,000 bytes, which leaves 5,999 for a
decoder that adds them up. Solutions stay private.

## The baseline

| Exact | Bytes | Bits per number |
|---|---|---|
| Target | 11,520,000 | 16 |
| `xz -9e` | 4,519,100 | 6.277 |
| WavPack, level 3 (wavpack-numcodecs 0.3.3) | 3,158,878 | 4.387 |
| Baseline: 2,658 decoder + 2,982,875 blob | 2,985,533 | 4.147 |

| Within 2 | Bytes | Bits per number |
|---|---|---|
| Rounded to multiples of 5, then `xz -9e` | 2,316,236 | 3.217 |
| Rounded to multiples of 5, then WavPack, level 3 | 1,917,846 | 2.664 |
| Baseline: 2,658 decoder + 1,428,911 blob | 1,431,569 | 1.988 |

The rows above the baselines count no decoder. `baseline/` predicts every number from the 8 before
it on its channel, from the six nearest channels one instant earlier, and from nearby channels at
the same instant where the decoder already has them: the channels are coded in four passes, so
that three in four have such neighbours on both sides. The weights are fitted to the piece and
stored in the blob. What is left is coded bit by bit by a range coder whose chances adapt to how
large the channel's recent leftovers were. For `probe-near-1` the encoder first rounds every
number to the nearest multiple of 5, and the same decoder multiplies by the blob's first byte.

```sh
cd causes/probe/baseline
cargo build --release --lib --target wasm32-unknown-unknown
cargo run --release --bin encode -- ../../../target.bin exact.bin
cargo run --release --bin encode -- ../../../target.bin within-2.bin 2
```

Another compiler version may give a decoder of a slightly different size.

## Ideas that the baseline does not have

- Rounding first is the simplest way to use the allowed difference. A coder that picks, inside
  the allowed range, the value that is cheapest to code has more freedom.
- The probe reads its channels in groups, a few at a time, not all at once. A model of that order
  is public: <https://github.com/rly/muxpred>, a lossless codec for these probes, reports that it
  helps. Its code has its own licence; read it for the idea, and write your own.
- The weights are fixed for the whole piece and cost 15,360 bytes. Weights that adapt cost nothing.
- Spikes show up on several channels at once, so a channel's neighbours say when a large leftover
  is likely.

## What a win means, and what it does not

It is practice: one piece of one recording, chosen for this project, so no published number can be
compared with it. Published work on whole recordings exists: Buccino et al., "Compression
strategies for large-scale electrophysiology data", bioRxiv 10.1101/2023.05.22.541700.

- The recording is from a mouse. Nothing here is a medical device or was tested as one.
- Staying within 2 steps says nothing certain about what a later analysis finds. On two simulated
  recordings of the same benchmark, with known spikes, we saw no loss of spikes with a simple
  detector at much larger differences. A simple detector is not a spike sorter, and simulated
  spikes are easier to find than real weak ones.
- A decoder may be tuned to this one piece. A small file here does not show that the method does
  as well on another recording, or that it is fast enough for a device.

## Source and terms

Allen Institute for Neural Dynamics - Extracellular Electrophysiology Compression Benchmark,
accessed on 2026-12-26 from <https://registry.opendata.aws/allen-nd-ephys-compression>, licence
CC BY 4.0. The recording in its folder `ibl-np1` was made by the International Brain Laboratory,
which shares its data under CC BY 4.0: <https://www.internationalbrainlab.com/data>. The target is
an unchanged part of that file; the baseline blobs here are encodings of it. This project is not
affiliated with the Allen Institute or the International Brain Laboratory, or endorsed by them.
The code here is under this repository's MIT licence; the data keep their own.
