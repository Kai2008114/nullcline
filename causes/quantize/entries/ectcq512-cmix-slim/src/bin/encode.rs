use std::env;
use std::fs::{self, File};
use std::io::Write;
use std::thread;
use std::time::Instant;

use decoder::codec::{
    decode_blob, f32_to_bf16, fast_log2, next_state, q_to_recon, scale_to_u10, u10_to_scale,
    CoderState, COLS, N_CENT, N_LV, N_STATES, OFF_SCALE, OFF_SGN, ROWS,
};

struct BinEnc {
    low: u64,
    range: u32,
    cache: u8,
    ff_num: u32,
    first_byte: bool,
    out: Vec<u8>,
}

impl BinEnc {
    fn new(cap: usize) -> Self {
        Self { low: 0, range: 0xFFFF_FFFF, cache: 0, ff_num: 0, first_byte: true, out: Vec::with_capacity(cap) }
    }
    #[inline(always)]
    fn shift_low(&mut self) {
        let low_hi = (self.low >> 32) as u32;
        if (self.low as u32) < 0xFF00_0000 || low_hi != 0 {
            if !self.first_byte {
                self.out.push(self.cache.wrapping_add(low_hi as u8));
            } else {
                self.first_byte = false;
            }
            let fill = if low_hi != 0 { 0x00u8 } else { 0xFFu8 };
            for _ in 0..self.ff_num { self.out.push(fill); }
            self.ff_num = 0;
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        } else {
            self.ff_num += 1;
        }
        self.low = ((self.low as u32) << 8) as u64;
    }
    #[inline(always)]
    fn renorm(&mut self) {
        while self.range < (1u32 << 24) {
            self.range <<= 8;
            self.shift_low();
        }
    }
    #[inline(always)]
    fn enc_bit(&mut self, p12: u32, bit: u32) {
        let mid = (self.range >> 12) * p12;
        if bit != 0 {
            self.range = mid;
        } else {
            self.low += mid as u64;
            self.range -= mid;
        }
        self.renorm();
    }
    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 { self.shift_low(); }
        self.out
    }
}

struct TrellisPreds {
    ps0: [usize; N_STATES],
    pc0: [usize; N_STATES],
    ps1: [usize; N_STATES],
    pc1: [usize; N_STATES],
}

impl TrellisPreds {
    fn build() -> Self {
        let mut lists: Vec<Vec<(usize, usize)>> = vec![Vec::new(); N_STATES];
        for s in 0..N_STATES {
            let p = s & 1;
            for b in 0..2 {
                let ns = next_state(s, b);
                lists[ns].push((s, (b << 1) | p));
            }
        }
        let mut ps0 = [0usize; N_STATES];
        let mut pc0 = [0usize; N_STATES];
        let mut ps1 = [0usize; N_STATES];
        let mut pc1 = [0usize; N_STATES];
        for ns in 0..N_STATES {
            assert_eq!(lists[ns].len(), 2);
            ps0[ns] = lists[ns][0].0;
            pc0[ns] = lists[ns][0].1;
            ps1[ns] = lists[ns][1].0;
            pc1[ns] = lists[ns][1].1;
        }
        Self { ps0, pc0, ps1, pc1 }
    }
}

const V_BANDS: usize = 16;
const V_MAX_MAG: usize = 32;

#[inline(always)]
fn q_recon_f64(q: i32, cent: &[f64; N_CENT + 1]) -> f64 {
    let aq = q.unsigned_abs() as usize;
    let mag = if aq <= N_CENT { cent[aq] } else { aq as f64 };
    if q < 0 { -mag } else { mag }
}

#[inline(always)]
fn rate_of_q(q: i32, mag_bits: &[f64; V_MAX_MAG + 1]) -> f64 {
    let aq = q.unsigned_abs() as usize;
    if aq <= V_MAX_MAG { mag_bits[aq] } else { mag_bits[V_MAX_MAG] + 1.5 * ((aq - V_MAX_MAG) as f64) }
}

