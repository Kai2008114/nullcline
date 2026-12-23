# Cause: pack a century of US temperatures

The main task is `climate-ushcn-1`: a smaller decoder and blob that restore the target exactly.
The interface and the checks are in [../hutter/README.md](../hutter/README.md).

```sh
node causes/climate/rebuild.mjs target.bin
node causes/climate/rebuild.mjs station.bin warmup-ushcn-station
```

## The warm-up

`warmup-ushcn-station` asks for 137 of the target's lines, 17,125 bytes: station `USH00381549`, 1871
to 2007. Decoder and blob together may have at most 4,999 bytes. The baseline below gets there: its
`encode` turns `station.bin` into a blob of 2,235 bytes, and its decoder of 2,544 bytes restores it. That
is a first run through every step; the rest is a smaller decoder or a better guess. Solutions stay private.

## The target

The 1,218 station files of NOAA's U.S. Historical Climatology Network, version
2.5.5.20261222, average temperature, unadjusted ("raw"), joined in order of file name.
NOAA replaces the download almost daily, so this copy is frozen here; the original was
`ushcn.tavg.latest.raw.tar.gz`, sha256
`8d168c15b32764b1b2fd6d9bbf8bbd95547e1a0f5e6ca7965a9855ac2c4d088e`.

131,275 lines of 125 bytes, one per station and year:

| Bytes, from 0 | Meaning |
|---|---|
| 0-10 | Station: `USH00` and six digits |
| 12-15 | Year |
| 16 + 9m to 21 + 9m | Month m (0-11): hundredths of a degree Celsius, `-9999` if missing |
| 22 + 9m to 24 + 9m | Three flags: days missing, quality check, source |
| 124 | Line feed |

NOAA's [readme](https://www.ncei.noaa.gov/pub/data/ushcn/v2.5/readme.txt) explains the flags.

## The baseline

| | Bytes |
|---|---|
| Target | 16,409,375 |
| `xz -6` | 3,052,408 |
| Baseline: 2,544 decoder + 1,996,147 blob | 1,998,691 |

`baseline/` predicts each month from the station's own past: the mean of that month so far
plus a quarter of the last departure, then an adaptive binary range coder. It never looks
at another station, although nearby stations share much of their weather.

```sh
cd causes/climate/baseline
cargo build --release --lib --target wasm32-unknown-unknown
cargo run --release --bin encode -- ../../../target.bin blob.bin
```

Another compiler version may give a decoder of a slightly different size.

## Source and terms

Cite the data as USHCN version 2.5.5.20261222 and Menne, M.J., C.N. Williams, and R.S.
Vose, 2009: The United States Historical Climatology Network monthly temperature data,
version 2. Bulletin of the American Meteorological Society, 90, 993-1007. The data come from NOAA, an agency of the US government. This project is not
affiliated with NOAA or endorsed by it. The code here is under this repository's MIT
licence; the data are not ours to license.

The unadjusted series contain station moves and changes of instrument. Do not read
climate trends from them directly.
