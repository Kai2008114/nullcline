//! Shared #![no_std] 512-state Ungerboeck ECTCQ (h0=0o1055, h1=0o326)
//! + adaptive bit-tree-coded 10-bit column scales + 15 optimal centroids
//! + ultra-slim deterministic IEEE-754 f32 hybrid logistic context-mixing binary arithmetic coder.

pub const ROWS: usize = 3072;
pub const COLS: usize = 1024;
pub const NU: usize = 9;
pub const N_STATES: usize = 1 << NU; // 512
pub const H0: usize = 0o1055;
pub const H1: usize = 0o326;
pub const N_CENT: usize = 15;

pub const N_LV: usize = 9;
pub const N_QT: usize = 2 * N_LV; // 18
pub const ND: usize = 6;
pub const NF: usize = 14;
pub const N_MIXERS: usize = N_QT * 2; // 36
pub const MIX_LR: f32 = 0.002;

const OFF_BV: usize = 0;
const OFF_B1: usize = OFF_BV + N_QT * 64;
const OFF_BW: usize = OFF_B1 + N_QT * 64;
const OFF_2D: usize = OFF_BW + N_QT * 64;
const OFF_NB: usize = OFF_2D + N_QT * 128;
const OFF_BS: usize = OFF_NB + N_QT * 64;
pub const OFF_SCALE: usize = OFF_BS + N_QT * 64;
pub const OFF_SGN: usize = OFF_SCALE + 128;
pub const TOTAL_CNTS: usize = OFF_SGN + 16; // 8208

#[inline]
pub fn next_state(s: usize, b: usize) -> usize {
    let p = s & 1;
    (s >> 1) ^ (if p != 0 { H0 >> 1 } else { 0 }) ^ (if b != 0 { H1 >> 1 } else { 0 })
}

#[inline]
pub fn f32_to_bf16(x: f32) -> u16 {
    let b = x.to_bits();
    ((b.wrapping_add(0x7fff).wrapping_add((b >> 16) & 1)) >> 16) as u16
}