fn viterbi_col(
    x: &[f64],
    v_row_band: &[u8; ROWS],
    lam: f64,
    band_mag_bits: &[[f64; V_MAX_MAG + 1]; V_BANDS],
    cent: &[f64; N_CENT + 1],
    preds: &TrellisPreds,
    back: &mut [u8],
    bc_q: &mut [[i32; 4]],
    q_out: &mut [i32],
    p_out: &mut [u8],
) -> f64 {
    let mut cost = [1e30f64; N_STATES];
    let mut next_cost = [1e30f64; N_STATES];
    cost[0] = 0.0;

    for r in 0..ROWS {
        let xr = x[r];
        let mb = &band_mag_bits[v_row_band[r] as usize];
        let mut bc_cost = [1e30f64; 4];
        let mut best_qs = [0i32; 4];
        for c in 0..4 {
            let m0 = ((xr - (c as f64)) * 0.25).round() as i32;
            let mut bcost = 1e30f64;
            let mut bq = c as i32;
            let cands = [m0 - 1, m0, m0 + 1, -2, -1, 0, 1];
            for &m in &cands {
                let q = (m << 2) + (c as i32);
                let rq = q_recon_f64(q, cent);
                let d = xr - rq;
                let val = d * d + lam * rate_of_q(q, mb);
                if val < bcost {
                    bcost = val;
                    bq = q;
                }
            }
            bc_cost[c] = bcost;
            best_qs[c] = bq;
        }
        bc_q[r] = best_qs;

        let b_row = &mut back[r * N_STATES..(r + 1) * N_STATES];
        for s in 0..N_STATES {
            let c0 = cost[preds.ps0[s]] + bc_cost[preds.pc0[s]];
            let c1 = cost[preds.ps1[s]] + bc_cost[preds.pc1[s]];
            if c1 < c0 {
                next_cost[s] = c1;
                b_row[s] = 1;
            } else {
                next_cost[s] = c0;
                b_row[s] = 0;
            }
        }
        cost.copy_from_slice(&next_cost);
    }

    let mut best_s = 0usize;
    let mut best_val = cost[0];
    for s in 1..N_STATES {
        if cost[s] < best_val {
            best_val = cost[s];
            best_s = s;
        }
    }

    let mut st = best_s;
    for r in (0..ROWS).rev() {
        let pick = back[r * N_STATES + st];
        let (ps, pc) = if pick == 0 { (preds.ps0[st], preds.pc0[st]) } else { (preds.ps1[st], preds.pc1[st]) };
        q_out[r] = bc_q[r][pc];
        p_out[r] = (pc & 1) as u8;
        st = ps;
    }
    best_val
}

fn load_reference(path: &str) -> Vec<f64> {
    let bytes = fs::read(path).expect("read reference.bin");
    let mut w = vec![0.0f64; ROWS * COLS];
    for i in 0..(ROWS * COLS) {
        let u = u16::from_le_bytes([bytes[2 * i], bytes[2 * i + 1]]);
        w[i] = f32::from_bits((u as u32) << 16) as f64;
    }
    w
}

fn load_moments(path: &str) -> Vec<f64> {
    let bytes = fs::read(path).expect("read moments");
    let mut s = vec![0.0f64; COLS * COLS];
    let mut at = 0usize;
    for i in 0..COLS {
        for j in i..COLS {
            let v = f32::from_le_bytes([
                bytes[4 * at], bytes[4 * at + 1], bytes[4 * at + 2], bytes[4 * at + 3],
            ]) as f64;
            s[i * COLS + j] = v;
            s[j * COLS + i] = v;
            at += 1;
        }
    }
    s
}

fn cholesky_ldl(h: &[f64], damp: f64) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = COLS;
    let mean_d: f64 = (0..n).map(|i| h[i * n + i]).sum::<f64>() / (n as f64);
    let mut hd = h.to_vec();
    for i in 0..n { hd[i * n + i] += damp * mean_d; }
    let mut c = vec![0.0f64; n * n];
    for i in 0..n {
        for j in 0..=i {
            let mut sum = hd[i * n + j];
            let ri = &c[i * n..i * n + j];
            let rj = &c[j * n..j * n + j];
            for k in 0..j { sum -= ri[k] * rj[k]; }
            if i == j { c[i * n + j] = sum.max(1e-18).sqrt(); }
            else { c[i * n + j] = sum / c[j * n + j]; }
        }
    }
    let mut l = vec![0.0f64; n * n];
    let mut d = vec![0.0f64; n];
    for j in 0..n {
        let diag = c[j * n + j];
        d[j] = diag * diag;
        let inv = 1.0 / diag;
        for i in j..n { l[i * n + j] = c[i * n + j] * inv; }
    }
    (l, d, hd)
}

