//! Shared #![no_std] 256-state Ungerboeck ECTCQ (h0=0o515, h1=0o362, d_free^2=17)
//! + 4 true bit-energy row bands + 32 col clusters -> 24 2D-mapped CDF pairs + 15 optimal symmetric centroids.

pub const ROWS: usize = 3072;
pub const COLS: usize = 1024;
pub const NU: usize = 8;
pub const N_STATES: usize = 1 << NU; // 256
pub const H0: usize = 0o515;
pub const H1: usize = 0o362;
pub const NUM_SYMS: usize = 32; // 0..=30 zigzag k in [-15..=15], 31 = escape
pub const ESC_SYM: usize = 31;
pub const N_BANDS: usize = 4;
pub const N_COL_CLUSTERS: usize = 32;
pub const N_CDFS: usize = 24;
pub const N_CENT: usize = 15; // optimal symmetric centroids for |q| = 1..=15
pub const CDF_SCALE: u32 = 4096;

#[inline(always)]
pub fn next_state(s: usize, b: usize) -> usize {
    let p = s & 1;
    (s >> 1) ^ (if p != 0 { H0 >> 1 } else { 0 }) ^ (if b != 0 { H1 >> 1 } else { 0 })
}

pub struct RangeDec<'a> {
    data: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl<'a> RangeDec<'a> {
    pub fn new_4b(data: &'a [u8]) -> Self {
        let mut d = Self { data, pos: 0, range: 0xFFFF_FFFF, code: 0 };
        for _ in 0..4 { d.code = (d.code << 8) | (d.next_byte() as u32); }
        d
    }

    #[inline(always)]
    fn next_byte(&mut self) -> u8 {
        if self.pos < self.data.len() {
            let b = unsafe { *self.data.get_unchecked(self.pos) };
            self.pos += 1;
            b
        } else { 0 }
    }

    #[inline(always)]
    fn renorm(&mut self) {
        while self.range < (1u32 << 24) {
            self.range <<= 8;
            self.code = (self.code << 8) | (self.next_byte() as u32);
        }
    }

    #[inline]
    pub fn dec_cdf(&mut self, cdf: &[u16; NUM_SYMS + 1]) -> usize {
        unsafe {
            let r = self.range >> 12;
            let mut v = self.code / r;
            if v >= CDF_SCALE { v = CDF_SCALE - 1; }
            let mut sym = 0usize;
            while (*cdf.get_unchecked(sym + 1) as u32) <= v { sym += 1; }
            let cum = *cdf.get_unchecked(sym) as u32;
            let freq = (*cdf.get_unchecked(sym + 1) - *cdf.get_unchecked(sym)) as u32;
            self.code -= cum * r;
            self.range = if sym + 1 < NUM_SYMS { freq * r } else { self.range - cum * r };
            self.renorm();
            sym
        }
    }

    #[inline]
    pub fn dec_uniform_u32(&mut self, total: u32) -> u32 {
        let r = self.range / total;
        let mut v = self.code / r;
        if v >= total { v = total - 1; }
        self.code -= v * r;
        self.range = if v + 1 < total { r } else { self.range - v * r };
        self.renorm();
        v
    }

    pub fn dec_escape_coord(&mut self) -> i32 {
        let b = self.dec_uniform_u32(256);
        let zz = if b < 255 { b } else { self.dec_uniform_u32(4096) + 255 };
        ((zz >> 1) as i32) ^ -((zz & 1) as i32)
    }
}

#[inline(always)]
pub fn f32_to_bf16(x: f32) -> u16 {
    let b = x.to_bits();
    ((b.wrapping_add(0x7fff).wrapping_add((b >> 16) & 1)) >> 16) as u16
}

