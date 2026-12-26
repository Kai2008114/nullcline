//! Shared #![no_std] DNA compressor R3 for dna-chr21-1 (JARVIS3-class architecture!):
//! - 10 fwd+RC FCMs (exact direct k=1,3,5,7,9,11,12 + tagged hash k=14,17,21) with adaptive k=1 backoff
//! - 2 Tolerant FCMs (TM14, TM17) sharing hash tables with FCMs
//! - 4 Repeat Models (k=10,12,15,19) with 2/4-way collision caches, UN-CAPPED exact hit/miss probability
//!   (alpha_rm=0.08, ceiling 0.9985!), CpG transition-aware SNP miss distribution (A<->G, C<->T = 62%),
//!   and 1-bp indel recovery
//! - Exact power-decay gamma-Bayes mixture (log_w = gamma * log_w + log2(p_m)) with pure IEEE-754 f32 bit-ops!
//! - 4-symbol 32-bit carryless range coder.

pub const LETTERS: [u8; 4] = *b"ACGT";
pub const MAX_OUT: usize = 10_000_000;
pub const SCALE: u32 = 65536;

// Direct FCM sizes
const D1_SZ: usize = 1 << 2;
const D3_SZ: usize = 1 << 6;
const D5_SZ: usize = 1 << 10;
const D7_SZ: usize = 1 << 14;
const D9_SZ: usize = 1 << 18;
const D11_SZ: usize = 1 << 22; // 16 MB
const D12_SZ: usize = 1 << 24; // 64 MB

// Hash FCM sizes (2^23 slots x 6 B = 48 MB each)
const H_BITS: usize = 23;
const H_SZ: usize = 1 << H_BITS;

// Repeat Model position hash tables (2/4-way LRU/FIFO caches!)
const RM10_SZ: usize = 1 << 20; // 1M x 8B = 8 MB
const RM12_SZ: usize = 1 << 21; // 2M x 16B = 32 MB (4-way!)
const RM15_SZ: usize = 1 << 22; // 4M x 16B = 64 MB (4-way!)
const RM19_SZ: usize = 1 << 22; // 4M x 8B = 32 MB (2-way!)

const MAX_PTR: usize = 16;
pub const N_EXP: usize = 16; // 10 FCM + 2 TM + 4 RM

/// 100% deterministic bit-exact IEEE-754 f32 log2 & exp2 (no libm, no tables!).
#[inline(always)]
fn fast_log2(x: f32) -> f32 {
    let xc = if x < 1e-12f32 { 1e-12f32 } else { x };
    let b = xc.to_bits();
    let e = ((b >> 23) as i32 - 127) as f32;
    let m = f32::from_bits((b & 0x007f_ffff) | 0x3f80_0000);
    e + (-1.7417939f32 + m * (2.8212026f32 + m * (-1.4699568f32 + m * 0.3905481f32)))
}

#[inline(always)]
fn fast_exp2(x: f32) -> f32 {
    let xc = if x < -40.0f32 { -40.0f32 } else if x > 0.0f32 { 0.0f32 } else { x };
    let xi = xc as i32;
    let mut i_part = xi;
    let mut f = xc - (xi as f32);
    if f < 0.0f32 { f += 1.0f32; i_part -= 1; }
    let p = 1.0f32 + f * (0.693147f32 + f * (0.240226f32 + f * 0.066626f32));
    f32::from_bits((((i_part + 127) as u32) << 23)) * p
}

#[derive(Clone, Copy)]
pub struct RPtr {
    pub pos: u32,
    pub dir: i8,   // +1 fwd, -1 rc
    pub active: u8,
    pub hits: f32,
    pub misses: f32,
    pub streak: u16,
}

impl RPtr {
    pub const fn zeroed() -> Self {
        Self { pos: 0, dir: 0, active: 0, hits: 0.0, misses: 0.0, streak: 0 }
    }
}