fn eval_den(w: &[f64], s: &[f64]) -> f64 {
    let chunk = ROWS / 4;
    thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..4 {
            let r0 = t * chunk;
            hs.push(sc.spawn(move || {
                let mut acc = 0.0f64;
                for r in r0..(r0 + chunk) {
                    let wr = &w[r * COLS..(r + 1) * COLS];
                    let mut rsum = 0.0f64;
                    for i in 0..COLS {
                        let wi = wr[i];
                        if wi == 0.0 { continue; }
                        let srow = &s[i * COLS..(i + 1) * COLS];
                        let mut u = 0.0f64;
                        for j in 0..COLS { u += srow[j] * wr[j]; }
                        rsum += wi * u;
                    }
                    acc += rsum;
                }
                acc
            }));
        }
        hs.into_iter().map(|h| h.join().unwrap()).sum()
    })
}

fn eval_quad_err(wp_bf16: &[u16], w: &[f64], s: &[f64], den: f64) -> f64 {
    let chunk = ROWS / 4;
    let total: f64 = thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..4 {
            let r0 = t * chunk;
            hs.push(sc.spawn(move || {
                let mut acc = 0.0f64;
                let mut diff = [0.0f64; COLS];
                for r in r0..(r0 + chunk) {
                    let base = r * COLS;
                    for j in 0..COLS {
                        let v = f32::from_bits((wp_bf16[base + j] as u32) << 16) as f64;
                        diff[j] = v - w[base + j];
                    }
                    let mut rsum = 0.0f64;
                    for i in 0..COLS {
                        let di = diff[i];
                        if di == 0.0 { continue; }
                        let srow = &s[i * COLS..(i + 1) * COLS];
                        let mut u = 0.0f64;
                        for j in 0..COLS { u += srow[j] * diff[j]; }
                        rsum += di * u;
                    }
                    acc += rsum;
                }
                acc
            }));
        }
        hs.into_iter().map(|h| h.join().unwrap()).sum()
    });
    total / den
}

fn solve_optimal_centroids_set_a(
    q_col: &[i32],
    col_scales: &[f64; COLS],
    w: &[f64],
    s_a: &[f64],
) -> [f64; N_CENT + 1] {
    let chunk = ROWS / 4;
    let (mut a_mat, mut b_vec) = thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..4 {
            let r0 = t * chunk;
            hs.push(sc.spawn(move || {
                let mut la = [[0.0f64; N_CENT]; N_CENT];
                let mut lb = [0.0f64; N_CENT];
                let mut row_m = [[0.0f64; COLS]; N_CENT];
                let mut sw_res = [0.0f64; COLS];
                let mut s_row_m = [0.0f64; COLS];
                for r in r0..(r0 + chunk) {
                    for m in 0..N_CENT { row_m[m].fill(0.0); }
                    let wr = &w[r * COLS..(r + 1) * COLS];
                    let mut w_res = [0.0f64; COLS];
                    let mut has_m = [false; N_CENT];
                    for j in 0..COLS {
                        let q = q_col[j * ROWS + r];
                        let aq = q.unsigned_abs() as usize;
                        let sj = col_scales[j];
                        if aq >= 1 && aq <= N_CENT {
                            row_m[aq - 1][j] = if q > 0 { sj } else { -sj };
                            has_m[aq - 1] = true;
                            w_res[j] = wr[j];
                        } else if aq > N_CENT {
                            w_res[j] = wr[j] - (q as f64) * sj;
                        } else {
                            w_res[j] = wr[j];
                        }
                    }
                    for i in 0..COLS {
                        let srow = &s_a[i * COLS..(i + 1) * COLS];
                        let mut acc = 0.0;
                        for j in 0..COLS { acc += srow[j] * w_res[j]; }
                        sw_res[i] = acc;
                    }
                    for m in 0..N_CENT {
                        if !has_m[m] { continue; }
                        let rm = &row_m[m];
                        let mut dot_b = 0.0;
                        for j in 0..COLS { dot_b += rm[j] * sw_res[j]; }
                        lb[m] += dot_b;
                        s_row_m.fill(0.0);
                        for i in 0..COLS {
                            let v = rm[i];
                            if v == 0.0 { continue; }
                            let srow = &s_a[i * COLS..(i + 1) * COLS];
                            for j in 0..COLS { s_row_m[j] += v * srow[j]; }
                        }
                        for n in m..N_CENT {
                            if !has_m[n] { continue; }
                            let rn = &row_m[n];
                            let mut dot_a = 0.0;
                            for j in 0..COLS { dot_a += rn[j] * s_row_m[j]; }
                            la[m][n] += dot_a;
                        }
                    }
                }
                (la, lb)
            }));
        }
        let mut ga = [[0.0f64; N_CENT]; N_CENT];
        let mut gb = [0.0f64; N_CENT];
        for h in hs {
            let (la, lb) = h.join().unwrap();
            for m in 0..N_CENT {
                gb[m] += lb[m];
                for n in m..N_CENT { ga[m][n] += la[m][n]; }
            }
        }
        (ga, gb)
    });

    for m in 0..N_CENT { for n in 0..m { a_mat[m][n] = a_mat[n][m]; } }
    let ridge = 1e-4 * a_mat[0][0].max(1.0);
    for m in 0..N_CENT {
        a_mat[m][m] += ridge;
        b_vec[m] += ridge * ((m + 1) as f64);
    }
    let mut aug = [[0.0f64; N_CENT + 1]; N_CENT];
    for m in 0..N_CENT {
        for n in 0..N_CENT { aug[m][n] = a_mat[m][n]; }
        aug[m][N_CENT] = b_vec[m];
    }
    for col in 0..N_CENT {
        let mut piv = col;
        for r in (col + 1)..N_CENT {
            if aug[r][col].abs() > aug[piv][col].abs() { piv = r; }
        }
        aug.swap(col, piv);
        let pv = aug[col][col];
        for k in col..=N_CENT { aug[col][k] /= pv; }
        for r in 0..N_CENT {
            if r == col { continue; }
            let f = aug[r][col];
            for k in col..=N_CENT { aug[r][k] -= f * aug[col][k]; }
        }
    }
    let mut cent = [0.0f64; N_CENT + 1];
    for m in 1..=N_CENT {
        let v = aug[m - 1][N_CENT].clamp(0.1, 15.999);
        let q_u16 = (v * 4096.0).round().clamp(1.0, 65535.0) as u16;
        cent[m] = (q_u16 as f64) / 4096.0;
    }
    cent
}