#[inline(always)]
pub fn u16_to_scale(h: u16) -> f32 {
    if h == 0 { return 0.0; }
    let exp = ((h >> 11) as u32) + 99;
    let mant = ((h & 0x7ff) as u32) << 12;
    f32::from_bits((exp << 23) | mant)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn scale_to_u16(x: f32) -> u16 {
    if x <= 0.0 { return 0; }
    let b = x.to_bits();
    let exp = ((b >> 23) & 0xff) as i32;
    let e5 = (exp - 99).clamp(0, 31) as u16;
    let m11 = (((b >> 11) + 1) >> 1) & 0x7ff;
    (e5 << 11) | (m11 as u16)
}

#[inline(always)]
pub fn q_to_recon(q: i32, cent: &[f32; N_CENT + 1]) -> f32 {
    let aq = q.unsigned_abs() as usize;
    let mag = if aq <= N_CENT {
        unsafe { *cent.get_unchecked(aq) }
    } else {
        aq as f32
    };
    if q < 0 { -mag } else { mag }
}

pub fn decode_blob(blob: &[u8], out: &mut [u16]) {
    let n_rows = out.len() / COLS;
    unsafe {
        let mut off = 0usize;
        // 1. 15 symmetric reconstruction centroids for |q|=1..=15 (u16 fixed point / 4096.0 -> 30 B)
        let mut cent = [0.0f32; N_CENT + 1];
        for m in 1..=N_CENT {
            let b0 = *blob.get_unchecked(off);
            let b1 = *blob.get_unchecked(off + 1);
            *cent.get_unchecked_mut(m) = (u16::from_le_bytes([b0, b1]) as f32) * (1.0f32 / 4096.0f32);
            off += 2;
        }

        // 2. 1024 u16 column scales (2048 B)
        let mut col_scales = [0.0f32; COLS];
        for j in 0..COLS {
            let b0 = *blob.get_unchecked(off);
            let b1 = *blob.get_unchecked(off + 1);
            *col_scales.get_unchecked_mut(j) = u16_to_scale(u16::from_le_bytes([b0, b1]));
            off += 2;
        }

        // 3. 3072 2-bit row bands packed 4 per byte (768 B)
        let mut row_band = [0u8; ROWS];
        for g in 0..(ROWS / 4) {
            let byte = *blob.get_unchecked(off);
            off += 1;
            *row_band.get_unchecked_mut(4 * g) = byte & 3;
            *row_band.get_unchecked_mut(4 * g + 1) = (byte >> 2) & 3;
            *row_band.get_unchecked_mut(4 * g + 2) = (byte >> 4) & 3;
            *row_band.get_unchecked_mut(4 * g + 3) = (byte >> 6) & 3;
        }

        // 4. 1024 5-bit column clusters packed 8 into 5 bytes (640 B)
        let mut col_cluster = [0u8; COLS];
        for g in 0..(COLS / 8) {
            let mut acc: u64 = 0;
            for b in 0..5 {
                acc |= (*blob.get_unchecked(off + b) as u64) << (8 * b);
            }
            off += 5;
            for k in 0..8 {
                *col_cluster.get_unchecked_mut(8 * g + k) = ((acc >> (5 * k)) & 31) as u8;
            }
        }

        // 5. 32 x 4 ctx_map -> 0..N_CDFS-1 (128 B)
        let mut ctx_map = [[0u8; N_BANDS]; N_COL_CLUSTERS];
        for c in 0..N_COL_CLUSTERS {
            for b in 0..N_BANDS {
                *ctx_map.get_unchecked_mut(c).get_unchecked_mut(b) = *blob.get_unchecked(off);
                off += 1;
            }
        }

        // 6. N_CDFS x 2 parities varint CDF tables
        let mut cdfs = [[[0u16; NUM_SYMS + 1]; 2]; N_CDFS];
        for c in 0..N_CDFS {
            for p in 0..2 {
                let mut acc = 0u16;
                *cdfs.get_unchecked_mut(c).get_unchecked_mut(p).get_unchecked_mut(0) = 0;
                for s in 0..NUM_SYMS {
                    let b0 = *blob.get_unchecked(off);
                    off += 1;
                    let f = if b0 < 128 {
                        b0 as u16
                    } else {
                        let b1 = *blob.get_unchecked(off);
                        off += 1;
                        (((b0 & 0x7f) as u16) << 8) | (b1 as u16)
                    };
                    acc += f;
                    *cdfs.get_unchecked_mut(c).get_unchecked_mut(p).get_unchecked_mut(s + 1) = acc;
                }
            }
        }

        // 7. Decode column by column along 256-state ECTCQ trellis
        let mut rc = RangeDec::new_4b(blob.get_unchecked(off..));
        for j in 0..COLS {
            let cc = *col_cluster.get_unchecked(j) as usize;
            let s_j = *col_scales.get_unchecked(j);
            let mut state: usize = 0;
            for r in 0..n_rows {
                let p = state & 1;
                let rb = *row_band.get_unchecked(r) as usize;
                let cid = *ctx_map.get_unchecked(cc).get_unchecked(rb) as usize;
                let cdf = cdfs.get_unchecked(cid).get_unchecked(p);
                let sym = rc.dec_cdf(cdf);
                let k = if sym < ESC_SYM {
                    ((sym >> 1) as i32) ^ -((sym & 1) as i32)
                } else {
                    rc.dec_escape_coord()
                };
                let q = (k << 1) + (p as i32);
                let b = (k & 1) as usize;
                state = next_state(state, b);
                *out.get_unchecked_mut(r * COLS + j) = f32_to_bf16(q_to_recon(q, &cent) * s_j);
            }
        }
    }
}