pub struct DnaState {
    pub hist: [u8; MAX_OUT],
    pub d1: [[u8; 4]; D1_SZ],
    pub d3: [[u8; 4]; D3_SZ],
    pub d5: [[u8; 4]; D5_SZ],
    pub d7: [[u8; 4]; D7_SZ],
    pub d9: [[u8; 4]; D9_SZ],
    pub d11: [[u8; 4]; D11_SZ],
    pub d12: [[u8; 4]; D12_SZ],
    pub h14_cnt: [[u8; 4]; H_SZ],
    pub h14_tag: [u16; H_SZ],
    pub h17_cnt: [[u8; 4]; H_SZ],
    pub h17_tag: [u16; H_SZ],
    pub h21_cnt: [[u8; 4]; H_SZ],
    pub h21_tag: [u16; H_SZ],
    pub rm10: [[u32; 2]; RM10_SZ],
    pub rm12: [[u32; 4]; RM12_SZ],
    pub rm15: [[u32; 4]; RM15_SZ],
    pub rm19: [[u32; 2]; RM19_SZ],
    pub ptrs: [[RPtr; MAX_PTR]; 4],
    pub lw_fast: [f32; N_EXP],
    pub lw_slow: [f32; N_EXP],
    pub lm: [f32; 2],
    pub g_cnt: [f32; 4], // global AT-rich running base frequency!
}

impl DnaState {
    pub const fn zeroed() -> Self {
        Self {
            hist: [0; MAX_OUT],
            d1: [[0; 4]; D1_SZ],
            d3: [[0; 4]; D3_SZ],
            d5: [[0; 4]; D5_SZ],
            d7: [[0; 4]; D7_SZ],
            d9: [[0; 4]; D9_SZ],
            d11: [[0; 4]; D11_SZ],
            d12: [[0; 4]; D12_SZ],
            h14_cnt: [[0; 4]; H_SZ],
            h14_tag: [0; H_SZ],
            h17_cnt: [[0; 4]; H_SZ],
            h17_tag: [0; H_SZ],
            h21_cnt: [[0; 4]; H_SZ],
            h21_tag: [0; H_SZ],
            rm10: [[0; 2]; RM10_SZ],
            rm12: [[0; 4]; RM12_SZ],
            rm15: [[0; 4]; RM15_SZ],
            rm19: [[0; 2]; RM19_SZ],
            ptrs: [[RPtr::zeroed(); MAX_PTR]; 4],
            lw_fast: [0.0; N_EXP],
            lw_slow: [0.0; N_EXP],
            lm: [0.0; 2],
            g_cnt: [0.0; 4],
        }
    }

    pub fn init(&mut self) {
        for k in 0..4 { self.g_cnt[k] = 1.0f32; }
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.lw_fast.fill(0.0); self.lw_slow.fill(0.0); self.lm.fill(0.0);
            self.d1.fill([0; 4]); self.d3.fill([0; 4]); self.d5.fill([0; 4]);
            self.d7.fill([0; 4]); self.d9.fill([0; 4]); self.d11.fill([0; 4]); self.d12.fill([0; 4]);
            self.h14_cnt.fill([0; 4]); self.h14_tag.fill(0);
            self.h17_cnt.fill([0; 4]); self.h17_tag.fill(0);
            self.h21_cnt.fill([0; 4]); self.h21_tag.fill(0);
            self.rm10.fill([0; 2]); self.rm12.fill([0; 4]); self.rm15.fill([0; 4]); self.rm19.fill([0; 2]);
            self.ptrs = [[RPtr::zeroed(); MAX_PTR]; 4];
        }
    }
}

