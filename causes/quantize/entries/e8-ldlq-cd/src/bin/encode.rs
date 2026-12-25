use std::env;
use std::fs::{self, File};
use std::io::Write;
use std::thread;
use std::time::Instant;

use decoder::codec::{
    decode_blob, f32_to_bf16, scale_to_u16, u16_to_scale, E8Tables, BLOCKS_PER_COL, CDF_SCALE,
    COLS, ESC_SYM, K_MAX, N_CLUSTERS, NUM_SYMS, ROWS,
};

struct RangeEnc {
    low: u64,
    range: u32,
    cache: u8,
    ff_num: u32,
    first_byte: bool,
    out: Vec<u8>,
}

impl RangeEnc {
    fn new(cap: usize) -> Self {
        Self {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            ff_num: 0,
            first_byte: true,
            out: Vec::with_capacity(cap),
        }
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
    #[inline]
    fn enc_cdf(&mut self, cdf: &[u16; NUM_SYMS + 1], sym: usize) {
        let r = self.range >> 12;
        let cum = cdf[sym] as u32;
        let freq = (cdf[sym + 1] - cdf[sym]) as u32;
        self.low += (cum as u64) * (r as u64);
        self.range = if sym + 1 < NUM_SYMS { freq * r } else { self.range - cum * r };
        self.renorm();
    }
    #[inline]
    fn enc_uniform_u32(&mut self, v: u32, total: u32) {
        let r = self.range / total;
        self.low += (v as u64) * (r as u64);
        self.range = if v + 1 < total { r } else { self.range - v * r };
        self.renorm();
    }
    fn enc_uniform_u64(&mut self, val: u64, n: u64) {
        if n <= 1 { return; }
        if n <= 32768 { self.enc_uniform_u32(val as u32, n as u32); return; }
        let hi_n = (n + 32767) >> 15;
        let hi = val >> 15;
        let lo = val & 32767;
        self.enc_uniform_u64(hi, hi_n);
        let rem = n - (hi << 15);
        let lo_n = if rem < 32768 { rem } else { 32768 };
        self.enc_uniform_u32(lo as u32, lo_n as u32);
    }
    fn enc_escape_coord(&mut self, val: i32) {
        let zz = ((val << 1) ^ (val >> 31)) as u32;
        if zz < 255 {
            self.enc_uniform_u32(zz, 256);
        } else {
            self.enc_uniform_u32(255, 256);
            self.enc_uniform_u32(zz - 255, 4096);
        }
    }
    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 { self.shift_low(); }
        self.out
    }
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

fn eval_quad_err(wp_bf16: &[u16], w: &[f64], s: &[f64], den: f64) -> f64 {
    let n_threads = 4usize;
    let chunk = ROWS / n_threads;
    let total: f64 = thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..n_threads {
            let r0 = t * chunk;
            let r1 = r0 + chunk;
            hs.push(sc.spawn(move || {
                let mut acc = 0.0f64;
                let mut diff = [0.0f64; COLS];
                for r in r0..r1 {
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

fn eval_den(w: &[f64], s: &[f64]) -> f64 {
    let n_threads = 4usize;
    let chunk = ROWS / n_threads;
    thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..n_threads {
            let r0 = t * chunk;
            let r1 = r0 + chunk;
            hs.push(sc.spawn(move || {
                let mut acc = 0.0f64;
                for r in r0..r1 {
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

fn optimal_wiener_scale(wp_col: &[f64], w: &[f64], s: &[f64]) -> f64 {
    let n_threads = 4usize;
    let chunk = ROWS / n_threads;
    let (num, den) = thread::scope(|sc| {
        let mut hs = Vec::new();
        for t in 0..n_threads {
            let r0 = t * chunk;
            let r1 = r0 + chunk;
            hs.push(sc.spawn(move || {
                let mut lnum = 0.0f64;
                let mut lden = 0.0f64;
                let mut pr = [0.0f64; COLS];
                for r in r0..r1 {
                    let wr = &w[r * COLS..(r + 1) * COLS];
                    for j in 0..COLS { pr[j] = wp_col[j * ROWS + r]; }
                    for i in 0..COLS {
                        let pi = pr[i];
                        if pi == 0.0 { continue; }
                        let srow = &s[i * COLS..(i + 1) * COLS];
                        let mut sw = 0.0f64;
                        let mut sp = 0.0f64;
                        for j in 0..COLS {
                            let sij = srow[j];
                            sw += sij * wr[j];
                            sp += sij * pr[j];
                        }
                        lnum += pi * sw;
                        lden += pi * sp;
                    }
                }
                (lnum, lden)
            }));
        }
        hs.into_iter().fold((0.0, 0.0), |(an, ad), h| {
            let (ln, ld) = h.join().unwrap();
            (an + ln, ad + ld)
        })
    });
    if den > 0.0 { num / den } else { 1.0 }
}

#[inline(always)]
fn nearest_d8(x: &[f64; 8]) -> [f64; 8] {
    let mut f = [0.0f64; 8];
    let mut sum_i = 0i32;
    let mut best_i = 0usize;
    let mut best_abs = -1.0f64;
    let mut best_err = 0.0f64;
    for i in 0..8 {
        let r = x[i].round();
        f[i] = r;
        sum_i += r as i32;
        let e = x[i] - r;
        let ae = e.abs();
        if ae > best_abs { best_abs = ae; best_i = i; best_err = e; }
    }
    if (sum_i & 1) != 0 {
        f[best_i] += if best_err >= 0.0 { 1.0 } else { -1.0 };
    }
    f
}

/// Exact RD-optimal E8 candidate selection using explicit per-shell bit costs `sym_bits`!
#[inline]
fn nearest_e8_exact_rd(
    x: &[f64; 8],
    lam: f64,
    sym_bits: &[f64; NUM_SYMS],
    shell_bits: &[f64],
    init_q2: Option<[i32; 8]>,
) -> [i32; 8] {
    let eval_cand = |q2: &[i32; 8]| -> f64 {
        let mut n2_4 = 0i64;
        let mut dist = 0.0f64;
        for i in 0..8 {
            let qi = q2[i];
            n2_4 += (qi as i64) * (qi as i64);
            let d = x[i] - (qi as f64) * 0.5;
            dist += d * d;
        }
        let k = (n2_4 / 8) as usize;
        let rate = if k == 0 {
            sym_bits[0]
        } else if k <= K_MAX {
            sym_bits[k] + shell_bits[k]
        } else {
            sym_bits[ESC_SYM] + 64.0
        };
        dist + lam * rate
    };

    let mut best_q2 = [0i32; 8];
    let mut best_cost = eval_cand(&best_q2);
    if let Some(q0) = init_q2 {
        let c0 = eval_cand(&q0);
        if c0 < best_cost { best_cost = c0; best_q2 = q0; }
    }

    let betas: &[f64] = if lam <= 0.0 {
        &[1.0]
    } else {
        &[1.0, 0.94, 0.87, 0.79, 0.70, 0.58]
    };
    for &beta in betas {
        let mut xb = [0.0f64; 8];
        let mut xbh = [0.0f64; 8];
        for i in 0..8 { xb[i] = x[i] * beta; xbh[i] = xb[i] - 0.5; }
        let qe = nearest_d8(&xb);
        let mut qh = nearest_d8(&xbh);
        for i in 0..8 { qh[i] += 0.5; }
        for cand in [&qe, &qh] {
            let mut q2 = [0i32; 8];
            for i in 0..8 { q2[i] = (cand[i] * 2.0).round() as i32; }
            let c = eval_cand(&q2);
            if c < best_cost { best_cost = c; best_q2 = q2; }
        }
    }
    best_q2
}

fn build_cdfs_from_counts(counts: &[u64; NUM_SYMS]) -> ([u16; NUM_SYMS], [u16; NUM_SYMS + 1]) {
    let total: u64 = counts.iter().sum();
    let mut freqs = [0u16; NUM_SYMS];
    let mut used = 0u32;
    for s in 0..NUM_SYMS {
        if counts[s] > 0 { freqs[s] = 1; used += 1; }
    }
    let rem = CDF_SCALE - used;
    let mut fracs: Vec<(f64, usize)> = Vec::new();
    let mut assigned = 0u32;
    for s in 0..NUM_SYMS {
        if counts[s] > 0 {
            let exact = (counts[s] as f64) * (rem as f64) / (total as f64);
            let fl = exact.floor() as u32;
            freqs[s] += fl as u16;
            assigned += fl;
            fracs.push((exact - (fl as f64), s));
        }
    }
    fracs.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    let left = (rem - assigned) as usize;
    for i in 0..left { freqs[fracs[i].1] += 1; }
    let mut cdf = [0u16; NUM_SYMS + 1];
    let mut acc = 0u16;
    for s in 0..NUM_SYMS { cdf[s] = acc; acc += freqs[s]; }
    cdf[NUM_SYMS] = acc;
    (freqs, cdf)
}

fn pack_and_score(
    q2_all: &[[i32; 8]],
    col_scales_f64: &[f64; COLS],
    w: &[f64],
    s_a: &[f64],
    s_b: &[f64],
    den_a: f64,
    den_b: f64,
    tables: &E8Tables,
) -> (Vec<u8>, Vec<u16>, f64, f64, f64, usize, [u8; COLS], [[f64; NUM_SYMS]; N_CLUSTERS]) {
    let mut col_scales_u16 = [0u16; COLS];
    let mut col_scales_f32 = [0.0f32; COLS];
    for j in 0..COLS {
        let h = scale_to_u16(col_scales_f64[j] as f32);
        col_scales_u16[j] = h;
        col_scales_f32[j] = u16_to_scale(h);
    }

    let mut wp_bf16 = vec![0u16; ROWS * COLS];
    let mut syms = vec![0u8; COLS * BLOCKS_PER_COL];
    let mut col_mean_k = vec![(0.0f64, 0usize); COLS];
    let mut zero_cnt = 0usize;
    let mut esc_cnt = 0usize;
    for j in 0..COLS {
        let half_s = col_scales_f32[j] * 0.5f32;
        let mut ksum = 0.0f64;
        for b in 0..BLOCKS_PER_COL {
            let q2 = q2_all[j * BLOCKS_PER_COL + b];
            let mut n2_4 = 0i64;
            for m in 0..8 {
                let r = b * 8 + m;
                wp_bf16[r * COLS + j] = f32_to_bf16((q2[m] as f32) * half_s);
                n2_4 += (q2[m] as i64) * (q2[m] as i64);
            }
            let k = (n2_4 / 8) as usize;
            ksum += k as f64;
            if k == 0 { zero_cnt += 1; syms[j * BLOCKS_PER_COL + b] = 0; }
            else if k <= K_MAX { syms[j * BLOCKS_PER_COL + b] = k as u8; }
            else { esc_cnt += 1; syms[j * BLOCKS_PER_COL + b] = ESC_SYM as u8; }
        }
        col_mean_k[j] = (ksum / (BLOCKS_PER_COL as f64), j);
    }

    let e_a = eval_quad_err(&wp_bf16, w, s_a, den_a);
    let e_b = eval_quad_err(&wp_bf16, w, s_b, den_b);

    col_mean_k.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut col_cluster = [0u8; COLS];
    for (rank, &(_, j)) in col_mean_k.iter().enumerate() {
        col_cluster[j] = ((rank * N_CLUSTERS) / COLS) as u8;
    }

    let mut cluster_counts = [[0u64; NUM_SYMS]; N_CLUSTERS];
    for j in 0..COLS {
        let c = col_cluster[j] as usize;
        for b in 0..BLOCKS_PER_COL {
            cluster_counts[c][syms[j * BLOCKS_PER_COL + b] as usize] += 1;
        }
    }
    let mut all_freqs = [[0u16; NUM_SYMS]; N_CLUSTERS];
    let mut all_cdfs = [[0u16; NUM_SYMS + 1]; N_CLUSTERS];
    let mut emp_bits = [[12.0f64; NUM_SYMS]; N_CLUSTERS];
    for c in 0..N_CLUSTERS {
        let (f, cdf) = build_cdfs_from_counts(&cluster_counts[c]);
        all_freqs[c] = f;
        all_cdfs[c] = cdf;
        for s in 0..NUM_SYMS {
            if f[s] > 0 {
                emp_bits[c][s] = -((f[s] as f64) / (CDF_SCALE as f64)).log2();
            } else {
                emp_bits[c][s] = 13.0;
            }
        }
    }

    let mut blob = Vec::with_capacity(920_000);
    for j in 0..COLS { blob.extend_from_slice(&col_scales_u16[j].to_le_bytes()); }
    for j in 0..(COLS / 2) {
        blob.push((col_cluster[2 * j] & 0x0f) | ((col_cluster[2 * j + 1] & 0x0f) << 4));
    }
    for c in 0..N_CLUSTERS {
        for s in 0..NUM_SYMS {
            let f = all_freqs[c][s];
            if f < 128 {
                blob.push(f as u8);
            } else {
                blob.push(0x80 | ((f >> 8) as u8));
                blob.push((f & 0xff) as u8);
            }
        }
    }
    let mut rc = RangeEnc::new(900_000);
    for j in 0..COLS {
        let cdf = &all_cdfs[col_cluster[j] as usize];
        for b in 0..BLOCKS_PER_COL {
            let sym = syms[j * BLOCKS_PER_COL + b] as usize;
            rc.enc_cdf(cdf, sym);
            if sym >= 1 && sym <= K_MAX {
                let q2 = &q2_all[j * BLOCKS_PER_COL + b];
                let idx = tables.rank(sym, q2);
                let cnt = tables.shell_count(sym);
                rc.enc_uniform_u64(idx, cnt);
            } else if sym == ESC_SYM {
                let q2 = &q2_all[j * BLOCKS_PER_COL + b];
                for m in 0..8 { rc.enc_escape_coord(q2[m]); }
            }
        }
    }
    blob.extend_from_slice(&rc.finish());

    (blob, wp_bf16, e_a, e_b, (zero_cnt as f64) / ((COLS * BLOCKS_PER_COL) as f64), esc_cnt, col_cluster, emp_bits)
}

fn run_ldlq_plus_cd(
    w: &[f64],
    w_col: &[f64],
    s_fit: &[f64],
    s_a: &[f64],
    s_b: &[f64],
    den_a: f64,
    den_b: f64,
    l_mat: &[f64],
    hd_mat: &[f64],
    base_cs: &[f64],
    alpha: f64,
    lam_ldlq: f64,
    lam_cd_mult: f64,
    cd_passes: usize,
    tables: &E8Tables,
    shell_bits: &[f64],
) -> (Vec<u8>, Vec<u16>, f64, f64, f64, usize) {
    let mut w_work = w_col.to_vec();
    let mut q2_all = vec![[0i32; 8]; COLS * BLOCKS_PER_COL];
    let mut wp_col = vec![0.0f64; COLS * ROWS];
    let mut col_scales = [0.0f64; COLS];
    for j in 0..COLS { col_scales[j] = alpha * base_cs[j]; }

    // Default approx sym_bits for initial LDLQ pass
    let mut approx_sym = [4.0f64; NUM_SYMS];
    approx_sym[0] = 1.8;

    // 1. Initial LDLQ pass
    let mut e_j = vec![0.0f64; ROWS];
    for j in (0..COLS).rev() {
        let s = col_scales[j];
        let inv_s = 1.0 / s;
        let half_s = 0.5 * s;
        let wj_work = &w_work[j * ROWS..(j + 1) * ROWS];
        let wj_orig = &w_col[j * ROWS..(j + 1) * ROWS];
        for b in 0..BLOCKS_PER_COL {
            let mut x = [0.0f64; 8];
            for m in 0..8 { x[m] = wj_work[b * 8 + m] * inv_s; }
            let q2 = nearest_e8_exact_rd(&x, lam_ldlq, &approx_sym, shell_bits, None);
            q2_all[j * BLOCKS_PER_COL + b] = q2;
            for m in 0..8 {
                let r = b * 8 + m;
                let wpv = (q2[m] as f64) * half_s;
                wp_col[j * ROWS + r] = wpv;
                e_j[r] = wpv - wj_orig[r];
            }
        }
        let lrow = &l_mat[j * COLS..j * COLS + j];
        for i in 0..j {
            let lji = lrow[i];
            if lji == 0.0 { continue; }
            let wi = &mut w_work[i * ROWS..(i + 1) * ROWS];
            for r in 0..ROWS { wi[r] -= e_j[r] * lji; }
        }
    }

    // 2. Multi-pass Exact RD-Optimal Cyclic Coordinate Descent (using empirical CDF bit costs!)
    if cd_passes > 0 {
        // Compute initial empirical cluster bit costs
        let (_, _, _, _, _, _, mut col_cluster, mut emp_bits) =
            pack_and_score(&q2_all, &col_scales, w, s_a, s_b, den_a, den_b, tables);

        // Compute exact gradient G_col[j][r] = sum_k (wp_col[k][r] - w_col[k][r]) * hd_mat[k, j] in 4 threads!
        let mut g_col = vec![0.0f64; COLS * ROWS];
        let cols_per_t = COLS / 4;
        let wp_ref: &[f64] = &wp_col;
        thread::scope(|sc| {
            let mut chunks = g_col.chunks_mut(cols_per_t * ROWS);
            for t in 0..4 {
                let g_slice = chunks.next().unwrap();
                let j0 = t * cols_per_t;
                sc.spawn(move || {
                    for k in 0..COLS {
                        let wk = &w_col[k * ROWS..(k + 1) * ROWS];
                        let wpk = &wp_ref[k * ROWS..(k + 1) * ROWS];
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

        // Global RD Lagrangian scaled cleanly to mean(H_jj * s_j^2)
        let mut mean_hs2 = 0.0;
        for j in 0..COLS { mean_hs2 += hd_mat[j * COLS + j] * col_scales[j] * col_scales[j]; }
        mean_hs2 /= COLS as f64;
        let lam_glob = lam_cd_mult * mean_hs2;

        let mut delta = vec![0.0f64; ROWS];
        for pass in 0..cd_passes {
            let mut changed_blocks = 0usize;
            for j in 0..COLS {
                let s = col_scales[j];
                let inv_s = 1.0 / s;
                let half_s = 0.5 * s;
                let hjj = hd_mat[j * COLS + j];
                let inv_hjj = 1.0 / hjj;
                let lam_j = lam_glob / (hjj * s * s);
                let c_bits = &emp_bits[col_cluster[j] as usize];
                let mut any_delta = false;
                for b in 0..BLOCKS_PER_COL {
                    let old_q2 = q2_all[j * BLOCKS_PER_COL + b];
                    let mut x = [0.0f64; 8];
                    for m in 0..8 {
                        let r = b * 8 + m;
                        let tgt = wp_col[j * ROWS + r] - g_col[j * ROWS + r] * inv_hjj;
                        x[m] = tgt * inv_s;
                    }
                    let new_q2 = nearest_e8_exact_rd(&x, lam_j, c_bits, shell_bits, Some(old_q2));
                    if new_q2 != old_q2 {
                        changed_blocks += 1;
                        any_delta = true;
                        q2_all[j * BLOCKS_PER_COL + b] = new_q2;
                        for m in 0..8 {
                            let r = b * 8 + m;
                            let new_w = (new_q2[m] as f64) * half_s;
                            let d = new_w - wp_col[j * ROWS + r];
                            wp_col[j * ROWS + r] = new_w;
                            delta[r] = d;
                        }
                    } else {
                        for m in 0..8 { delta[b * 8 + m] = 0.0; }
                    }
                }
                if any_delta {
                    let hrow = &hd_mat[j * COLS..(j + 1) * COLS];
                    for i in 0..COLS {
                        let hji = hrow[i];
                        if hji == 0.0 { continue; }
                        let gi = &mut g_col[i * ROWS..(i + 1) * ROWS];
                        for r in 0..ROWS {
                            let dr = delta[r];
                            if dr != 0.0 { gi[r] += dr * hji; }
                        }
                    }
                }
            }
            if pass + 1 < cd_passes && changed_blocks > 0 {
                // Refresh empirical bit costs for next CD pass
                let (_, _, _, _, _, _, nc, nb) =
                    pack_and_score(&q2_all, &col_scales, w, s_a, s_b, den_a, den_b, tables);
                col_cluster = nc;
                emp_bits = nb;
            }
        }
    }

    // 3. Exact Wiener global scale on s_fit (0 extra bytes!)
    let g_opt = optimal_wiener_scale(&wp_col, w, s_fit);
    for j in 0..COLS { col_scales[j] *= g_opt; }

    let (blob, wp_bf16, e_a, e_b, zf, esc, _, _) =
        pack_and_score(&q2_all, &col_scales, w, s_a, s_b, den_a, den_b, tables);
    (blob, wp_bf16, e_a, e_b, zf, esc)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let data_dir = &args[1];
    let out_blob = &args[2];
    let mode = if args.len() > 3 { args[3].as_str() } else { "A" };

    let t0 = Instant::now();
    let w = load_reference(&format!("{}/reference.bin", data_dir));
    let mut w_col = vec![0.0f64; COLS * ROWS];
    for r in 0..ROWS { for j in 0..COLS { w_col[j * ROWS + r] = w[r * COLS + j]; } }
    let s_a = load_moments(&format!("{}/moments-a.bin", data_dir));
    let s_b = load_moments(&format!("{}/moments-b.bin", data_dir));
    let den_a = eval_den(&w, &s_a);
    let den_b = eval_den(&w, &s_b);
    println!("Loaded in {:.2}s", t0.elapsed().as_secs_f64());

    let mut tables = Box::new(E8Tables {
        dp_even: [[[0; 2]; 2 * K_MAX + 1]; 9],
        dp_odd: [[[0; 4]; K_MAX]; 9],
    });
    tables.build();
    let mut shell_bits = vec![0.0f64; K_MAX + 1];
    for k in 1..=K_MAX { shell_bits[k] = (tables.shell_count(k) as f64).log2(); }

    let s_fit: Vec<f64> = if mode == "AB" {
        (0..COLS * COLS).map(|i| 0.5 * (s_a[i] + s_b[i])).collect()
    } else {
        s_a.clone()
    };

    // Focused high-leverage sweep around damp=0.05..0.07 with 3 CD passes!
    let configs: &[(f64, f64, f64, usize)] = if mode == "AB" {
        &[(0.02, 0.08, 0.08, 3)]
    } else {
        &[
            (0.05, 0.08, 0.05, 3),
            (0.05, 0.08, 0.09, 3),
            (0.05, 0.08, 0.13, 3),
            (0.07, 0.08, 0.09, 3),
        ]
    };

    let mut best_blob: Option<Vec<u8>> = None;
    let mut best_wp: Option<Vec<u16>> = None;
    let mut best_size = usize::MAX;
    let mut best_desc = String::new();

    for &(damp, lam_init, lam_cd, cd_passes) in configs {
        let (l_mat, d_vec, hd_mat) = cholesky_ldl(&s_fit, damp);
        let mut base_cs: Vec<f64> = d_vec.iter().map(|&d| 1.0 / d.sqrt()).collect();
        let mut sorted = base_cs.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let med = sorted[COLS / 2];
        for v in &mut base_cs { *v /= med; }

        // Fast 1-step alpha estimate with cd=0 first, then run CD!
        let mut alpha = if mode == "AB" { 0.0245 } else { 0.0231 };
        let r0 = run_ldlq_plus_cd(
            &w, &w_col, &s_fit, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
            alpha, lam_init, 0.0, 0, &tables, &shell_bits,
        );
        alpha *= (0.02110 / r0.2.max(r0.3)).sqrt(); // slightly higher alpha because CD lowers error!

        let mut res = run_ldlq_plus_cd(
            &w, &w_col, &s_fit, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
            alpha, lam_init, lam_cd, cd_passes, &tables, &shell_bits,
        );
        // 1 exact calibration pass with CD
        let em = res.2.max(res.3);
        if em > 0.02097 || em < 0.02080 {
            alpha *= (0.02095 / em).sqrt();
            res = run_ldlq_plus_cd(
                &w, &w_col, &s_fit, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
                alpha, lam_init, lam_cd, cd_passes, &tables, &shell_bits,
            );
        }
        if res.2.max(res.3) > 0.02099 {
            alpha *= (0.02092 / res.2.max(res.3)).sqrt();
            res = run_ldlq_plus_cd(
                &w, &w_col, &s_fit, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
                alpha, lam_init, lam_cd, cd_passes, &tables, &shell_bits,
            );
        }
        let ok = res.2 <= 0.02099 && res.3 <= 0.02099;
        println!(
            "[{} d={:.2} cd={} lcd={:.2} a={:.5}] blob={:7} B | eA={:.6} eB={:.6} | z0={:4.1}% esc={:3} {}",
            mode, damp, cd_passes, lam_cd, alpha, res.0.len(), res.2, res.3, res.4 * 100.0, res.5,
            if ok { "OK" } else { "OVER" }
        );
        if ok && res.0.len() < best_size {
            best_size = res.0.len();
            best_blob = Some(res.0);
            best_wp = Some(res.1);
            best_desc = format!("mode={} d={} cd={} lcd={} a={:.5} eA={:.6} eB={:.6}", mode, damp, cd_passes, lam_cd, alpha, res.2, res.3);
        }
    }

    let blob = best_blob.expect("no valid solution");
    let expected_wp = best_wp.unwrap();
    let mut decoded_wp = vec![0u16; ROWS * COLS];
    decode_blob(&blob, &mut decoded_wp, &mut tables);
    let mismatches = decoded_wp.iter().zip(expected_wp.iter()).filter(|(a, b)| a != b).count();
    assert_eq!(mismatches, 0, "DECODE MISMATCH: {}", mismatches);
    println!("\nSELF-CHECK PASSED (0 mismatches)! BEST: {} B ({})", blob.len(), best_desc);
    let mut f = File::create(out_blob).unwrap();
    f.write_all(&blob).unwrap();
    println!("Wrote {} in {:.1}s total.", out_blob, t0.elapsed().as_secs_f64());
}