#[inline]
pub fn u10_to_scale(h: u16) -> f32 {
    if h == 0 { return 0.0; }
    f32::from_bits(((((h >> 5) as u32) + 99) << 23) | (((h & 31) as u32) << 18))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn scale_to_u10(x: f32) -> u16 {
    if x <= 0.0 { return 0; }
    let rounded = x.to_bits().wrapping_add(1 << 17);
    let e5 = (((rounded >> 23) & 0xff) as i32 - 99).clamp(0, 31) as u16;
    let m5 = ((rounded >> 18) & 31) as u16;
    (e5 << 5) | m5
}

#[inline]
pub fn q_to_recon(q: i32, cent: &[f32; N_CENT + 1]) -> f32 {
    let aq = q.unsigned_abs() as usize;
    let mag = if aq <= N_CENT { unsafe { *cent.get_unchecked(aq) } } else { aq as f32 };
    if q < 0 { -mag } else { mag }
}

/// Bit-exact fast f32 log2 (pure IEEE-754 + * and u32 bit ops; 100% identical on x86-64 and WASM).
#[inline(never)]
pub fn fast_log2(x: f32) -> f32 {
    let xc = if x < 1e-12f32 { 1e-12f32 } else { x };
    let b = xc.to_bits();
    let e = ((b >> 23) as i32 - 127) as f32;
    let m = f32::from_bits((b & 0x007f_ffff) | 0x3f80_0000);
    e + (-1.7417939f32 + m * (2.8212026f32 + m * (-1.4699568f32 + m * 0.3905481f32)))
}

#[inline(never)]
pub fn fast_sqrt(x: f32) -> f32 {
    if x <= 0.0f32 { return 0.0f32; }
    let mut y = f32::from_bits((x.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..3 { y = 0.5f32 * (y + x / y); }
    y
}

#[inline(never)]
fn bin_log2(l2: f32, lo: f32, inv_span: f32, nb: usize) -> usize {
    let t = (l2 - lo) * inv_span;
    if t <= 0.0f32 { return 0; }
    let idx = (t * (nb as f32)) as usize;
    if idx >= nb { nb - 1 } else { idx }
}

const SQUASH_KNOTS: [u16; 33] = [
    1, 2, 4, 6, 10, 17, 27, 45, 74, 120, 194, 311, 488, 747, 1101, 1546,
    2048,
    2550, 2995, 3349, 3608, 3785, 3902, 3976, 4022, 4051, 4069, 4079, 4086, 4090, 4092, 4094, 4095,
];

#[derive(Clone, Copy)]
pub struct Cnt {
    pub n0: u32,
    pub n1: u32,
}

impl Cnt {
    #[inline(never)]
    pub fn p12(&self) -> usize {
        let p = (((self.n1 as f32) + 0.5f32) * 4096.0f32 / (((self.n0 + self.n1) as f32) + 1.0f32)) as i32;
        if p < 1 { 1 } else if p > 4095 { 4095 } else { p as usize }
    }

    #[inline(never)]
    pub fn upd(&mut self, bit: u32) {
        if bit != 0 { self.n1 += 1; } else { self.n0 += 1; }
    }
}

/// Smallest & hottest fields placed FIRST for minimal WASM LEB128 offsets!
pub struct CoderState {
    pub idxs: [usize; ND],
    pub feats: [f32; NF],
    pub bins: [usize; 8],
    pub cur_est: [f32; 4],
    pub cent: [f32; N_CENT + 1],
    pub mix_w: [[f32; NF]; N_MIXERS],
    pub hist: [u16; 1024],
    pub col_u10: [u16; COLS],
    pub col_scales: [f32; COLS],
    pub prev_c_sgn: [u8; ROWS],
    pub squash_tbl: [u16; 4096],
    pub prev_c_q: [i32; ROWS],
    pub stretch_tbl: [f32; 4096],
    pub col_s: [[f32; 4]; COLS],
    pub cnts: [Cnt; TOTAL_CNTS],
    pub row_s: [[f32; 6]; ROWS],
}

impl CoderState {
    pub const fn zeroed() -> Self {
        Self {
            idxs: [0; ND],
            feats: [0.0; NF],
            bins: [0; 8],
            cur_est: [0.0; 4],
            cent: [0.0; N_CENT + 1],
            mix_w: [[0.0; NF]; N_MIXERS],
            hist: [0; 1024],
            col_u10: [0; COLS],
            col_scales: [0.0; COLS],
            prev_c_sgn: [0; ROWS],
            squash_tbl: [0; 4096],
            prev_c_q: [0; ROWS],
            stretch_tbl: [0.0; 4096],
            col_s: [[0.0; 4]; COLS],
            cnts: [Cnt { n0: 0, n1: 0 }; TOTAL_CNTS],
            row_s: [[0.0; 6]; ROWS],
        }
    }

    pub fn init_tables(&mut self) {
        unsafe {
            for k in 0..32 {
                let y0 = *SQUASH_KNOTS.get_unchecked(k) as i32;
                let y1 = *SQUASH_KNOTS.get_unchecked(k + 1) as i32;
                for d in 0..128 {
                    let v = y0 + (((y1 - y0) * (d as i32)) >> 7);
                    *self.squash_tbl.get_unchecked_mut(k * 128 + d) =
                        (if v < 1 { 1 } else if v > 4095 { 4095 } else { v }) as u16;
                }
            }
            *self.squash_tbl.get_unchecked_mut(4095) = 4095;

            let mut x = 0usize;
            for p in 0..4096 {
                while x < 4095 && (*self.squash_tbl.get_unchecked(x) as usize) < p { x += 1; }
                *self.stretch_tbl.get_unchecked_mut(p) = ((x as i32 - 2048) as f32) * (1.0f32 / 256.0f32);
            }

            #[cfg(not(target_arch = "wasm32"))]
            {
                for i in 0..TOTAL_CNTS { self.cnts[i] = Cnt { n0: 0, n1: 0 }; }
                for i in 0..1024 { self.hist[i] = 0; }
                self.cent[0] = 0.0;
            }
            for m in 0..N_MIXERS {
                let w = self.mix_w.get_unchecked_mut(m);
                for k in 0..NF { *w.get_unchecked_mut(k) = if k < ND { 1.0f32 / (ND as f32) } else { 0.0f32 }; }
            }
        }
    }

    pub fn find_median_and_init_priors(&mut self) -> f32 {
        unsafe {
            for j in 0..COLS {
                let h = (*self.col_u10.get_unchecked(j) as usize) & 1023;
                *self.hist.get_unchecked_mut(h) += 1;
            }
            let mut med_sc = u10_to_scale(512);
            let mut acc = 0usize;
            for h in 0..1024 {
                acc += *self.hist.get_unchecked(h) as usize;
                if acc > COLS / 2 { med_sc = u10_to_scale(h as u16); break; }
            }

            for j in 0..COLS {
                let sj = *self.col_scales.get_unchecked(j);
                let r_sc = med_sc / (if sj > 1e-12f32 { sj } else { 1e-12f32 });
                let sr = fast_sqrt(r_sc);
                let r0625 = sr * fast_sqrt(fast_sqrt(sr));
                let cs = self.col_s.get_unchecked_mut(j);
                *cs.get_unchecked_mut(0) = 4.4f32 * r0625 * r0625 * 8.0f32;
                *cs.get_unchecked_mut(1) = 8.0f32;
                *cs.get_unchecked_mut(2) = 1.66f32 * r0625 * 8.0f32;
                *cs.get_unchecked_mut(3) = 8.0f32;
            }
            let rw_init = 4.4f32 * med_sc * med_sc * 12.0f32;
            for r in 0..ROWS {
                let rs = self.row_s.get_unchecked_mut(r);
                *rs.get_unchecked_mut(0) = 4.4f32 * 12.0f32;
                *rs.get_unchecked_mut(1) = 4.4f32 * 12.0f32;
                *rs.get_unchecked_mut(2) = 1.66f32 * 12.0f32;
                *rs.get_unchecked_mut(3) = 1.66f32 * 12.0f32;
                *rs.get_unchecked_mut(4) = rw_init;
                *rs.get_unchecked_mut(5) = 12.0f32;
                *self.prev_c_q.get_unchecked_mut(r) = 1;
                *self.prev_c_sgn.get_unchecked_mut(r) = 0;
            }
            med_sc
        }
    }

    pub fn prepare_step(&mut self, j: usize, r: usize, sj2: f32, l2_s: f32, prev_r_q: i32) {
        unsafe {
            let cs = self.col_s.get_unchecked(j);
            let rs = self.row_s.get_unchecked(r);
            let c_var = *cs.get_unchecked(0) / *cs.get_unchecked(1);
            let r_fac2 = *rs.get_unchecked(0) / *rs.get_unchecked(1);
            let c_l1 = *cs.get_unchecked(2) / *cs.get_unchecked(3);
            let r_fac1 = *rs.get_unchecked(2) / *rs.get_unchecked(3);
            let pred_w2 = (*rs.get_unchecked(4) / *rs.get_unchecked(5)) / sj2;

            let l2_v = fast_log2(c_var * r_fac2);
            let l2_1 = fast_log2(c_l1 * r_fac1);
            let l2_w = fast_log2(pred_w2);
            let l2_rf = fast_log2(r_fac2);

            let b_v = bin_log2(l2_v, -2.5f32, 1.0f32 / 9.0f32, 64);
            let b_cv = bin_log2(fast_log2(c_var), -2.0f32, 1.0f32 / 8.0f32, 16);
            let b_rf = bin_log2(l2_rf, -1.2f32, 1.0f32 / 2.7f32, 8);
            let pc_q = *self.prev_c_q.get_unchecked(r);
            let prb = ((if prev_r_q > 6 { 6 } else { prev_r_q }) >> 1) as usize;

            let bn = &mut self.bins;
            *bn.get_unchecked_mut(0) = b_v;
            *bn.get_unchecked_mut(1) = bin_log2(l2_1, -1.5f32, 1.0f32 / 5.0f32, 64);
            *bn.get_unchecked_mut(2) = bin_log2(l2_w, -2.5f32, 1.0f32 / 9.0f32, 64);
            *bn.get_unchecked_mut(3) = b_cv;
            *bn.get_unchecked_mut(4) = b_rf;
            *bn.get_unchecked_mut(5) = (b_cv << 3) | b_rf;
            *bn.get_unchecked_mut(6) = ((b_v >> 3) << 3) | (prb << 1) | (if pc_q > 1 { 1 } else { 0 });
            *bn.get_unchecked_mut(7) = bin_log2(1.25f32 * l2_s + l2_rf, -4.0f32, 1.0f32 / 9.0f32, 64);

            let ce = &mut self.cur_est;
            *ce.get_unchecked_mut(0) = c_var;
            *ce.get_unchecked_mut(1) = r_fac2;
            *ce.get_unchecked_mut(2) = c_l1;
            *ce.get_unchecked_mut(3) = r_fac1;

            let lv_n = (l2_v - 2.0f32) * 0.25f32;
            let pc8 = if pc_q > 8 { 8 } else { pc_q };
            let pr8 = if prev_r_q > 8 { 8 } else { prev_r_q };
            let ft = &mut self.feats;
            *ft.get_unchecked_mut(6) = 1.0f32;
            *ft.get_unchecked_mut(7) = lv_n;
            *ft.get_unchecked_mut(8) = (l2_1 - 0.8f32) * 0.5f32;
            *ft.get_unchecked_mut(9) = (l2_w - 2.0f32) * 0.25f32;
            *ft.get_unchecked_mut(10) = l2_s * 0.25f32;
            *ft.get_unchecked_mut(11) = lv_n * lv_n;
            *ft.get_unchecked_mut(12) = (pc8 as f32) * 0.25f32 - 0.5f32;
            *ft.get_unchecked_mut(13) = (pr8 as f32) * 0.25f32 - 0.5f32;
        }
    }

    pub fn predict_level(&mut self, p: usize, lv: usize) -> (usize, u32) {
        let qt = p * N_LV + lv;
        let sh = if lv >= 3 { 1 } else { 0 };
        unsafe {
            let b_v = *self.bins.get_unchecked(0);
            let b2d = if lv >= 2 {
                ((*self.bins.get_unchecked(3) >> 1) << 2) | (*self.bins.get_unchecked(4) >> 1)
            } else {
                *self.bins.get_unchecked(5)
            };
            let id = &mut self.idxs;
            *id.get_unchecked_mut(0) = OFF_BV + qt * 64 + (b_v >> sh);
            *id.get_unchecked_mut(1) = OFF_B1 + qt * 64 + (*self.bins.get_unchecked(1) >> sh);
            *id.get_unchecked_mut(2) = OFF_BW + qt * 64 + (*self.bins.get_unchecked(2) >> sh);
            *id.get_unchecked_mut(3) = OFF_2D + qt * 128 + b2d;
            *id.get_unchecked_mut(4) = OFF_NB + qt * 64 + (*self.bins.get_unchecked(6) >> sh);
            *id.get_unchecked_mut(5) = OFF_BS + qt * 64 + (*self.bins.get_unchecked(7) >> sh);

            for k in 0..ND {
                let p12 = self.cnts.get_unchecked(*self.idxs.get_unchecked(k)).p12();
                *self.feats.get_unchecked_mut(k) = *self.stretch_tbl.get_unchecked(p12);
            }

            let mix_id = (qt << 1) | (if b_v >= 32 { 1 } else { 0 });
            let w = self.mix_w.get_unchecked(mix_id);
            let mut sum = 0.0f32;
            for k in 0..NF { sum += *w.get_unchecked(k) * *self.feats.get_unchecked(k); }
            let s_raw = (sum * 256.0f32) as i32 + 2048;
            let sq_idx = (if s_raw < 0 { 0 } else if s_raw > 4095 { 4095 } else { s_raw }) as usize;
            (mix_id, *self.squash_tbl.get_unchecked(sq_idx) as u32)
        }
    }

    pub fn update_level(&mut self, mix_id: usize, p12: u32, bit: u32) {
        unsafe {
            for k in 0..ND {
                self.cnts.get_unchecked_mut(*self.idxs.get_unchecked(k)).upd(bit);
            }
            let step_err = MIX_LR * ((bit as f32) - (p12 as f32) * (1.0f32 / 4096.0f32));
            let w = self.mix_w.get_unchecked_mut(mix_id);
            for k in 0..NF { *w.get_unchecked_mut(k) += step_err * *self.feats.get_unchecked(k); }
        }
    }

    pub fn update_stats(&mut self, j: usize, r: usize, sj2: f32, mag: i32, q: i32, prev_r_sgn: &mut u8) {
        let am = mag as f32;
        let am2 = am * am;
        unsafe {
            let cs = self.col_s.get_unchecked_mut(j);
            let rs = self.row_s.get_unchecked_mut(r);
            *cs.get_unchecked_mut(0) += am2;
            *cs.get_unchecked_mut(1) += *self.cur_est.get_unchecked(1);
            *cs.get_unchecked_mut(2) += am;
            *cs.get_unchecked_mut(3) += *self.cur_est.get_unchecked(3);

            *rs.get_unchecked_mut(0) += am2;
            *rs.get_unchecked_mut(1) += *self.cur_est.get_unchecked(0);
            *rs.get_unchecked_mut(2) += am;
            *rs.get_unchecked_mut(3) += *self.cur_est.get_unchecked(2);
            *rs.get_unchecked_mut(4) += am2 * sj2;
            *rs.get_unchecked_mut(5) += 1.0f32;

            *self.prev_c_q.get_unchecked_mut(r) = mag;
            let sg = if q > 0 { 1u8 } else if q < 0 { 0u8 } else { *prev_r_sgn };
            *prev_r_sgn = sg;
            *self.prev_c_sgn.get_unchecked_mut(r) = sg;
        }
    }
}

pub struct BinDec<'a> {
    data: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl<'a> BinDec<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        let mut d = Self { data, pos: 0, range: 0xFFFF_FFFF, code: 0 };
        for _ in 0..4 { d.code = (d.code << 8) | (d.next_byte() as u32); }
        d
    }

    fn next_byte(&mut self) -> u8 {
        if self.pos < self.data.len() {
            let b = unsafe { *self.data.get_unchecked(self.pos) };
            self.pos += 1;
            b
        } else { 0 }
    }

    #[inline(never)]
    pub fn dec_bit(&mut self, p12: u32) -> u32 {
        let mid = (self.range >> 12) * p12;
        let bit = if self.code < mid {
            self.range = mid;
            1
        } else {
            self.code -= mid;
            self.range -= mid;
            0
        };
        while self.range < (1u32 << 24) {
            self.range <<= 8;
            self.code = (self.code << 8) | (self.next_byte() as u32);
        }
        bit
    }
}

pub fn decode_blob(blob: &[u8], out: &mut [u16], st: &mut CoderState) {
    let n_rows = out.len() / COLS;
    st.init_tables();
    unsafe {
        let mut off = 0usize;
        for m in 1..=N_CENT {
            let b0 = *blob.get_unchecked(off);
            let b1 = *blob.get_unchecked(off + 1);
            *st.cent.get_unchecked_mut(m) = (u16::from_le_bytes([b0, b1]) as f32) * (1.0f32 / 4096.0f32);
            off += 2;
        }

        let mut rc = BinDec::new(blob.get_unchecked(off..));

        for j in 0..COLS {
            let mut node = 1usize;
            for _ in 0..7 {
                let c = st.cnts.get_unchecked_mut(OFF_SCALE + node);
                let bit = rc.dec_bit(c.p12() as u32);
                c.upd(bit);
                node = (node << 1) | (bit as usize);
            }
            let mut h = ((node - 128) as u16) << 3;
            for b in (0..3).rev() { h |= (rc.dec_bit(2048) as u16) << b; }
            *st.col_u10.get_unchecked_mut(j) = h;
            *st.col_scales.get_unchecked_mut(j) = u10_to_scale(h);
        }

        let med_sc = st.find_median_and_init_priors();

        for j in 0..COLS {
            let sj = *st.col_scales.get_unchecked(j);
            let sj2 = sj * sj;
            let l2_s = fast_log2(med_sc / (if sj > 1e-12f32 { sj } else { 1e-12f32 }));
            let mut state: usize = 0;
            let mut prev_r_q: i32 = 1;
            let mut prev_r_sgn: u8 = 0;

            for r in 0..n_rows {
                let p = state & 1;
                st.prepare_step(j, r, sj2, l2_s, prev_r_q);

                let mut mag = p as i32;
                let mut level = 0usize;
                loop {
                    let lv = if level < N_LV { level } else { N_LV - 1 };
                    let (mix_id, p12) = st.predict_level(p, lv);
                    let bit = rc.dec_bit(p12);
                    st.update_level(mix_id, p12, bit);
                    if bit == 0 { break; }
                    mag += 2;
                    level += 1;
                }

                let q = if mag == 0 {
                    0i32
                } else {
                    let pc_sgn = *st.prev_c_sgn.get_unchecked(r) as usize;
                    let sctx = OFF_SGN + ((p << 3) | (((state >> 1) & 1) << 2) | (((prev_r_sgn as usize) & 1) << 1) | (pc_sgn & 1));
                    let c = st.cnts.get_unchecked_mut(sctx);
                    let sbit = rc.dec_bit(c.p12() as u32);
                    c.upd(sbit);
                    if sbit != 0 { mag } else { -mag }
                };

                let k = (q - (p as i32)) >> 1;
                state = next_state(state, (k & 1) as usize);
                *out.get_unchecked_mut(r * COLS + j) = f32_to_bf16(q_to_recon(q, &st.cent) * sj);

                st.update_stats(j, r, sj2, mag, q, &mut prev_r_sgn);
                prev_r_q = mag;
            }
        }
    }
}
