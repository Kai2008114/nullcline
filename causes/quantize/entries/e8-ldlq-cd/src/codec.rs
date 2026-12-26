//! Shared #![no_std] E8 lattice DP unranking + carryless 32-bit range decoder (panic-free WASM).

pub const ROWS: usize = 3072;
pub const COLS: usize = 1024;
pub const BLOCKS_PER_COL: usize = ROWS / 8; // 384
pub const K_MAX: usize = 64;
pub const ESC_SYM: usize = K_MAX + 1; // 65
pub const NUM_SYMS: usize = K_MAX + 2; // 66 (0..=64 shells + 65 escape)
pub const N_CLUSTERS: usize = 16;
pub const CDF_SCALE: u32 = 4096;

pub struct E8Tables {
    pub dp_even: [[[u64; 2]; 2 * K_MAX + 1]; 9],
    pub dp_odd: [[[u64; 4]; K_MAX]; 9],
}

impl E8Tables {
    pub fn build(&mut self) {
        unsafe {
            let ev = &mut self.dp_even;
            let od = &mut self.dp_odd;
            for d in 0..9 {
                for s in 0..=2 * K_MAX { *ev.get_unchecked_mut(d).get_unchecked_mut(s) = [0; 2]; }
                for t in 0..K_MAX { *od.get_unchecked_mut(d).get_unchecked_mut(t) = [0; 4]; }
            }
            *ev.get_unchecked_mut(0).get_unchecked_mut(0).get_unchecked_mut(0) = 1;
            for d in 1..=8 {
                for s in 0..=2 * K_MAX {
                    for p in 0..2 {
                        let mut sum = 0u64;
                        let mut m = 0usize;
                        while m * m <= s {
                            let v = *ev.get_unchecked(d - 1).get_unchecked(s - m * m).get_unchecked(p ^ (m & 1));
                            sum += if m == 0 { v } else { v + v };
                            m += 1;
                        }
                        *ev.get_unchecked_mut(d).get_unchecked_mut(s).get_unchecked_mut(p) = sum;
                    }
                }
            }
            *od.get_unchecked_mut(0).get_unchecked_mut(0).get_unchecked_mut(0) = 1;
            for d in 1..=8 {
                for t in 0..K_MAX {
                    for r4 in 0..4 {
                        let mut sum = 0u64;
                        let mut m = 0usize;
                        loop {
                            let tri = m * (m + 1) / 2;
                            if tri > t { break; }
                            let u_pos = (2 * m + 1) & 3;
                            let u_neg = (4 - u_pos) & 3;
                            sum += *od.get_unchecked(d - 1).get_unchecked(t - tri).get_unchecked((r4 + 4 - u_pos) & 3);
                            sum += *od.get_unchecked(d - 1).get_unchecked(t - tri).get_unchecked((r4 + 4 - u_neg) & 3);
                            m += 1;
                        }
                        *od.get_unchecked_mut(d).get_unchecked_mut(t).get_unchecked_mut(r4) = sum;
                    }
                }
            }
        }
    }

    #[inline(always)]
    pub fn shell_count(&self, k: usize) -> u64 {
        unsafe {
            *self.dp_even.get_unchecked(8).get_unchecked(2 * k).get_unchecked(0)
                + *self.dp_odd.get_unchecked(8).get_unchecked(k - 1).get_unchecked(0)
        }
    }

