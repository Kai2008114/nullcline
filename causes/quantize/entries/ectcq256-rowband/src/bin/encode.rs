use std::env;
use std::fs::{self, File};
use std::io::Write;
use std::thread;
use std::time::Instant;

use decoder::codec::{
    decode_blob, f32_to_bf16, next_state, q_to_recon, scale_to_u16, u16_to_scale, CDF_SCALE, COLS,
    ESC_SYM, N_BANDS, N_CDFS, N_CENT, N_COL_CLUSTERS, N_STATES, NUM_SYMS, ROWS,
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
                let c = (b << 1) | p;
                lists[ns].push((s, c));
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

#[inline(always)]
fn zigzag_u32(k: i32) -> u32 {
    ((k << 1) ^ (k >> 31)) as u32
}

#[inline(always)]
fn rate_of_k(k: i32, bits_p: &[f64; NUM_SYMS]) -> f64 {
    let zz = zigzag_u32(k) as usize;
    if zz < ESC_SYM {
        bits_p[zz]
    } else {
        bits_p[ESC_SYM] + if zz < 255 { 8.0 } else { 20.0 }
    }
}

#[inline(always)]
fn q_recon_f64(q: i32, cent: &[f64; N_CENT + 1]) -> f64 {
    let aq = q.unsigned_abs() as usize;
    let mag = if aq <= N_CENT { cent[aq] } else { aq as f64 };
    if q < 0 { -mag } else { mag }
}

/// Exact 256-state Viterbi ECTCQ over one 3,072-row column with per-row-band 2D context bit costs & centroids!
fn viterbi_col(
    x: &[f64],
    row_band: &[u8; ROWS],
    lam: f64,
    band_bits: &[&[[f64; NUM_SYMS]; 2]; N_BANDS],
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
        let rb = row_band[r] as usize;
        let bits_rb = band_bits[rb];
        let mut bc_cost = [1e30f64; 4];
        let mut best_qs = [0i32; 4];
        for c in 0..4 {
            let p = c & 1;
            let bp = &bits_rb[p];
            let m0 = ((xr - (c as f64)) * 0.25).round() as i32;
            let mut bcost = 1e30f64;
            let mut bq = c as i32;
            let cands = [m0 - 1, m0, m0 + 1, -2, -1, 0, 1];
            for &m in &cands {
                let q = (m << 2) + (c as i32);
                let k = (q - (p as i32)) >> 1;
                let rq = q_recon_f64(q, cent);
                let d = xr - rq;
                let val = d * d + lam * rate_of_k(k, bp);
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
        let (ps, pc) = if pick == 0 {
            (preds.ps0[st], preds.pc0[st])
        } else {
            (preds.ps1[st], preds.pc1[st])
        };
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

/// Solve exact 15x15 Set-A quadratic optimal symmetric centroids c[1..=15] (with light ridge toward g*m)!
fn solve_optimal_centroids_set_a(
    q_col: &[i32],
    col_scales: &[f64; COLS],
    w: &[f64],
    s_a: &[f64],
) -> [f64; N_CENT + 1] {
    // Accumulate 15x15 Gram matrix A and 15-vec RHS b in 4 threads!
    // W_approx[r, j] = (fixed |q|>15 part) + sum_{m=1..15} c_m * basis[m][r, j]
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
                    // Precompute sw_res = s_a * w_res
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
                        // Compute s_row_m = s_a * rm (sparse over nonzeros of rm!)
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

    for m in 0..N_CENT {
        for n in 0..m { a_mat[m][n] = a_mat[n][m]; }
    }
    // Light ridge toward m (keeps rare |q|>=12 well-conditioned and prevents OOS drift!)
    let ridge = 1e-4 * a_mat[0][0].max(1.0);
    for m in 0..N_CENT {
        a_mat[m][m] += ridge;
        b_vec[m] += ridge * ((m + 1) as f64);
    }
    // Gaussian elimination with partial pivoting on 15x15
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
        // Clamp to u16 fixed-point / 4096.0 range (max 15.9997)
        let v = aug[m - 1][N_CENT].clamp(0.1, 15.999);
        let q_u16 = (v * 4096.0).round().clamp(1.0, 65535.0) as u16;
        cent[m] = (q_u16 as f64) / 4096.0;
    }
    cent
}

fn build_cdfs_from_counts(counts: &[u64; NUM_SYMS]) -> ([u16; NUM_SYMS], [u16; NUM_SYMS + 1]) {
    let total: u64 = counts.iter().sum();
    let mut freqs = [0u16; NUM_SYMS];
    if total == 0 {
        freqs[0] = CDF_SCALE as u16;
        let mut cdf = [0u16; NUM_SYMS + 1];
        for s in 1..=NUM_SYMS { cdf[s] = CDF_SCALE as u16; }
        return (freqs, cdf);
    }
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

struct PackOut {
    blob: Vec<u8>,
    wp_bf16: Vec<u16>,
    e_a: f64,
    e_b: f64,
    esc_cnt: usize,
    col_cluster: [u8; COLS],
    ctx_map: [[u8; N_BANDS]; N_COL_CLUSTERS],
    emp_bits: [[[f64; NUM_SYMS]; 2]; N_CDFS],
}

fn pack_and_score(
    q_col: &[i32],
    p_col: &[u8],
    col_scales_f64: &[f64; COLS],
    cent_f64: &[f64; N_CENT + 1],
    row_band: &[u8; ROWS],
    w: &[f64],
    s_a: &[f64],
    s_b: &[f64],
    den_a: f64,
    den_b: f64,
    need_blob: bool,
) -> PackOut {
    let mut cent_u16 = [0u16; N_CENT + 1];
    let mut cent_f32 = [0.0f32; N_CENT + 1];
    for m in 1..=N_CENT {
        let u = (cent_f64[m] * 4096.0).round().clamp(1.0, 65535.0) as u16;
        cent_u16[m] = u;
        cent_f32[m] = (u as f32) * (1.0f32 / 4096.0f32);
    }

    let mut col_scales_u16 = [0u16; COLS];
    let mut col_scales_f32 = [0.0f32; COLS];
    for j in 0..COLS {
        let h = scale_to_u16(col_scales_f64[j] as f32);
        col_scales_u16[j] = h;
        col_scales_f32[j] = u16_to_scale(h);
    }

    let mut wp_bf16 = vec![0u16; ROWS * COLS];
    let mut col_mag = vec![(0.0f64, 0usize); COLS];
    let mut esc_cnt = 0usize;
    for j in 0..COLS {
        let s_j = col_scales_f32[j];
        let mut msum = 0.0f64;
        for r in 0..ROWS {
            let q = q_col[j * ROWS + r];
            let p = p_col[j * ROWS + r] as i32;
            let k = (q - p) >> 1;
            if zigzag_u32(k) as usize >= ESC_SYM { esc_cnt += 1; }
            msum += (q.abs()) as f64;
            if need_blob {
                wp_bf16[r * COLS + j] = f32_to_bf16(q_to_recon(q, &cent_f32) * s_j);
            }
        }
        col_mag[j] = (msum / (ROWS as f64), j);
    }

    let (e_a, e_b) = if need_blob {
        (eval_quad_err(&wp_bf16, w, s_a, den_a), eval_quad_err(&wp_bf16, w, s_b, den_b))
    } else {
        (0.0, 0.0)
    };

    // 1. 32 quantile column clusters
    col_mag.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut col_cluster = [0u8; COLS];
    for (rank, &(_, j)) in col_mag.iter().enumerate() {
        col_cluster[j] = ((rank * N_COL_CLUSTERS) / COLS) as u8;
    }

    // 2. 32x4 = 128 cells sorted by mean |q| -> mapped to 24 CDF pairs
    let mut cell_sum = [[0.0f64; N_BANDS]; N_COL_CLUSTERS];
    let mut cell_cnt = [[0u64; N_BANDS]; N_COL_CLUSTERS];
    for j in 0..COLS {
        let cc = col_cluster[j] as usize;
        for r in 0..ROWS {
            let rb = row_band[r] as usize;
            cell_sum[cc][rb] += (q_col[j * ROWS + r].abs()) as f64;
            cell_cnt[cc][rb] += 1;
        }
    }
    let mut cells: Vec<(f64, usize, usize)> = Vec::with_capacity(N_COL_CLUSTERS * N_BANDS);
    for cc in 0..N_COL_CLUSTERS {
        for rb in 0..N_BANDS {
            cells.push((cell_sum[cc][rb] / (cell_cnt[cc][rb].max(1) as f64), cc, rb));
        }
    }
    cells.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut ctx_map = [[0u8; N_BANDS]; N_COL_CLUSTERS];
    for (idx, &(_, cc, rb)) in cells.iter().enumerate() {
        ctx_map[cc][rb] = ((idx * N_CDFS) / (N_COL_CLUSTERS * N_BANDS)) as u8;
    }

    let mut counts = [[[0u64; NUM_SYMS]; 2]; N_CDFS];
    for j in 0..COLS {
        let cc = col_cluster[j] as usize;
        for r in 0..ROWS {
            let rb = row_band[r] as usize;
            let cid = ctx_map[cc][rb] as usize;
            let q = q_col[j * ROWS + r];
            let p = p_col[j * ROWS + r] as usize;
            let k = (q - (p as i32)) >> 1;
            let zz = zigzag_u32(k) as usize;
            let sym = if zz < ESC_SYM { zz } else { ESC_SYM };
            counts[cid][p][sym] += 1;
        }
    }

    let mut all_freqs = [[[0u16; NUM_SYMS]; 2]; N_CDFS];
    let mut all_cdfs = [[[0u16; NUM_SYMS + 1]; 2]; N_CDFS];
    let mut emp_bits = [[[12.0f64; NUM_SYMS]; 2]; N_CDFS];
    for c in 0..N_CDFS {
        for p in 0..2 {
            let (f, cdf) = build_cdfs_from_counts(&counts[c][p]);
            all_freqs[c][p] = f;
            all_cdfs[c][p] = cdf;
            for s in 0..NUM_SYMS {
                emp_bits[c][p][s] = if f[s] > 0 { -((f[s] as f64) / (CDF_SCALE as f64)).log2() } else { 13.0 };
            }
        }
    }

    let mut blob = Vec::new();
    if need_blob {
        blob.reserve(860_000);
        // 1. 15 u16 centroids (30 B)
        for m in 1..=N_CENT { blob.extend_from_slice(&cent_u16[m].to_le_bytes()); }
        // 2. 1024 u16 col scales (2048 B)
        for j in 0..COLS { blob.extend_from_slice(&col_scales_u16[j].to_le_bytes()); }
        // 3. 3072 2-bit row bands packed 4 per byte (768 B)
        for g in 0..(ROWS / 4) {
            let b = (row_band[4 * g] & 3)
                | ((row_band[4 * g + 1] & 3) << 2)
                | ((row_band[4 * g + 2] & 3) << 4)
                | ((row_band[4 * g + 3] & 3) << 6);
            blob.push(b);
        }
        // 4. 1024 5-bit col clusters packed 8 into 5 bytes (640 B)
        for g in 0..(COLS / 8) {
            let mut acc: u64 = 0;
            for k in 0..8 { acc |= ((col_cluster[8 * g + k] as u64) & 31) << (5 * k); }
            for b in 0..5 { blob.push(((acc >> (8 * b)) & 0xff) as u8); }
        }
        // 5. 32 x 4 ctx_map (128 B)
        for cc in 0..N_COL_CLUSTERS {
            for rb in 0..N_BANDS { blob.push(ctx_map[cc][rb]); }
        }
        // 6. 24 x 2 varint frequency tables
        for c in 0..N_CDFS {
            for p in 0..2 {
                for s in 0..NUM_SYMS {
                    let f = all_freqs[c][p][s];
                    if f < 128 { blob.push(f as u8); }
                    else { blob.push(0x80 | ((f >> 8) as u8)); blob.push((f & 0xff) as u8); }
                }
            }
        }
        // 7. Range-coded stream
        let mut rc = RangeEnc::new(840_000);
        for j in 0..COLS {
            let cc = col_cluster[j] as usize;
            let mut state = 0usize;
            for r in 0..ROWS {
                let p = state & 1;
                let rb = row_band[r] as usize;
                let cid = ctx_map[cc][rb] as usize;
                let q = q_col[j * ROWS + r];
                let k = (q - (p as i32)) >> 1;
                let zz = zigzag_u32(k) as usize;
                if zz < ESC_SYM {
                    rc.enc_cdf(&all_cdfs[cid][p], zz);
                } else {
                    rc.enc_cdf(&all_cdfs[cid][p], ESC_SYM);
                    rc.enc_escape_coord(k);
                }
                let b = (k & 1) as usize;
                state = next_state(state, b);
            }
        }
        blob.extend_from_slice(&rc.finish());
    }

    PackOut { blob, wp_bf16, e_a, e_b, esc_cnt, col_cluster, ctx_map, emp_bits }
}

fn run_ectcq256_cd(
    w: &[f64],
    w_col: &[f64],
    row_band: &[u8; ROWS],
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
    cd_passes: usize,
    preds: &TrellisPreds,
) -> PackOut {
    let mut w_work = w_col.to_vec();
    let mut q_col = vec![0i32; COLS * ROWS];
    let mut p_col = vec![0u8; COLS * ROWS];
    let mut wp_col = vec![0.0f64; COLS * ROWS];
    let mut col_scales = [0.0f64; COLS];
    for j in 0..COLS { col_scales[j] = alpha * base_cs[j]; }

    let mut cent = [0.0f64; N_CENT + 1];
    for m in 1..=N_CENT { cent[m] = m as f64; }

    let mut init_bits = [[12.0f64; NUM_SYMS]; 2];
    for p in 0..2 {
        let mut probs = [0.0f64; NUM_SYMS];
        let mut psum = 0.0;
        for sym in 0..ESC_SYM {
            let k = ((sym >> 1) as i32) ^ -((sym & 1) as i32);
            let q = ((k << 1) + (p as i32)) as f64;
            let pr = (-0.5 * (q / 2.6) * (q / 2.6)).exp();
            probs[sym] = pr;
            psum += pr;
        }
        probs[ESC_SYM] = psum * 1e-5;
        psum += probs[ESC_SYM];
        for sym in 0..NUM_SYMS { init_bits[p][sym] = -(probs[sym] / psum).log2(); }
    }
    let init_band_bits = [&init_bits; N_BANDS];

    let mut back = vec![0u8; ROWS * N_STATES];
    let mut bc_q = vec![[0i32; 4]; ROWS];
    let mut x_buf = vec![0.0f64; ROWS];
    let mut e_j = vec![0.0f64; ROWS];

    // 1. Initial LDLQ pass with 256-state Viterbi
    for j in (0..COLS).rev() {
        let s = col_scales[j];
        let inv_s = 1.0 / s;
        let wj_work = &w_work[j * ROWS..(j + 1) * ROWS];
        let wj_orig = &w_col[j * ROWS..(j + 1) * ROWS];
        for r in 0..ROWS { x_buf[r] = wj_work[r] * inv_s; }
        let qj = &mut q_col[j * ROWS..(j + 1) * ROWS];
        let pj = &mut p_col[j * ROWS..(j + 1) * ROWS];
        viterbi_col(&x_buf, row_band, lam_init, &init_band_bits, &cent, preds, &mut back, &mut bc_q, qj, pj);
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

    // 2. Multi-pass Exact 256-state Viterbi RD-CD with 2D (col_cluster, row_band) bit costs!
    if cd_passes > 0 {
        let init_pack = pack_and_score(&q_col, &p_col, &col_scales, &cent, row_band, w, s_a, s_b, den_a, den_b, false);
        let mut col_cluster = init_pack.col_cluster;
        let mut ctx_map = init_pack.ctx_map;
        let mut emp_bits = init_pack.emp_bits;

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
            // After pass 1, fit exact 15-entry Set-A optimal centroids & refresh wp_col + gradient!
            if pass == cd_passes - 1 && cd_passes >= 2 {
                cent = solve_optimal_centroids_set_a(&q_col, &col_scales, w, s_a);
                for j in 0..COLS {
                    let s = col_scales[j];
                    for r in 0..ROWS { wp_col[j * ROWS + r] = q_recon_f64(q_col[j * ROWS + r], &cent) * s; }
                }
                build_grad(&wp_col, &mut g_col);
            }

            let mut changed_cols = 0usize;
            for j in 0..COLS {
                let s = col_scales[j];
                let inv_s = 1.0 / s;
                let hjj = hd_mat[j * COLS + j];
                let inv_hjj = 1.0 / hjj;
                let lam_j = lam_glob / (hjj * s * s);
                let cc = col_cluster[j] as usize;
                let band_bits: [&[[f64; NUM_SYMS]; 2]; N_BANDS] = [
                    &emp_bits[ctx_map[cc][0] as usize],
                    &emp_bits[ctx_map[cc][1] as usize],
                    &emp_bits[ctx_map[cc][2] as usize],
                    &emp_bits[ctx_map[cc][3] as usize],
                ];

                let mut old_obj = 0.0f64;
                for r in 0..ROWS {
                    let tgt = wp_col[j * ROWS + r] - g_col[j * ROWS + r] * inv_hjj;
                    let xr = tgt * inv_s;
                    x_buf[r] = xr;
                    let oq = q_col[j * ROWS + r];
                    let op = p_col[j * ROWS + r] as usize;
                    let ok = (oq - (op as i32)) >> 1;
                    let d = xr - q_recon_f64(oq, &cent);
                    let rb = row_band[r] as usize;
                    old_obj += d * d + lam_j * rate_of_k(ok, &band_bits[rb][op]);
                }

                let new_obj = viterbi_col(&x_buf, row_band, lam_j, &band_bits, &cent, preds, &mut back, &mut bc_q, &mut new_q, &mut new_p);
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
                        changed_cols += 1;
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
            if pass + 1 < cd_passes && changed_cols > 0 {
                let p2 = pack_and_score(&q_col, &p_col, &col_scales, &cent, row_band, w, s_a, s_b, den_a, den_b, false);
                col_cluster = p2.col_cluster;
                ctx_map = p2.ctx_map;
                emp_bits = p2.emp_bits;
            }
        }
    }

    // 3. Final exact 15-entry Set-A optimal centroids solve (subsumes global Wiener scale!)
    cent = solve_optimal_centroids_set_a(&q_col, &col_scales, w, s_a);

    pack_and_score(&q_col, &p_col, &col_scales, &cent, row_band, w, s_a, s_b, den_a, den_b, true)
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

    // Compute 4 true bit-energy row bands strictly from Set A Cholesky D: sum_j D_j * W[r, j]^2!
    let (_, d_ref, _) = cholesky_ldl(&s_a, 0.05);
    let mut row_bit_e: Vec<(f64, usize)> = (0..ROWS).map(|r| {
        let wr = &w[r * COLS..(r + 1) * COLS];
        let e: f64 = (0..COLS).map(|j| d_ref[j] * wr[j] * wr[j]).sum();
        (e, r)
    }).collect();
    row_bit_e.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut row_band = [0u8; ROWS];
    for (rank, &(_, r)) in row_bit_e.iter().enumerate() {
        row_band[r] = ((rank * N_BANDS) / ROWS) as u8;
    }
    println!("Loaded & banded 4 true bit-energy bands in {:.2}s (256-state ECTCQ)", t0.elapsed().as_secs_f64());

    // Focused 4-config sweep (Set-A-only weights/bands/centroids/CD; alpha & hyperparams selected by Set-B error)
    let configs: &[(f64, f64, f64, usize)] = &[
        (0.04, 0.32, 0.32, 3),
        (0.05, 0.30, 0.30, 3),
        (0.05, 0.36, 0.36, 3),
        (0.05, 0.42, 0.42, 3),
    ];

    let mut best_blob: Option<Vec<u8>> = None;
    let mut best_wp: Option<Vec<u16>> = None;
    let mut best_size = usize::MAX;
    let mut best_desc = String::new();

    for &(damp, lam_init, lam_cd, cd_passes) in configs {
        let tc = Instant::now();
        let (l_mat, d_vec, hd_mat) = cholesky_ldl(&s_a, damp);
        let mut base_cs: Vec<f64> = d_vec.iter().map(|&d| 1.0 / d.sqrt()).collect();
        let mut sorted = base_cs.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let med = sorted[COLS / 2];
        for v in &mut base_cs { *v /= med; }

        let mut alpha = 0.0124;
        let r0 = run_ectcq256_cd(
            &w, &w_col, &row_band, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
            alpha, lam_init, 0.0, 0, &preds,
        );
        alpha *= (0.02115 / r0.e_a.max(r0.e_b)).sqrt();

        let mut res = run_ectcq256_cd(
            &w, &w_col, &row_band, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
            alpha, lam_init, lam_cd, cd_passes, &preds,
        );
        let em = res.e_a.max(res.e_b);
        if em > 0.02097 || em < 0.02082 {
            alpha *= (0.02095 / em).sqrt();
            res = run_ectcq256_cd(
                &w, &w_col, &row_band, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
                alpha, lam_init, lam_cd, cd_passes, &preds,
            );
        }
        if res.e_a.max(res.e_b) > 0.02099 {
            alpha *= (0.02092 / res.e_a.max(res.e_b)).sqrt();
            res = run_ectcq256_cd(
                &w, &w_col, &row_band, &s_a, &s_b, den_a, den_b, &l_mat, &hd_mat, &base_cs,
                alpha, lam_init, lam_cd, cd_passes, &preds,
            );
        }
        let ok = res.e_a <= 0.02099 && res.e_b <= 0.02099;
        println!(
            "[R5-TCQ256 d={:.2} cd={} l={:.2} a={:.5}] blob={:7} B | eA={:.6} eB={:.6} | esc={:4} ({:.1}s) {}",
            damp, cd_passes, lam_cd, alpha, res.blob.len(), res.e_a, res.e_b,
            res.esc_cnt, tc.elapsed().as_secs_f64(),
            if ok { "OK" } else { "OVER" }
        );
        if ok && res.blob.len() < best_size {
            best_size = res.blob.len();
            best_blob = Some(res.blob);
            best_wp = Some(res.wp_bf16);
            best_desc = format!("d={} cd={} l={} a={:.5} eA={:.6} eB={:.6}", damp, cd_passes, lam_cd, alpha, res.e_a, res.e_b);
        }
    }

    let blob = best_blob.expect("no valid solution");
    let expected_wp = best_wp.unwrap();
    let mut decoded_wp = vec![0u16; ROWS * COLS];
    let td = Instant::now();
    decode_blob(&blob, &mut decoded_wp);
    let mismatches = decoded_wp.iter().zip(expected_wp.iter()).filter(|(a, b)| a != b).count();
    assert_eq!(mismatches, 0, "DECODE MISMATCH: {}", mismatches);
    println!("\nSELF-CHECK PASSED (0 mismatches, native decode {:.1} ms)! BEST: {} B ({})",
        td.elapsed().as_secs_f64() * 1000.0, blob.len(), best_desc);
    let mut f = File::create(out_blob).unwrap();
    f.write_all(&blob).unwrap();
    println!("Wrote {} in {:.1}s total.", out_blob, t0.elapsed().as_secs_f64());
}
