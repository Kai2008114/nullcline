# Entry: predict each station from its neighbours

An entry for `climate-ushcn-1`, 1,381,580 bytes in all: 13,425 decoder + 1,368,155 blob.
The baseline has 1,998,691.

The decoder (`src/model.rs`) goes month by month over all stations.

1. **Map.** The blob gives each station a seasonal curve and a place on a map on which
   stations with similar weather are close. Correlation falls with distance there, which
   gives the best weights for the 32 nearest stations already decoded in the same month.
2. **Corrections.** Two recursive least squares fits per station learn how its weights
   differ from the map's; a third one learns its own lasting errors.
3. **Size of the error.** From the station, the month, the flags and how wrong the
   predictions for its neighbours were this month.
4. **Rounding.** Except for the recent values without a source flag, temperatures are
   multiples of 0.05 °F. In hundredths of a degree Celsius some residues modulo 25 are
   therefore far more common, and below zero they are other ones.
5. **Mixing.** Four predictions are mixed for each binary decision. Flags and gaps use
   context mixing.

| Part of the blob | Bytes |
|---|---|
| Temperatures | 1,242,146 |
| Flags | 92,678 |
| Gaps in the records | 26,806 |
| Station numbers, curves and map | 6,517 |

Tried without gain: correlations learned from the data instead of the map, 4 or 5 map
dimensions, separate correlations by season, and coding backwards in time.

```sh
cd causes/climate/entry
cargo build --release --lib --target wasm32-unknown-unknown
python fit.py ../../../target.bin params.f32     # optional, needs numpy
cargo run --release --bin encode -- ../../../target.bin params.f32 blob.bin
```

`params.f32` is the fit that the blob was made from; another numpy may give a slightly
different one. Decoding takes about 50 seconds on a laptop and 49 MiB.