    pub fn unrank(&self, k: usize, mut idx: u64, out: &mut [i32; 8]) {
        unsafe {
            let n_even = *self.dp_even.get_unchecked(8).get_unchecked(2 * k).get_unchecked(0);
            if idx < n_even {
                let mut rem = 2 * k;
                let mut par = 0usize;
                for i in 0..8 {
                    let d_left = 7 - i;
                    let mut m = 0usize;
                    loop {
                        let sq = m * m;
                        let np = par ^ (m & 1);
                        let cnt = *self.dp_even.get_unchecked(d_left).get_unchecked(rem - sq).get_unchecked(np);
                        if m == 0 {
                            if idx < cnt { *out.get_unchecked_mut(i) = 0; par = np; break; }
                            idx -= cnt;
                        } else {
                            if idx < cnt { *out.get_unchecked_mut(i) = (m as i32) * 2; rem -= sq; par = np; break; }
                            idx -= cnt;
                            if idx < cnt { *out.get_unchecked_mut(i) = -(m as i32) * 2; rem -= sq; par = np; break; }
                            idx -= cnt;
                        }
                        m += 1;
                    }
                }
            } else {
                idx -= n_even;
                let mut rem = k - 1;
                let mut r4 = 0usize;
                for i in 0..8 {
                    let d_left = 7 - i;
                    let mut m = 0usize;
                    loop {
                        let tri = m * (m + 1) / 2;
                        let u_abs = (2 * m + 1) as i32;
                        let u_pos = (u_abs as usize) & 3;
                        let u_neg = (4 - u_pos) & 3;
                        let prev_pos = (r4 + 4 - u_pos) & 3;
                        let cnt_pos = *self.dp_odd.get_unchecked(d_left).get_unchecked(rem - tri).get_unchecked(prev_pos);
                        if idx < cnt_pos { *out.get_unchecked_mut(i) = u_abs; rem -= tri; r4 = prev_pos; break; }
                        idx -= cnt_pos;
                        let prev_neg = (r4 + 4 - u_neg) & 3;
                        let cnt_neg = *self.dp_odd.get_unchecked(d_left).get_unchecked(rem - tri).get_unchecked(prev_neg);
                        if idx < cnt_neg { *out.get_unchecked_mut(i) = -u_abs; rem -= tri; r4 = prev_neg; break; }
                        idx -= cnt_neg;
                        m += 1;
                    }
                }
            }
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn rank(&self, k: usize, q2: &[i32; 8]) -> u64 {
        let mut idx = 0u64;
        if (q2[0] & 1) == 0 {
            let mut rem = 2 * k;
            let mut par = 0usize;
            for i in 0..8 {
                let d_left = 7 - i;
                let z = q2[i] / 2;
                let am = z.unsigned_abs() as usize;
                for m in 0..am {
                    let cnt = self.dp_even[d_left][rem - m * m][par ^ (m & 1)];
                    idx += if m == 0 { cnt } else { cnt * 2 };
                }
                let np = par ^ (am & 1);
                if z < 0 { idx += self.dp_even[d_left][rem - am * am][np]; }
                rem -= am * am;
                par = np;
            }
            idx
        } else {
            idx = self.dp_even[8][2 * k][0];
            let mut rem = k - 1;
            let mut r4 = 0usize;
            for i in 0..8 {
                let d_left = 7 - i;
                let u = q2[i];
                let am = (u.unsigned_abs() as usize - 1) / 2;
                for m in 0..am {
                    let tri = m * (m + 1) / 2;
                    let u_pos = (2 * m + 1) & 3;
                    let u_neg = (4 - u_pos) & 3;
                    idx += self.dp_odd[d_left][rem - tri][(r4 + 4 - u_pos) & 3];
                    idx += self.dp_odd[d_left][rem - tri][(r4 + 4 - u_neg) & 3];
                }
                let tri = am * (am + 1) / 2;
                let u_pos = (2 * am + 1) & 3;
                let u_neg = (4 - u_pos) & 3;
                let prev_pos = (r4 + 4 - u_pos) & 3;
                if u < 0 {
                    idx += self.dp_odd[d_left][rem - tri][prev_pos];
                    r4 = (r4 + 4 - u_neg) & 3;
                } else {
                    r4 = prev_pos;
                }
                rem -= tri;
            }
            idx
        }
    }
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

    pub fn dec_uniform_u64(&mut self, n: u64) -> u64 {
        if n <= 1 { return 0; }
        if n <= 32768 { return self.dec_uniform_u32(n as u32) as u64; }
        let hi_n = (n + 32767) >> 15;
        let hi = self.dec_uniform_u64(hi_n);
        let rem = n - (hi << 15);
        let lo_n = if rem < 32768 { rem } else { 32768 };
        let lo = self.dec_uniform_u32(lo_n as u32) as u64;
        (hi << 15) + lo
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

pub fn decode_blob(blob: &[u8], out: &mut [u16], tables: &mut E8Tables) {
    tables.build();
    let n_rows = out.len() / COLS;
    let n_blocks = n_rows / 8;

    unsafe {
        let mut off = 0usize;
        let mut col_scales = [0.0f32; COLS];
        for j in 0..COLS {
            let b0 = *blob.get_unchecked(off);
            let b1 = *blob.get_unchecked(off + 1);
            *col_scales.get_unchecked_mut(j) = u16_to_scale(u16::from_le_bytes([b0, b1]));
            off += 2;
        }

        let mut col_cluster = [0u8; COLS];
        for j in 0..(COLS / 2) {
            let byte = *blob.get_unchecked(off);
            off += 1;
            *col_cluster.get_unchecked_mut(2 * j) = byte & 0x0f;
            *col_cluster.get_unchecked_mut(2 * j + 1) = byte >> 4;
        }

        let mut cdfs = [[0u16; NUM_SYMS + 1]; N_CLUSTERS];
        for c in 0..N_CLUSTERS {
            let mut acc = 0u16;
            *cdfs.get_unchecked_mut(c).get_unchecked_mut(0) = 0;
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
                *cdfs.get_unchecked_mut(c).get_unchecked_mut(s + 1) = acc;
            }
        }

        let mut rc = RangeDec::new_4b(blob.get_unchecked(off..));
        let mut q2 = [0i32; 8];
        for j in 0..COLS {
            let cdf = cdfs.get_unchecked(*col_cluster.get_unchecked(j) as usize);
            let half_s = *col_scales.get_unchecked(j) * 0.5f32;
            for b in 0..n_blocks {
                let sym = rc.dec_cdf(cdf);
                if sym == 0 {
                    for m in 0..8 {
                        *out.get_unchecked_mut((b * 8 + m) * COLS + j) = 0;
                    }
                } else if sym <= K_MAX {
                    let cnt = tables.shell_count(sym);
                    let idx = rc.dec_uniform_u64(cnt);
                    tables.unrank(sym, idx, &mut q2);
                    for m in 0..8 {
                        *out.get_unchecked_mut((b * 8 + m) * COLS + j) =
                            f32_to_bf16((*q2.get_unchecked(m) as f32) * half_s);
                    }
                } else {
                    for m in 0..8 {
                        let c_val = rc.dec_escape_coord();
                        *out.get_unchecked_mut((b * 8 + m) * COLS + j) =
                            f32_to_bf16((c_val as f32) * half_s);
                    }
                }
            }
        }
    }
}
