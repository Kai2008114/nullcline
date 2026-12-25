# Cause: pack 10 million letters of human DNA

The main task is `dna-chr21-1`: a smaller decoder and blob that restore the target exactly.
The interface and the checks are in [../hutter/README.md](../hutter/README.md).

```sh
node causes/dna/rebuild.mjs target.txt
node causes/dna/rebuild.mjs start.txt warmup-dna-16k
```

## The target

Bases 20,000,001 to 30,000,000 of human chromosome 21 in the reference genome GRCh38.p14, NCBI
accession `NC_000021.9`: 10,000,000 bytes, each `A`, `C`, `G` or `T` in upper case, without a line
feed. The stretch has no unknown bases (`N`). It was fixed by its round coordinates before anything
was measured on it.

| Base | Count |
|---|---|
| A | 3,180,615 |
| C | 1,824,699 |
| G | 1,823,389 |
| T | 3,171,297 |

## The warm-up

`warmup-dna-16k` asks for the first 16,384 bases. Decoder and blob together may have at most 4,999
bytes. Two bits per base need 4,096, which leaves 903 for a decoder that unpacks them. Solutions stay
private.

## The baseline

| | Bytes | Bits per base |
|---|---|---|
| Target | 10,000,000 | 8 |
| Two bits per base | 2,500,000 | 2 |
| `xz -9e` | 2,377,948 | 1.902 |
| Baseline: 826 decoder + 2,362,017 blob | 2,362,843 | 1.890 |
| [GeCo3](https://github.com/cobilab/geco3), level 16 | 2,142,862 | 1.714 |
| [JARVIS3](https://github.com/cobilab/jarvis3), level 36 | 2,079,495 | 1.664 |

The last two are compressors made for DNA, measured on 2026-12-25 by `rivals.sh` on a Linux runner of GitHub
Actions (workflow `rivals`): GeCo3 at commit `6d5c4f4` with levels 1 to 16, JARVIS3 at commit `519b431` with
levels 20 to 39, each output unpacked again and compared with the target. The table has the smallest of each.
Two runs gave exactly these sizes. A third, on another machine, was stopped by the runner before it finished: its
GeCo3 sizes differed from them by up to 91 bytes at the same level, so read the last digits of that line as one
machine's.
These are the sizes of their output alone: an entry also counts its decoder, has 300 seconds and 1,024 MiB, and
may not import anything. So the baseline is behind what is known, by about 283,000 bytes, and an entry that
gets below 2,079,495 bytes is ahead of both tools on this stretch.

`baseline/` counts what followed the last 11 bases so far, on both strands of the double helix, and
feeds that to a binary range coder. It knows nothing else.

```sh
cd causes/dna/baseline
cargo build --release --lib --target wasm32-unknown-unknown
cargo run --release --bin encode -- ../../../target.txt blob.bin
```

Another compiler version may give a decoder of a slightly different size.

## How much room there is

Human DNA packs badly, and it is better to know that before you start. We measured a larger model that
mixes 16 context lengths, up to 24 bases, with repeats on both strands. Its predictions add up to
2,150,743 bytes, 9% below the baseline. That is an estimate: no decoder was built for it, and it is no
entry. Four variants of it came within 0.2% of each other, so past that point expect small gains.

Ideas that this model did not have:

- known repeat families such as Alu and L1, which make up a large part of the genome, as a small
  dictionary in the blob
- matches that tolerate inserted and deleted bases
- parameters tuned on the whole sequence and stored in the blob, since the encoder may read it many times

## What a win means

It is practice. This is one stretch of one genome, chosen for this project, so no published result can
be compared with it; the two tools above were measured on it here. A reference genome is stored once, so the bytes saved here do not relieve anybody's
storage. What can carry over is the model.

## Source and terms

Genome Reference Consortium, GRCh38.p14, from NCBI's nucleotide database. NCBI places no restrictions on
the use of the data, and points out that some submitters may claim rights in what they sent:
<https://www.ncbi.nlm.nih.gov/home/about/policies/>. The reference is a mosaic of several anonymous
donors. This project is not affiliated with NCBI or endorsed by it. The code here is under this
repository's MIT licence; the data are not ours to license.