fn estimate_viterbi_mag_bits(
    q_col: &[i32],
    row_band_ratio: &[f64; V_BANDS],
    beta: f64,
) -> Vec<[[f64; V_MAX_MAG + 1]; V_BANDS]> {
    let mut col_rms = [0.0f64; COLS];
    for j in 0..COLS {
        let mut s2 = 0.0;
        for r in 0..ROWS { let q = q_col[j * ROWS + r] as f64; s2 += q * q; }
        col_rms[j] = (s2 / (ROWS as f64)).sqrt().max(0.6);
    }
    let mut out = vec![[[0.0f64; V_MAX_MAG + 1]; V_BANDS]; COLS];
    for j in 0..COLS {
        for b in 0..V_BANDS {
            let sig = (col_rms[j] * row_band_ratio[b]).max(0.45);
            for p in 0..2 {
                let mut probs = [0.0f64; V_MAX_MAG + 1];
                let mut psum = 0.0;
                let mut m = p;
                while m <= V_MAX_MAG {
                    let pr = (-0.5 * ((m as f64) / sig).powf(beta)).exp();
                    probs[m] = pr;
                    psum += pr * (if m == 0 { 1.0 } else { 2.0 });
                    m += 2;
                }
                let mut m2 = p;
                while m2 <= V_MAX_MAG {
                    out[j][b][m2] = -(probs[m2] / psum).max(1e-12).log2();
                    m2 += 2;
                }
            }
        }
    }
    out
}