#[inline(always)]
fn hash64(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

#[inline(never)]
fn fcm_prob(c: &[u8; 4], prior: &[f32; 4], alpha_sum: f32, out: &mut [f32; 4]) {
    let s = (c[0] as f32 + c[1] as f32 + c[2] as f32 + c[3] as f32) + alpha_sum;
    let inv = 1.0f32 / s;
    for k in 0..4 {
        out[k] = (c[k] as f32 + alpha_sum * prior[k]) * inv;
    }
}

#[inline(never)]
fn fcm_inc(c: &mut [u8; 4], b: usize) {
    let v = c[b].wrapping_add(1);
    c[b] = v;
    if v >= 240 {
        for k in 0..4 { c[k] = (c[k] >> 1) | (c[k] & 1); }
    }
}

#[inline(never)]
fn hfcm_prob(cnt: &[[u8; 4]], tag_arr: &[u16], idx: usize, tag: u16, prior: &[f32; 4], alpha_sum: f32, out: &mut [f32; 4]) -> (u8, u8, u8) {
    unsafe {
        if *tag_arr.get_unchecked(idx) == tag {
            let c = cnt.get_unchecked(idx);
            fcm_prob(c, prior, alpha_sum, out);
            let mut best = 0usize;
            let mut mx = c[0];
            let mut sum = c[0] as u16;
            for k in 1..4 {
                sum += c[k] as u16;
                if c[k] > mx { mx = c[k]; best = k; }
            }
            (best as u8, mx, sum.min(255) as u8)
        } else {
            *out = *prior;
            (0, 0, 0)
        }
    }
}

#[inline(never)]
fn hfcm_inc(cnt: &mut [[u8; 4]], tag_arr: &mut [u16], idx: usize, tag: u16, b: usize) {
    unsafe {
        let t = tag_arr.get_unchecked_mut(idx);
        let c = cnt.get_unchecked_mut(idx);
        if *t == tag {
            fcm_inc(c, b);
        } else {
            *t = tag;
            *c = [0, 0, 0, 0];
            c[b] = 1;
        }
    }
}

#[inline(always)]
fn rm_push2(slot: &mut [u32; 2], val: u32) {
    slot[1] = slot[0];
    slot[0] = val;
}

#[inline(always)]
fn rm_push4(slot: &mut [u32; 4], val: u32) {
    slot[3] = slot[2];
    slot[2] = slot[1];
    slot[1] = slot[0];
    slot[0] = val;
}

/// Exact Repeat Model prediction with:
/// - UN-CAPPED exact (hits + 0.12) / (hits + misses + 0.24) probability up to 0.9985!
/// - CpG transition-aware SNP miss distribution: A(0)<->G(2) and C(1)<->T(3) get 62% of miss mass!
#[inline(never)]
fn rm_predict_blend(hist: &[u8], ptrs: &[RPtr; MAX_PTR], cur_len: usize, prior: &[f32; 4], out: &mut [f32; 4]) {
    let mut acc = [0.0f32; 4];
    let mut wsum = 0.0f32;
    let mut best_c = 0.0f32;
    unsafe {
        for p in ptrs.iter() {
            if p.active == 0 { continue; }
            let pos = p.pos as usize;
            if pos >= cur_len || (p.dir < 0 && pos == 0) { continue; }
            let tot = p.hits + p.misses;
            let conf = (p.hits + 0.12f32) / (tot + 0.24f32);
            if conf <= 0.35f32 { continue; }
            let raw_b = *hist.get_unchecked(pos) as usize;
            let pred_b = if p.dir > 0 { raw_b } else { 3 - raw_b };
            // Transition partner: A(0)<->G(2), C(1)<->T(3) => pred_b ^ 2!
            let ts_b = pred_b ^ 2;
            let pc = conf.min(0.9985f32);
            let miss_mass = 1.0f32 - pc;
            let p_ts = miss_mass * 0.62f32;
            let p_tv = miss_mass * 0.19f32;
            // Sharp Bayes weighting favoring long high-identity exact matches
            let w = (pc - 0.30f32) * (pc - 0.30f32) * (p.hits + 1.0f32 + (p.streak as f32) * 0.25f32);
            acc[0] += w * p_tv; acc[1] += w * p_tv; acc[2] += w * p_tv; acc[3] += w * p_tv;
            acc[pred_b] += w * (pc - p_tv);
            acc[ts_b] += w * (p_ts - p_tv);
            wsum += w;
            if pc > best_c { best_c = pc; }
        }
    }
    if wsum > 0.0f32 && best_c > 0.38f32 {
        let inv = 1.0f32 / wsum;
        for k in 0..4 { out[k] = acc[k] * inv; }
    } else {
        *out = *prior;
    }
}

#[inline(never)]
fn rm_update_ptrs(
    hist: &[u8],
    ptrs: &mut [RPtr; MAX_PTR],
    cur_len: usize,
    actual: usize,
    slot: &[u32],
    k: usize,
    cap_tot: f32,
    min_conf: f32,
) {
    unsafe {
        let mut spawn_indel: Option<(u32, i8, f32)> = None;
        for idx in 0..MAX_PTR {
            let p = ptrs.get_unchecked_mut(idx);
            if p.active == 0 { continue; }
            let pos = p.pos as usize;
            if pos >= cur_len || (p.dir < 0 && pos == 0) {
                p.active = 0; continue;
            }
            let raw_b = *hist.get_unchecked(pos) as usize;
            let pred_b = if p.dir > 0 { raw_b } else { 3 - raw_b };
            if pred_b == actual {
                p.hits += 1.0f32;
                if p.streak < 65500 { p.streak += 1; }
            } else {
                // 1-bp indel check on strong pointers!
                if p.hits > 8.0f32 && p.misses < 3.0f32 && spawn_indel.is_none() {
                    let np1 = (pos as i32) + (p.dir as i32);
                    if np1 >= 0 && (np1 as usize) < cur_len {
                        let b1 = if p.dir > 0 { *hist.get_unchecked(np1 as usize) as usize } else { 3 - *hist.get_unchecked(np1 as usize) as usize };
                        if b1 == actual {
                            let np2 = np1 + (p.dir as i32);
                            if np2 >= 0 && (np2 as usize) < cur_len {
                                spawn_indel = Some((np2 as u32, p.dir, (p.hits * 0.65f32).min(12.0f32)));
                            }
                        }
                    }
                    if spawn_indel.is_none() {
                        let nm1 = (pos as i32) - (p.dir as i32);
                        if nm1 >= 0 && (nm1 as usize) < cur_len {
                            let bm = if p.dir > 0 { *hist.get_unchecked(nm1 as usize) as usize } else { 3 - *hist.get_unchecked(nm1 as usize) as usize };
                            if bm == actual {
                                spawn_indel = Some((pos as u32, p.dir, (p.hits * 0.65f32).min(12.0f32)));
                            }
                        }
                    }
                }
                p.misses += 1.0f32;
                p.streak = 0;
            }
            // Only rescale when total observations exceed cap_tot (NO premature 91.6% ceiling!)
            let tot = p.hits + p.misses;
            if tot > cap_tot {
                let sc = cap_tot / tot;
                p.hits *= sc;
                p.misses *= sc;
            }
            let conf = (p.hits + 0.5f32) / (p.hits + p.misses + 1.0f32);
            if conf < min_conf && (p.hits + p.misses) > 5.0f32 {
                p.active = 0;
                continue;
            }
            if p.dir > 0 { p.pos += 1; } else { p.pos -= 1; }
        }

        let try_spawn = |ptrs: &mut [RPtr; MAX_PTR], new_pos: u32, dir: i8, init_h: f32| {
            if (new_pos as usize) >= cur_len { return; }
            let mut worst_i = 0usize;
            let mut worst_c = 1e9f32;
            let mut fi = MAX_PTR;
            for i in 0..MAX_PTR {
                let p = ptrs.get_unchecked(i);
                if p.active != 0 && p.pos == new_pos && p.dir == dir { return; }
                if p.active == 0 { if fi == MAX_PTR { fi = i; } }
                else {
                    let c = (p.hits + 0.5f32) / (p.hits + p.misses + 1.0f32);
                    if c < worst_c { worst_c = c; worst_i = i; }
                }
            }
            let sl = if fi < MAX_PTR { fi } else if worst_c < 0.80f32 { worst_i } else { return; };
            *ptrs.get_unchecked_mut(sl) = RPtr { pos: new_pos, dir, active: 1, hits: init_h, misses: 0.25f32, streak: 0 };
        };

        if let Some((ip, id, ih)) = spawn_indel { try_spawn(ptrs, ip, id, ih); }
        for &entry in slot {
            if entry == 0 { continue; }
            let is_rc = (entry >> 31) != 0;
            let match_end = (entry & 0x7fff_ffff) - 1;
            if !is_rc {
                try_spawn(ptrs, match_end + 1, 1i8, (k as f32).min(9.0f32));
            } else if (match_end as usize) >= k {
                try_spawn(ptrs, match_end - (k as u32), -1i8, (k as f32).min(9.0f32));
            }
        }
    }
}

#[inline(never)]
fn gamma_mix_and_update(
    lw: &mut [f32; N_EXP],
    preds: &[[f32; 4]; N_EXP],
    out: &mut [f32; 4],
) {
    let mut mx = -1e9f32;
    for m in 0..N_EXP { if lw[m] > mx { mx = lw[m]; } }
    let mut acc = [0.0f32; 4];
    let mut wsum = 0.0f32;
    for m in 0..N_EXP {
        let w = fast_exp2(lw[m] - mx);
        wsum += w;
        for k in 0..4 { acc[k] += w * preds[m][k]; }
    }
    let inv = 1.0f32 / wsum;
    for k in 0..4 { out[k] = acc[k] * inv; }
}

#[inline(never)]
fn gamma_update(lw: &mut [f32; N_EXP], preds: &[[f32; 4]; N_EXP], b: usize, gamma: f32) {
    let mut mx = -1e9f32;
    for m in 0..N_EXP {
        let v = gamma * lw[m] + fast_log2(preds[m][b]);
        lw[m] = v;
        if v > mx { mx = v; }
    }
    for m in 0..N_EXP { lw[m] = (lw[m] - mx).max(-20.0f32); }
}

pub trait Range4 {
    fn sym(&mut self, cdf: &[u32; 5], actual: usize) -> usize;
}

pub fn run(st: &mut DnaState, rc: &mut impl Range4, out_len: usize, decoding: bool, data_in: &[u8], out_buf: &mut [u8]) {
    st.init();
    let mut fwd: u64 = 0;
    let mut rev: u64 = 0;
    let mut tfwd14: u64 = 0;
    let mut tfwd17: u64 = 0;
    let mut te14: u8 = 0;
    let mut te17: u8 = 0;
    let mut preds = [[0.25f32; 4]; N_EXP];
    let mask42: u64 = (1u64 << 42) - 1;

    for i in 0..out_len {
        let actual_in = if decoding {
            0usize
        } else {
            match unsafe { *data_in.get_unchecked(i) } {
                b'A' => 0, b'C' => 1, b'G' => 2, _ => 3,
            }
        };

        unsafe {
            // Adaptive global AT-rich prior (saves bits on every unseen high-order context!)
            let gsum = st.g_cnt[0] + st.g_cnt[1] + st.g_cnt[2] + st.g_cnt[3];
            let ginv = 1.0f32 / gsum;
            let prior = [st.g_cnt[0] * ginv, st.g_cnt[1] * ginv, st.g_cnt[2] * ginv, st.g_cnt[3] * ginv];

            // 1. Direct FCMs (k=1,3,5,7,9,11,12)
            fcm_prob(st.d1.get_unchecked((fwd & 0x3) as usize), &prior, 2.0f32, &mut preds[0]);
            fcm_prob(st.d3.get_unchecked((fwd & 0x3f) as usize), &prior, 1.8f32, &mut preds[1]);
            fcm_prob(st.d5.get_unchecked((fwd & 0x3ff) as usize), &prior, 1.6f32, &mut preds[2]);
            fcm_prob(st.d7.get_unchecked((fwd & 0x3fff) as usize), &prior, 1.4f32, &mut preds[3]);
            fcm_prob(st.d9.get_unchecked((fwd & 0x3ffff) as usize), &prior, 1.1f32, &mut preds[4]);
            fcm_prob(st.d11.get_unchecked((fwd & 0x3fffff) as usize), &prior, 0.90f32, &mut preds[5]);
            fcm_prob(st.d12.get_unchecked((fwd & 0xffffff) as usize), &prior, 0.80f32, &mut preds[6]);

            // 2. Hash FCMs (k=14,17,21)
            let k14 = fwd & ((1u64 << 28) - 1);
            let h14 = hash64(k14);
            let i14 = (h14 as usize) & (H_SZ - 1);
            let t14 = ((h14 >> 32) as u16).max(1);
            hfcm_prob(&st.h14_cnt, &st.h14_tag, i14, t14, &prior, 0.70f32, &mut preds[7]);

            let k17 = fwd & ((1u64 << 34) - 1);
            let h17 = hash64(k17);
            let i17 = (h17 as usize) & (H_SZ - 1);
            let t17 = ((h17 >> 32) as u16).max(1);
            hfcm_prob(&st.h17_cnt, &st.h17_tag, i17, t17, &prior, 0.60f32, &mut preds[8]);

            let k21 = fwd & mask42;
            let h21 = hash64(k21);
            let i21 = (h21 as usize) & (H_SZ - 1);
            let t21 = ((h21 >> 32) as u16).max(1);
            hfcm_prob(&st.h21_cnt, &st.h21_tag, i21, t21, &prior, 0.50f32, &mut preds[9]);

            // 3. Tolerant FCMs (TM14, TM17)
            let th14 = hash64(tfwd14 & ((1u64 << 28) - 1));
            let (tb14, tmx14, tsum14) = hfcm_prob(&st.h14_cnt, &st.h14_tag, (th14 as usize) & (H_SZ - 1), ((th14 >> 32) as u16).max(1), &prior, 0.90f32, &mut preds[10]);

            let th17 = hash64(tfwd17 & ((1u64 << 34) - 1));
            let (tb17, tmx17, tsum17) = hfcm_prob(&st.h17_cnt, &st.h17_tag, (th17 as usize) & (H_SZ - 1), ((th17 >> 32) as u16).max(1), &prior, 0.80f32, &mut preds[11]);

            // 4. 4 UN-CAPPED transition-aware Repeat Models (k=10,12,15,19)
            rm_predict_blend(&st.hist, &st.ptrs[0], i, &prior, &mut preds[12]);
            rm_predict_blend(&st.hist, &st.ptrs[1], i, &prior, &mut preds[13]);
            rm_predict_blend(&st.hist, &st.ptrs[2], i, &prior, &mut preds[14]);
            rm_predict_blend(&st.hist, &st.ptrs[3], i, &prior, &mut preds[15]);

            // 5. Dual-timescale gamma-forgetting Bayes mixture (exact JARVIS3 log-odds update!)
            let mut mf = [0.0f32; 4];
            let mut ms = [0.0f32; 4];
            gamma_mix_and_update(&mut st.lw_fast, &preds, &mut mf);
            gamma_mix_and_update(&mut st.lw_slow, &preds, &mut ms);

            let mmx = if st.lm[0] > st.lm[1] { st.lm[0] } else { st.lm[1] };
            let mw0 = fast_exp2(st.lm[0] - mmx);
            let mw1 = fast_exp2(st.lm[1] - mmx);
            let inv_mw = 1.0f32 / (mw0 + mw1);
            let mix = [
                (mw0 * mf[0] + mw1 * ms[0]) * inv_mw,
                (mw0 * mf[1] + mw1 * ms[1]) * inv_mw,
                (mw0 * mf[2] + mw1 * ms[2]) * inv_mw,
                (mw0 * mf[3] + mw1 * ms[3]) * inv_mw,
            ];

            let sum_m = mix[0] + mix[1] + mix[2] + mix[3];
            let inv_m = (SCALE as f32 - 4.0f32) / sum_m;
            let f0 = (mix[0] * inv_m) as u32 + 1;
            let f1 = (mix[1] * inv_m) as u32 + 1;
            let f2 = (mix[2] * inv_m) as u32 + 1;
            let cdf = [0u32, f0, f0 + f1, f0 + f1 + f2, SCALE];

            let b = rc.sym(&cdf, actual_in);
            *st.hist.get_unchecked_mut(i) = b as u8;
            if decoding { *out_buf.get_unchecked_mut(i) = *LETTERS.get_unchecked(b); }
            st.g_cnt[b] += 1.0f32;
            if gsum > 40000.0f32 { for k in 0..4 { st.g_cnt[k] *= 0.5f32; } }

            // 6. Exact gamma-Bayes weight updates (fast gamma=0.88 for repeat switching, slow gamma=0.965!)
            gamma_update(&mut st.lw_fast, &preds, b, 0.88f32);
            gamma_update(&mut st.lw_slow, &preds, b, 0.965f32);
            let lm0 = 0.95f32 * st.lm[0] + fast_log2(mf[b]);
            let lm1 = 0.95f32 * st.lm[1] + fast_log2(ms[b]);
            let lmx = if lm0 > lm1 { lm0 } else { lm1 };
            st.lm[0] = (lm0 - lmx).max(-16.0f32);
            st.lm[1] = (lm1 - lmx).max(-16.0f32);

            // 7. Update forward FCM tables
            fcm_inc(st.d1.get_unchecked_mut((fwd & 0x3) as usize), b);
            fcm_inc(st.d3.get_unchecked_mut((fwd & 0x3f) as usize), b);
            fcm_inc(st.d5.get_unchecked_mut((fwd & 0x3ff) as usize), b);
            fcm_inc(st.d7.get_unchecked_mut((fwd & 0x3fff) as usize), b);
            fcm_inc(st.d9.get_unchecked_mut((fwd & 0x3ffff) as usize), b);
            fcm_inc(st.d11.get_unchecked_mut((fwd & 0x3fffff) as usize), b);
            fcm_inc(st.d12.get_unchecked_mut((fwd & 0xffffff) as usize), b);
            hfcm_inc(&mut st.h14_cnt, &mut st.h14_tag, i14, t14, b);
            hfcm_inc(&mut st.h17_cnt, &mut st.h17_tag, i17, t17, b);
            hfcm_inc(&mut st.h21_cnt, &mut st.h21_tag, i21, t21, b);

            // 8. Advance tolerant shift registers
            let next_fwd = ((fwd << 2) | (b as u64)) & mask42;
            if tmx14 >= 2 && tsum14 >= 3 && (tb14 as usize) != b && te14 < 1 {
                tfwd14 = ((tfwd14 << 2) | (tb14 as u64)) & mask42; te14 += 1;
            } else if tmx14 >= 2 && (tb14 as usize) == b {
                tfwd14 = ((tfwd14 << 2) | (b as u64)) & mask42; te14 = 0;
            } else { tfwd14 = next_fwd; te14 = 0; }
            if tmx17 >= 2 && tsum17 >= 3 && (tb17 as usize) != b && te17 < 1 {
                tfwd17 = ((tfwd17 << 2) | (tb17 as u64)) & mask42; te17 += 1;
            } else if tmx17 >= 2 && (tb17 as usize) == b {
                tfwd17 = ((tfwd17 << 2) | (b as u64)) & mask42; te17 = 0;
            } else { tfwd17 = next_fwd; te17 = 0; }

            // 9. Query 2/4-way RM hash tables & update active pointers
            let next_k = (fwd << 2) | (b as u64);
            let ri10 = (next_k & ((RM10_SZ - 1) as u64)) as usize;
            let s10 = *st.rm10.get_unchecked(ri10);
            let ri12 = (hash64(next_k & ((1u64 << 24) - 1)) as usize) & (RM12_SZ - 1);
            let s12 = *st.rm12.get_unchecked(ri12);
            let ri15 = (hash64(next_k & ((1u64 << 30) - 1)) as usize) & (RM15_SZ - 1);
            let s15 = *st.rm15.get_unchecked(ri15);
            let ri19 = (hash64(next_k & ((1u64 << 38) - 1)) as usize) & (RM19_SZ - 1);
            let s19 = *st.rm19.get_unchecked(ri19);

            rm_update_ptrs(&st.hist, &mut st.ptrs[0], i, b, if i >= 10 { &s10 } else { &[] }, 10, 48.0f32, 0.36f32);
            rm_update_ptrs(&st.hist, &mut st.ptrs[1], i, b, if i >= 12 { &s12 } else { &[] }, 12, 80.0f32, 0.34f32);
            rm_update_ptrs(&st.hist, &mut st.ptrs[2], i, b, if i >= 15 { &s15 } else { &[] }, 15, 160.0f32, 0.32f32);
            rm_update_ptrs(&st.hist, &mut st.ptrs[3], i, b, if i >= 19 { &s19 } else { &[] }, 19, 320.0f32, 0.30f32);

            let pos_f = (i as u32) + 1;
            let pos_rc = pos_f | (1u32 << 31);
            if i >= 9  { rm_push2(st.rm10.get_unchecked_mut(ri10), pos_f); }
            if i >= 11 { rm_push4(st.rm12.get_unchecked_mut(ri12), pos_f); }
            if i >= 14 { rm_push4(st.rm15.get_unchecked_mut(ri15), pos_f); }
            if i >= 18 { rm_push2(st.rm19.get_unchecked_mut(ri19), pos_f); }

            // 10. Advance fwd/rev windows & RC teaching
            let old_1  = if i >= 1  { 3 - ((fwd >> 0)  & 3) as usize } else { 0 };
            let old_3  = if i >= 3  { 3 - ((fwd >> 4)  & 3) as usize } else { 0 };
            let old_5  = if i >= 5  { 3 - ((fwd >> 8)  & 3) as usize } else { 0 };
            let old_7  = if i >= 7  { 3 - ((fwd >> 12) & 3) as usize } else { 0 };
            let old_9  = if i >= 9  { 3 - ((fwd >> 16) & 3) as usize } else { 0 };
            let old_11 = if i >= 11 { 3 - ((fwd >> 20) & 3) as usize } else { 0 };
            let old_12 = if i >= 12 { 3 - ((fwd >> 22) & 3) as usize } else { 0 };
            let old_14 = if i >= 14 { 3 - ((fwd >> 26) & 3) as usize } else { 0 };
            let old_17 = if i >= 17 { 3 - ((fwd >> 32) & 3) as usize } else { 0 };
            let old_21 = if i >= 21 { 3 - ((fwd >> 40) & 3) as usize } else { 0 };

            fwd = next_fwd;
            rev = (rev >> 2) | (((3 - b) as u64) << 40);

            if i >= 1  { fcm_inc(st.d1.get_unchecked_mut(((rev >> 40) & 0x3) as usize), old_1); }
            if i >= 3  { fcm_inc(st.d3.get_unchecked_mut(((rev >> 36) & 0x3f) as usize), old_3); }
            if i >= 5  { fcm_inc(st.d5.get_unchecked_mut(((rev >> 32) & 0x3ff) as usize), old_5); }
            if i >= 7  { fcm_inc(st.d7.get_unchecked_mut(((rev >> 28) & 0x3fff) as usize), old_7); }
            if i >= 9  {
                fcm_inc(st.d9.get_unchecked_mut(((rev >> 24) & 0x3ffff) as usize), old_9);
                rm_push2(st.rm10.get_unchecked_mut(((rev >> 22) & ((RM10_SZ - 1) as u64)) as usize), pos_rc);
            }
            if i >= 11 {
                fcm_inc(st.d11.get_unchecked_mut(((rev >> 20) & 0x3fffff) as usize), old_11);
                let r12 = (rev >> 18) & ((1u64 << 24) - 1);
                rm_push4(st.rm12.get_unchecked_mut((hash64(r12) as usize) & (RM12_SZ - 1)), pos_rc);
            }
            if i >= 12 { fcm_inc(st.d12.get_unchecked_mut(((rev >> 18) & 0xffffff) as usize), old_12); }
            if i >= 14 {
                let r14 = (rev >> 14) & ((1u64 << 28) - 1);
                let hr = hash64(r14);
                hfcm_inc(&mut st.h14_cnt, &mut st.h14_tag, (hr as usize) & (H_SZ - 1), ((hr >> 32) as u16).max(1), old_14);
                let r15 = (rev >> 12) & ((1u64 << 30) - 1);
                rm_push4(st.rm15.get_unchecked_mut((hash64(r15) as usize) & (RM15_SZ - 1)), pos_rc);
            }
            if i >= 17 {
                let r17 = (rev >> 8) & ((1u64 << 34) - 1);
                let hr = hash64(r17);
                hfcm_inc(&mut st.h17_cnt, &mut st.h17_tag, (hr as usize) & (H_SZ - 1), ((hr >> 32) as u16).max(1), old_17);
            }
            if i >= 18 {
                let r19 = (rev >> 4) & ((1u64 << 38) - 1);
                rm_push2(st.rm19.get_unchecked_mut((hash64(r19) as usize) & (RM19_SZ - 1)), pos_rc);
            }
            if i >= 21 {
                let hr = hash64(rev);
                hfcm_inc(&mut st.h21_cnt, &mut st.h21_tag, (hr as usize) & (H_SZ - 1), ((hr >> 32) as u16).max(1), old_21);
            }
        }
    }
}