fn encode_cmix_blob(
    q_col: &[i32],
    col_u10: &[u16; COLS],
    cent_f64: &[f64; N_CENT + 1],
    w: &[f64],
    s_a: &[f64],
    s_b: &[f64],
    den_a: f64,
    den_b: f64,
    st: &mut CoderState,
) -> (Vec<u8>, Vec<u16>, f64, f64) {
    let mut cent_u16 = [0u16; N_CENT + 1];
    let mut cent_f32 = [0.0f32; N_CENT + 1];
    for m in 1..=N_CENT {
        let u = (cent_f64[m] * 4096.0).round().clamp(1.0, 65535.0) as u16;
        cent_u16[m] = u;
        cent_f32[m] = (u as f32) * (1.0f32 / 4096.0f32);
    }
    let mut col_scales_f32 = [0.0f32; COLS];
    for j in 0..COLS { col_scales_f32[j] = u10_to_scale(col_u10[j]); }

    let mut wp_bf16 = vec![0u16; ROWS * COLS];
    for j in 0..COLS {
        let s_j = col_scales_f32[j];
        for r in 0..ROWS {
            wp_bf16[r * COLS + j] = f32_to_bf16(q_to_recon(q_col[j * ROWS + r], &cent_f32) * s_j);
        }
    }
    let e_a = eval_quad_err(&wp_bf16, w, s_a, den_a);
    let e_b = eval_quad_err(&wp_bf16, w, s_b, den_b);

    let mut blob = Vec::with_capacity(835_000);
    for m in 1..=N_CENT { blob.extend_from_slice(&cent_u16[m].to_le_bytes()); }

    st.init_weights();
    let mut rc = BinEnc::new(835_000);

    for j in 0..COLS {
        let h = col_u10[j];
        let top7 = (h >> 3) as usize;
        let mut node = 1usize;
        for b in (0..7).rev() {
            let bit = ((top7 >> b) & 1) as u32;
            let c = &mut st.cnts[OFF_SCALE + node];
            rc.enc_bit(c.p12_f() as u32, bit);
            c.upd(bit);
            node = (node << 1) | (bit as usize);
        }
        let low3 = (h & 7) as u32;
        for b in (0..3).rev() { rc.enc_bit(2048, (low3 >> b) & 1); }
        st.col_u10[j] = h;
        st.col_scales[j] = col_scales_f32[j];
    }

    let med_sc = st.find_median_and_init_priors();

    for j in 0..COLS {
        let sj = st.col_scales[j];
        let sj2 = sj * sj;
        let l2_s = fast_log2(med_sc / (if sj > 1e-12f32 { sj } else { 1e-12f32 }));
        let mut state: usize = 0;
        let mut prev_r_q: i32 = 1;
        let mut prev_r_sgn: u8 = 0;

        for r in 0..ROWS {
            let p = state & 1;
            st.prepare_step(j, r, sj2, l2_s, prev_r_q);

            let q = q_col[j * ROWS + r];
            let mag = q.abs();
            debug_assert_eq!((mag as usize) & 1, p);

            let mut cur_m = p as i32;
            let mut level = 0usize;
            loop {
                let lv = if level < N_LV { level } else { N_LV - 1 };
                let bit_val = if mag > cur_m { 1u32 } else { 0u32 };
                st.dec_or_enc_bit_step(p, lv, Some(bit_val), |p12, bo| {
                    let b = bo.unwrap();
                    rc.enc_bit(p12, b);
                    b
                });
                if bit_val == 0 { break; }
                cur_m += 2;
                level += 1;
            }

            if mag > 0 {
                let pc_sgn = st.prev_c_sgn[r] as usize;
                let sctx = OFF_SGN + ((p << 3) | (((state >> 1) & 1) << 2) | (((prev_r_sgn as usize) & 1) << 1) | (pc_sgn & 1));
                let c = &mut st.cnts[sctx];
                let sbit = if q > 0 { 1u32 } else { 0u32 };
                rc.enc_bit(c.p12_f() as u32, sbit);
                c.upd(sbit);
            }

            let k = (q - (p as i32)) >> 1;
            state = next_state(state, (k & 1) as usize);

            st.update_stats(j, r, sj2, mag, q, &mut prev_r_sgn);
            prev_r_q = mag;
        }
    }
    blob.extend_from_slice(&rc.finish());
    (blob, wp_bf16, e_a, e_b)
}

fn run_ectcq512_cmix(
    w: &[f64],
    w_col: &[f64],
    v_row_band: &[u8; ROWS],
    row_band_ratio: &[f64; V_BANDS],
    s_a: &[f64],
    s_b: &[f64],
    den_a: f64,
    den_b: f64,
    l_mat: &[f64],
    hd_mat: &[f64],
    base_cs: &[f64],
    alpha: f64,
    lam_init: f64,
    lam_cd_mult: f64,
    beta: f64,
    cd_passes: usize,
    preds: &TrellisPreds,
    coder_st: &mut CoderState,
) -> (Vec<u8>, Vec<u16>, f64, f64) {
    let mut col_u10 = [0u16; COLS];
    let mut col_scales = [0.0f64; COLS];
    for j in 0..COLS {
        let h = scale_to_u10((alpha * base_cs[j]) as f32);
        col_u10[j] = h;
        col_scales[j] = u10_to_scale(h) as f64;
    }

    let mut cent = [0.0f64; N_CENT + 1];
    for m in 1..=N_CENT { cent[m] = m as f64; }

    let mut init_mag_bits = vec![[[0.0f64; V_MAX_MAG + 1]; V_BANDS]; COLS];
    for j in 0..COLS {
        let mut s2 = 0.0;
        for r in 0..ROWS { let x = w_col[j * ROWS + r] / col_scales[j]; s2 += x * x; }
        let rms = (s2 / (ROWS as f64)).sqrt().max(0.6);
        for b in 0..V_BANDS {
            let sig = (rms * row_band_ratio[b]).max(0.45);
            for p in 0..2 {
                let mut probs = [0.0f64; V_MAX_MAG + 1];
                let mut psum = 0.0;
                let mut m = p;
                while m <= V_MAX_MAG {
                    let pr = (-0.5 * ((m as f64) / sig).powf(beta)).exp();
                    probs[m] = pr;
                    psum += pr * (if m == 0 { 1.0 } else { 2.0 });
                    m += 2;
                }
                let mut m2 = p;
                while m2 <= V_MAX_MAG {
                    init_mag_bits[j][b][m2] = -(probs[m2] / psum).max(1e-12).log2();
                    m2 += 2;
                }
            }
        }
    }

    let mut w_work = w_col.to_vec();
    let mut q_col = vec![0i32; COLS * ROWS];
    let mut p_col = vec![0u8; COLS * ROWS];
    let mut wp_col = vec![0.0f64; COLS * ROWS];
    let mut back = vec![0u8; ROWS * N_STATES];
    let mut bc_q = vec![[0i32; 4]; ROWS];
    let mut x_buf = vec![0.0f64; ROWS];
    let mut e_j = vec![0.0f64; ROWS];

    for j in (0..COLS).rev() {
        let s = col_scales[j];
        let inv_s = 1.0 / s;
        let wj_work = &w_work[j * ROWS..(j + 1) * ROWS];
        let wj_orig = &w_col[j * ROWS..(j + 1) * ROWS];
        for r in 0..ROWS { x_buf[r] = wj_work[r] * inv_s; }
        let qj = &mut q_col[j * ROWS..(j + 1) * ROWS];
        let pj = &mut p_col[j * ROWS..(j + 1) * ROWS];
        viterbi_col(&x_buf, v_row_band, lam_init, &init_mag_bits[j], &cent, preds, &mut back, &mut bc_q, qj, pj);
        for r in 0..ROWS {
            let wpv = q_recon_f64(qj[r], &cent) * s;
            wp_col[j * ROWS + r] = wpv;
            e_j[r] = wpv - wj_orig[r];
        }
        let lrow = &l_mat[j * COLS..j * COLS + j];
        for i in 0..j {
            let lji = lrow[i];
            if lji == 0.0 { continue; }
            let wi = &mut w_work[i * ROWS..(i + 1) * ROWS];
            for r in 0..ROWS { wi[r] -= e_j[r] * lji; }
        }
    }

    if cd_passes > 0 {
        let mut mag_bits = estimate_viterbi_mag_bits(&q_col, row_band_ratio, beta);
        let mut g_col = vec![0.0f64; COLS * ROWS];
        let build_grad = |wp_c: &[f64], g_c: &mut [f64]| {
            g_c.fill(0.0);
            let cols_per_t = COLS / 4;
            thread::scope(|sc| {
                let mut chunks = g_c.chunks_mut(cols_per_t * ROWS);
                for t in 0..4 {
                    let g_slice = chunks.next().unwrap();
                    let j0 = t * cols_per_t;
                    sc.spawn(move || {
                        for k in 0..COLS {
                            let wk = &w_col[k * ROWS..(k + 1) * ROWS];
                            let wpk = &wp_c[k * ROWS..(k + 1) * ROWS];
                            let hrow = &hd_mat[k * COLS..(k + 1) * COLS];
                            for dj in 0..cols_per_t {
                                let hkj = hrow[j0 + dj];
                                if hkj == 0.0 { continue; }
                                let gj = &mut g_slice[dj * ROWS..(dj + 1) * ROWS];
                                for r in 0..ROWS { gj[r] += (wpk[r] - wk[r]) * hkj; }
                            }
                        }
                    });
                }
            });
        };
        build_grad(&wp_col, &mut g_col);

        let mut mean_hs2 = 0.0;
        for j in 0..COLS { mean_hs2 += hd_mat[j * COLS + j] * col_scales[j] * col_scales[j]; }
        mean_hs2 /= COLS as f64;
        let lam_glob = lam_cd_mult * mean_hs2;

        let mut new_q = vec![0i32; ROWS];
        let mut new_p = vec![0u8; ROWS];
        let mut delta = vec![0.0f64; ROWS];
        let mut nz_rows: Vec<(usize, f64)> = Vec::with_capacity(ROWS);

        for pass in 0..cd_passes {
            if (pass == 2 || pass == cd_passes - 1) && cd_passes >= 2 {
                cent = solve_optimal_centroids_set_a(&q_col, &col_scales, w, s_a);
                for j in 0..COLS {
                    let s = col_scales[j];
                    for r in 0..ROWS { wp_col[j * ROWS + r] = q_recon_f64(q_col[j * ROWS + r], &cent) * s; }
                }
                build_grad(&wp_col, &mut g_col);
            }
            for j in 0..COLS {
                let s = col_scales[j];
                let inv_s = 1.0 / s;
                let hjj = hd_mat[j * COLS + j];
                let inv_hjj = 1.0 / hjj;
                let lam_j = lam_glob / (hjj * s * s);
                let mb_j = &mag_bits[j];

                let mut old_obj = 0.0f64;
                for r in 0..ROWS {
                    let tgt = wp_col[j * ROWS + r] - g_col[j * ROWS + r] * inv_hjj;
                    let xr = tgt * inv_s;
                    x_buf[r] = xr;
                    let oq = q_col[j * ROWS + r];
                    let d = xr - q_recon_f64(oq, &cent);
                    old_obj += d * d + lam_j * rate_of_q(oq, &mb_j[v_row_band[r] as usize]);
                }

                let new_obj = viterbi_col(&x_buf, v_row_band, lam_j, mb_j, &cent, preds, &mut back, &mut bc_q, &mut new_q, &mut new_p);
                if new_obj + 1e-9 < old_obj {
                    nz_rows.clear();
                    for r in 0..ROWS {
                        let nw = q_recon_f64(new_q[r], &cent) * s;
                        let d = nw - wp_col[j * ROWS + r];
                        delta[r] = d;
                        if d != 0.0 {
                            wp_col[j * ROWS + r] = nw;
                            nz_rows.push((r, d));
                        }
                        q_col[j * ROWS + r] = new_q[r];
                        p_col[j * ROWS + r] = new_p[r];
                    }
                    if !nz_rows.is_empty() {
                        let hrow = &hd_mat[j * COLS..(j + 1) * COLS];
                        if nz_rows.len() > ROWS / 4 {
                            for i in 0..COLS {
                                let hji = hrow[i];
                                if hji == 0.0 { continue; }
                                let gi = &mut g_col[i * ROWS..(i + 1) * ROWS];
                                for r in 0..ROWS { gi[r] += delta[r] * hji; }
                            }
                        } else {
                            for i in 0..COLS {
                                let hji = hrow[i];
                                if hji == 0.0 { continue; }
                                let gi = &mut g_col[i * ROWS..(i + 1) * ROWS];
                                for &(r, dr) in &nz_rows { gi[r] += dr * hji; }
                            }
                        }
                    }
                }
            }
            if pass + 1 < cd_passes {
                mag_bits = estimate_viterbi_mag_bits(&q_col, row_band_ratio, beta);
            }
        }
    }

    cent = solve_optimal_centroids_set_a(&q_col, &col_scales, w, s_a);
    encode_cmix_blob(&q_col, &col_u10, &cent, w, s_a, s_b, den_a, den_b, coder_st)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let data_dir = &args[1];
    let out_blob = &args[2];

    let t0 = Instant::now();
    let w = load_reference(&format!("{}/reference.bin", data_dir));
    let mut w_col = vec![0.0f64; COLS * ROWS];
    for r in 0..ROWS { for j in 0..COLS { w_col[j * ROWS + r] = w[r * COLS + j]; } }
    let s_a = load_moments(&format!("{}/moments-a.bin", data_dir));
    let s_b = load_moments(&format!("{}/moments-b.bin", data_dir));
    let den_a = eval_den(&w, &s_a);
    let den_b = eval_den(&w, &s_b);
    let preds = TrellisPreds::build();

    let (_, d_ref, _) = cholesky_ldl(&s_a, 0.05);
    let mut row_bit_e: Vec<(f64, usize)> = (0..ROWS).map(|r| {
        let wr = &w[r * COLS..(r + 1) * COLS];
        let e: f64 = (0..COLS).map(|j| d_ref[j] * wr[j] * wr[j]).sum();
        (e, r)
    }).collect();
    let mean_re: f64 = row_bit_e.iter().map(|x| x.0).sum::<f64>() / (ROWS as f64);
    row_bit_e.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut v_row_band = [0u8; ROWS];
    let mut band_esum = [0.0f64; V_BANDS];
    for (rank, &(e, r)) in row_bit_e.iter().enumerate() {
        let b = (rank * V_BANDS) / ROWS;
        v_row_band[r] = b as u8;
        band_esum[b] += e;
    }
    let mut row_band_ratio = [1.0f64; V_BANDS];
    for b in 0..V_BANDS {
        let b_mean = band_esum[b] / ((ROWS / V_BANDS) as f64);
        row_band_ratio[b] = (b_mean / mean_re).sqrt();
    }
    println!("Loaded in {:.2}s (R7: 512-state ECTCQ + 4-pass RD-CD + slim f32 hybrid mixer)", t0.elapsed().as_secs_f64());

    let mut coder_st = Box::new(CoderState::zeroed());

    // Focused 3-config sweep around R7 winner pushing error_b tightly to ~0.020990 (4-pass RD-CD)
    // Weights, row bands, and centroids fitted on Set A only; step size & hyperparams chosen using Set B error
    // (damp, p_exp, lam, beta, cd_passes)
    let configs: &[(f64, f64, f64, f64, usize)] = &[
        (0.050, 0.55, 0.38, 1.85, 4),
        (0.050, 0.56, 0.40, 1.85, 4),
        (0.048, 0.55, 0.36, 1.85, 4),
    ];

    let mut best_blob: Option<Vec<u8>> = None;
    let mut best_wp: Option<Vec<u16>> = None;
    let mut best_size = usize::MAX;
    let mut best_desc = String::new();

    for &(damp, p_exp, lam, beta, cd_passes) in configs {
        let tc = Instant::now();
        let (l_mat, d_vec, hd_mat) = cholesky_ldl(&s_a, damp);
        let mut base_cs: Vec<f64> = d_vec.iter().map(|&d| d.powf(-p_exp)).collect();
        let mut sorted = base_cs.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let med = sorted[COLS / 2];
        for v in &mut base_cs { *v /= med; }

        let mut alpha = 0.01245;
        let r0 = run_ectcq512_cmix(
            &w, &w_col, &v_row_band, &row_band_ratio, &s_a, &s_b, den_a, den_b,
            &l_mat, &hd_mat, &base_cs, alpha, lam, 0.0, beta, 0, &preds, &mut coder_st,
        );
        alpha *= (0.02122 / r0.2.max(r0.3)).sqrt();

        let mut res = run_ectcq512_cmix(
            &w, &w_col, &v_row_band, &row_band_ratio, &s_a, &s_b, den_a, den_b,
            &l_mat, &hd_mat, &base_cs, alpha, lam, lam, beta, cd_passes, &preds, &mut coder_st,
        );
        for _ in 0..3 {
            let em = res.2.max(res.3);
            if em >= 0.020980 && em <= 0.020996 { break; }
            let tgt = if em > 0.020996 { 0.020982 } else { 0.020991 };
            alpha *= (tgt / em).sqrt();
            res = run_ectcq512_cmix(
                &w, &w_col, &v_row_band, &row_band_ratio, &s_a, &s_b, den_a, den_b,
                &l_mat, &hd_mat, &base_cs, alpha, lam, lam, beta, cd_passes, &preds, &mut coder_st,
            );
        }
        let ok = res.2 <= 0.020998 && res.3 <= 0.020998;
        println!(
            "[R8 d={:.3} p={:.2} l={:.2} b={:.2} a={:.5}] blob={:7} B | eA={:.6} eB={:.6} ({:.1}s) {}",
            damp, p_exp, lam, beta, alpha, res.0.len(), res.2, res.3, tc.elapsed().as_secs_f64(),
            if ok { "OK" } else { "OVER" }
        );
        if ok && res.0.len() < best_size {
            best_size = res.0.len();
            best_blob = Some(res.0);
            best_wp = Some(res.1);
            best_desc = format!("d={} p={} l={} b={} a={:.5} eA={:.6} eB={:.6}", damp, p_exp, lam, beta, alpha, res.2, res.3);
        }
    }

    let blob = best_blob.expect("no valid solution");
    let expected_wp = best_wp.unwrap();
    let mut decoded_wp = vec![0u16; ROWS * COLS];
    let td = Instant::now();
    decode_blob(&blob, &mut decoded_wp, &mut coder_st);
    let mismatches = decoded_wp.iter().zip(expected_wp.iter()).filter(|(a, b)| a != b).count();
    assert_eq!(mismatches, 0, "DECODE MISMATCH: {}", mismatches);
    println!("\nSELF-CHECK PASSED (0 mismatches, native decode {:.1} ms)! BEST: {} B ({})",
        td.elapsed().as_secs_f64() * 1000.0, blob.len(), best_desc);
    let mut f = File::create(out_blob).unwrap();
    f.write_all(&blob).unwrap();
    println!("Wrote {} in {:.1}s total.", out_blob, t0.elapsed().as_secs_f64());
}
