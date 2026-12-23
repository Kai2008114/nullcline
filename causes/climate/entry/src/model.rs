// Shared by the decoder and the encoder, so that both make the same predictions.
//
// It goes month by month over all stations. A station is predicted from its neighbours in the
// same month: first with weights that follow from a map on which stations with similar
// weather are close (3 coordinates each, sent in the blob), then with corrections of those
// weights learned for each station. The error's size is estimated too, and four such
// predictions are mixed bit by bit.
//
// Floats use only + - * / and sqrt in a fixed order, so every platform gets the same bits.
use core::ops::{Index, IndexMut};

pub const LINE: usize = 125;
pub const N: usize = 1218; // stations
pub const Y0: usize = 1871;
pub const YEARS: usize = 156;
pub const Q: usize = 8; // a station's parameters: seasonal curve (5), place on the map (3)
pub const STEP: [f32; 2] = [14.0, 0.024]; // of the curve, in hundredths of a degree, and the map
pub const FLAG: [&[u8]; 3] = [b" Iabcdefghi.CABFGEH", b" SOL", b"1 3405G86B7"];
const MISSING: i32 = -9999;

const F: usize = 12; // room for the 9 inputs of a station's regression
const E: usize = 4; // predictions to mix
const M: usize = 32; // neighbours, a multiple of 4
const I: usize = 16; // inputs of a mixer, unused ones are 0
const SLOTS: usize = 1 << 18;
const VALUE_SETS: usize = 1280;

pub trait Coder {
    /// `p` is the probability of a 1, in 1/65536. Decoding ignores `bit`.
    fn code(&mut self, bit: u32, p: u32) -> u32;
    fn cat(&mut self, _: usize) {}
}

/// An array without bounds checks in the small decoder; the encoder keeps them.
#[derive(Clone, Copy)]
pub struct A<T, const L: usize>(pub [T; L]);
impl<T, const L: usize> Index<usize> for A<T, L> {
    type Output = T;
    #[inline(always)]
    fn index(&self, i: usize) -> &T {
        #[cfg(target_arch = "wasm32")]
        return unsafe { self.0.get_unchecked(i) };
        #[cfg(not(target_arch = "wasm32"))]
        &self.0[i]
    }
}
impl<T, const L: usize> IndexMut<usize> for A<T, L> {
    #[inline(always)]
    fn index_mut(&mut self, i: usize) -> &mut T {
        #[cfg(target_arch = "wasm32")]
        return unsafe { self.0.get_unchecked_mut(i) };
        #[cfg(not(target_arch = "wasm32"))]
        &mut self.0[i]
    }
}
type V<const L: usize> = A<f32, L>;
fn zero<const L: usize>() -> V<L> {
    A([0.0; L])
}

fn exp(x: f64) -> f64 {
    let x = if x > 700.0 { 700.0 } else if x < -700.0 { -700.0 } else { x };
    let k = x * 1.4426950408889634;
    let n = (if k < 0.0 { k - 0.5 } else { k + 0.5 }) as i32;
    let r = x - n as f64 * 0.6931471805599453;
    let mut y = 1.0 / 5040.0;
    for k in [1.0 / 720.0, 1.0 / 120.0, 1.0 / 24.0, 1.0 / 6.0, 0.5, 1.0, 1.0] {
        y = y * r + k;
    }
    y * f64::from_bits(((n + 1023) as u64) << 52)
}
fn ln(x: f64) -> f64 {
    let b = x.to_bits();
    let e = (b >> 52) as i32 - 1023;
    let m = f64::from_bits(b & ((1 << 52) - 1) | 1023 << 52);
    let s = (m - 1.0) / (m + 1.0);
    let q = s * s;
    let mut y = 1.0 / 13.0;
    for k in [1.0 / 11.0, 1.0 / 9.0, 1.0 / 7.0, 0.2, 1.0 / 3.0, 1.0] {
        y = y * q + k;
    }
    2.0 * s * y + e as f64 * 0.6931471805599453
}
#[cfg(target_arch = "wasm32")]
fn sqrt(x: f32) -> f32 {
    use core::arch::wasm32::*;
    f32x4_extract_lane::<0>(f32x4_sqrt(f32x4_splat(x)))
}
#[cfg(not(target_arch = "wasm32"))]
fn sqrt(x: f32) -> f32 {
    x.sqrt()
}
fn squash(x: f32) -> f32 {
    (1.0 / (1.0 + exp(-x as f64))) as f32
}
fn stretch(p: f32) -> f32 {
    let p = clamp(p, 0.0001, 0.9999) as f64;
    ln(p / (1.0 - p)) as f32
}
fn clamp(x: f32, a: f32, b: f32) -> f32 {
    if x < a { a } else if x > b { b } else { x }
}

// Both work in fours, so they may touch up to 3 more elements than n: all rows have room.
#[inline(never)]
fn dot(a: &f32, b: &f32, n: usize) -> f32 {
    let (a, b) = (a as *const f32, b as *const f32);
    #[cfg(target_arch = "wasm32")]
    unsafe {
        use core::arch::wasm32::*;
        let mut s = f32x4_splat(0.0);
        let mut i = 0;
        while i < n {
            s = f32x4_add(s, f32x4_mul(v128_load(a.add(i) as *const v128), v128_load(b.add(i) as *const v128)));
            i += 4;
        }
        (f32x4_extract_lane::<0>(s) + f32x4_extract_lane::<1>(s)) + (f32x4_extract_lane::<2>(s) + f32x4_extract_lane::<3>(s))
    }
    #[cfg(not(target_arch = "wasm32"))]
    unsafe {
        let mut s = [0f32; 4];
        let mut i = 0;
        while i < n {
            for k in 0..4 {
                s[k] += *a.add(i + k) * *b.add(i + k);
            }
            i += 4;
        }
        (s[0] + s[1]) + (s[2] + s[3])
    }
}
// y = c y + k x
#[inline(never)]
fn blend(y: &mut f32, c: f32, k: f32, x: &f32, n: usize) {
    let (y, x) = (y as *mut f32, x as *const f32);
    let mut i = 0;
    while i < n {
        #[cfg(target_arch = "wasm32")]
        unsafe {
            use core::arch::wasm32::*;
            let v = f32x4_add(f32x4_mul(v128_load(y.add(i) as *const v128), f32x4_splat(c)), f32x4_mul(v128_load(x.add(i) as *const v128), f32x4_splat(k)));
            v128_store(y.add(i) as *mut v128, v);
        }
        #[cfg(not(target_arch = "wasm32"))]
        for j in i..i + 4 {
            unsafe { *y.add(j) = *y.add(j) * c + *x.add(j) * k };
        }
        i += 4;
    }
}

// One step of recursive least squares: weights w, inverse covariance p.
#[inline(never)]
fn learn(w: &mut f32, p: &mut f32, x: &f32, n: usize, err: f32, keep: f32) {
    let mut px = zero::<M>();
    let p = p as *mut f32;
    let row = |a: usize| unsafe { &mut *p.add(a * n) };
    let at = |a: usize| unsafe { *(x as *const f32).add(a) };
    for a in 0..n {
        blend(&mut px[0], 1.0, at(a), row(a), n);
    }
    let den = keep + dot(&px[0], x, n);
    if den < 0.5 {
        return;
    }
    blend(w, 1.0, err / den, &px[0], n);
    for a in 0..n {
        blend(row(a), 1.0 / keep, -px[a] / den / keep, &px[0], n);
    }
    for a in 0..n {
        // Without news an entry would grow for ever.
        if unsafe { *p.add(a * n + a) } > 1.0 {
            for b in 0..n {
                unsafe {
                    *p.add(a * n + b) *= 0.9;
                    *p.add(b * n + a) *= 0.9;
                }
            }
        }
    }
}

// Corrections of the map's weights, one per neighbour.
#[derive(Clone, Copy)]
struct Fix {
    w: V<M>,
    p: A<V<M>, M>,
}
const FIX: [(f32, f32); 2] = [(0.01, 0.999), (0.2, 0.991)]; // freedom, memory

#[derive(Clone, Copy)]
struct Station {
    clim: V<12>,
    seen: V<12>,
    seas: V<12>,
    last: V<12>, // error of the same month a year ago
    total: f32,
    size: [f32; 2], // sum of squared anomalies, their number
    zprev: f32,
    r: V<4>, // the last error and two running means
    w: V<F>,
    p: A<V<F>, F>,
    var: A<V<2>, E>,
    // neighbours on the map, nearest first
    nb: A<u16, M>,
    nbs: usize,
    near: A<V<M>, M>, // their correlations
    own: V<M>,
    // the weights for the neighbours that were known last time
    known: u32,
    kw: V<M>,
    kv: f32,
    fix: A<Fix, 2>,
    // gaps and flags
    started: u32,
    row: bool,
    miss: u32,
    miss12: A<u32, 12>,
    run: u32,
    f: A<A<u32, 3>, 2>,
    f12: A<A<u32, 3>, 12>,
    hist: A<u32, 3>,
    rate: V<3>,
    odd: A<u32, 3>,
}

/// All zeros is a valid start: `run` fills in the rest.
pub struct World {
    pub id: A<u32, N>,
    pub par: A<A<i32, Q>, N>,
    pub row: A<A<bool, N>, YEARS>,
    pub val: A<A<i16, N>, { YEARS * 12 }>,
    pub flag: A<A<A<u8, 3>, N>, { YEARS * 12 }>,
    st: A<Station, N>,
    slot: A<V<2>, SLOTS>, // probability of a 1, times seen
    mix: A<V<I>, { VALUE_SETS + 355 }>,
    set: usize,
    z: V<N>,
    ok: A<bool, N>,
    dev: V<N>, // squared error of this month, 1 is usual
    lat: A<V<25>, 3>, // how common each hundredth is, modulo 25
    sd: V<12>,
    fm: V<12>,           // error variance by month
    ff: A<V<32>, 3>, // and by flag
}

const CIRCLE: [(f32, f32); 12] = [
    (0.9659258, 0.2588190), (0.7071068, 0.7071068), (0.2588190, 0.9659258), (-0.2588190, 0.9659258),
    (-0.7071068, 0.7071068), (-0.9659258, 0.2588190), (-0.9659258, -0.2588190), (-0.7071068, -0.7071068),
    (-0.2588190, -0.9659258), (0.2588190, -0.9659258), (0.7071068, -0.7071068), (0.9659258, -0.2588190),
];

// Squared distance on the map, in steps.
fn apart(a: &A<i32, Q>, b: &A<i32, Q>) -> i32 {
    let mut q = 0;
    for k in 5..Q {
        q += (a[k] - b[k]) * (a[k] - b[k]);
    }
    q
}
fn correlation(q: i32) -> f32 {
    0.98269 * exp(-exp(ln(q as f64 * (STEP[1] * STEP[1]) as f64 + 1e-9) * 0.695)) as f32
}

impl World {
    // Logistic mixing with two weight sets, whose outputs are averaged.
    #[inline(never)]
    fn mixed(&mut self, c: &mut impl Coder, x: &V<I>, sets: [usize; 2], rate: f32, bit: u32) -> u32 {
        let [a, b] = sets.map(|s| clamp(dot(&self.mix[s][0], &x[0], I), -11.0, 11.0));
        let q = (squash((a + b) * 0.5) * 65536.0) as i32;
        let bit = c.code(bit, if q < 1 { 1 } else if q > 65535 { 65535 } else { q } as u32);
        for (s, d) in [(sets[0], a), (sets[1], b)] {
            blend(&mut self.mix[s][0], 1.0, (bit as f32 - squash(d)) * rate, &x[0], I);
        }
        bit
    }

    // A bit of a flag or a parameter, from the statistics of six contexts.
    #[inline(never)]
    fn bit(&mut self, c: &mut impl Coder, ctx: &A<u32, 6>, node: u32, set: usize, bit: u32) -> u32 {
        let mut x = zero::<I>();
        let mut h = A([0usize; 6]);
        for k in 0..6 {
            let u = (ctx[k].wrapping_mul(0x9E3779B1) ^ node.wrapping_mul(0x85EBCA6B) ^ (k as u32 + 1).wrapping_mul(0xC2B2AE35)).wrapping_mul(0x2545F491);
            h[k] = ((u ^ u >> 15).wrapping_mul(0x9E3779B1) >> 14) as usize;
            let [p, n] = self.slot[h[k]].0;
            x[2 * k] = stretch(p + 0.5);
            x[2 * k + 1] = p * 4.0 * n / (n + 4.0);
        }
        x[12] = 0.3;
        let bit = self.mixed(c, &x, [set, self.set], 0.004, bit);
        for k in 0..6 {
            let [p, n] = &mut self.slot[h[k]].0;
            *p += (bit as f32 - 0.5 - *p) / (*n + 1.6);
            if *n < 400.0 {
                *n += 1.0;
            }
        }
        bit
    }
    fn symbol(&mut self, c: &mut impl Coder, ctx: &A<u32, 6>, kind: u32, bits: u32, v: u32) -> u32 {
        let mut x = 1;
        for i in (0..bits).rev() {
            x = x << 1 | self.bit(c, ctx, kind << 8 | x, (kind * 64 + x) as usize & 1023, v >> i & 1);
        }
        x - (1 << bits)
    }
    // The number of digits, then the digits.
    fn number(&mut self, c: &mut impl Coder, kind: u32, v: u32) -> u32 {
        let len = self.symbol(c, &A([kind; 6]), 8, 5, 32 - v.leading_zeros());
        let mut x = 0;
        for b in (0..len).rev() {
            let ctx = kind << 12 | if b + 2 >= len { len << 4 | b << 9 | x & 3 } else { b };
            x = x << 1 | self.bit(c, &A([ctx; 6]), 5000, 0, v >> b & 1);
        }
        x
    }

    fn stations(&mut self, c: &mut impl Coder) {
        for i in 0..N {
            let before = if i > 0 { self.id[i - 1] } else { 0 };
            self.id[i] = before + self.number(c, 9, self.id[i].wrapping_sub(before));
            // The place on the map first, then the seasonal curve as a difference from the
            // average of the nearest stations before it.
            let mut best = A([(i32::MAX, 0usize); 4]);
            for n in 0..Q {
                let k = (n + 5) % Q;
                if n == Q - 5 {
                    for j in 0..i {
                        insert(&mut best, 4, (apart(&self.par[i], &self.par[j]), j));
                    }
                }
                let mut guess = 0;
                if i >= 4 {
                    guess = self.par[i - 1][k];
                    if n >= Q - 5 {
                        guess = 0;
                        for b in 0..4 {
                            guess += self.par[best[b].1][k];
                        }
                        guess >>= 2;
                    }
                }
                let v = self.par[i][k] - guess;
                let x = self.number(c, k as u32, (v << 1 ^ v >> 31) as u32);
                self.par[i][k] = guess + ((x >> 1) as i32 ^ -((x & 1) as i32));
            }
            let q = &mut self.st[i];
            for m in 0..12 {
                let (a, b) = CIRCLE[m];
                let wave = [1.0, a, b, a * a - b * b, 2.0 * a * b];
                for k in 0..5 {
                    q.clim[m] += wave[k] * STEP[0] * self.par[i][k] as f32;
                }
            }
            q.size = [10.0; 2];
            q.w[0] = 1.0;
            for k in 0..F {
                q.p[k][k] = 0.05;
            }
            q.var = A([A([0.3; 2]); E]);
        }
    }

    fn neighbours(&mut self) {
        for i in 0..N {
            if !self.st[i].row {
                continue;
            }
            let mut best = A([(i32::MAX, 0usize); M]);
            let mut n = 0;
            for j in 0..i {
                if self.st[j].row {
                    insert(&mut best, M, (apart(&self.par[i], &self.par[j]), j));
                    n += 1;
                }
            }
            let q = &mut self.st[i];
            let n = if n < M { n } else { M };
            let mut same = q.nbs == n;
            let mut from = A([M; M]);
            for a in 0..n {
                same &= q.nb[a] == best[a].1 as u16;
                for b in 0..q.nbs {
                    if q.nb[b] == best[a].1 as u16 {
                        from[a] = b;
                    }
                }
            }
            if same {
                continue;
            }
            // The learned corrections move with their neighbours.
            for k in 0..2 {
                let old = q.fix[k];
                for a in 0..M {
                    let f = from[a];
                    q.fix[k].w[a] = if f < M { old.w[f] } else { 0.0 };
                    for b in 0..M {
                        let g = from[b];
                        q.fix[k].p[a][b] = if f < M && g < M { old.p[f][g] } else if a == b { FIX[k].0 } else { 0.0 };
                    }
                }
            }
            q.nbs = n;
            q.known = 0;
            q.kw = zero();
            for a in 0..n {
                q.nb[a] = best[a].1 as u16;
                q.own[a] = correlation(best[a].0);
                for b in 0..a {
                    q.near[a][b] = correlation(apart(&self.par[best[a].1], &self.par[best[b].1]));
                }
                q.near[a][a] = 1.15; // with what is the station's alone
            }
        }
    }

    fn value(&mut self, c: &mut impl Coder, i: usize, m: usize, f: &A<u32, 3>, v: i32) -> i32 {
        let q = &mut self.st[i];
        let size = sqrt(q.size[0] / q.size[1]);
        let mut known = 0;
        let mut near = zero::<M>();
        // How wrong the neighbours' predictions were this month tells how wrong this may be.
        let (mut vol, mut seen) = (3.0, 3.0);
        for k in 0..q.nbs {
            let j = q.nb[k] as usize;
            if self.ok[j] {
                known |= 1 << k;
                near[k] = self.z[j] * size;
                let w = 1.0 / (k as f32 + 2.0);
                vol += w * self.dev[j];
                seen += w;
            }
        }
        if known != q.known || known == 0 {
            q.known = known;
            q.solve();
        }
        let g0 = dot(&q.kw[0], &near[0], M);
        for k in 0..q.nbs {
            if known >> k & 1 == 0 {
                near[k] = g0;
            }
        }
        // The map treats all stations alike; add what is special about this one.
        let [g, gb] = q.fix.0.map(|x| g0 + dot(&x.w[0], &near[0], M));
        let x: V<F> = A([g, q.r[0], q.r[1], q.r[2], q.last[m], q.seas[m], 0.1, q.zprev, g - g0, 0.0, 0.0, 0.0]);
        let h = dot(&q.w[0], &x[0], F);
        let own = dot(&q.w[1], &x[1], 4) + q.w[5] * x[5] + q.w[6] * x[6];
        let zs = A([g + q.r[1], h, h + (gb - g) * 0.9, 0.3 * q.zprev]);

        let (sd, clim) = (self.sd[m], q.clim[m]);
        let kv = q.kv * size * size;
        let flags = self.ff[0][f[0] as usize] * self.ff[1][f[1] as usize] * self.ff[2][f[2] as usize];
        let calm = vol / seen;
        let (mut mu, mut sc, mut unit) = (zero::<E>(), zero::<E>(), zero::<E>());
        for e in 0..E {
            unit[e] = sqrt(if e == 3 { flags * calm } else { kv * self.fm[m] * flags * if e == 2 { 1.0 } else { calm } });
            mu[e] = clim + zs[e] * sd;
            sc[e] = clamp(sqrt(q.var[e][(e == 1) as usize]) * unit[e] * sd * 0.5513, 3.0, 1e4);
        }
        let set = if q.total < 12.0 { 0 } else if q.total < 60.0 { 1 } else { 2 } + if m < 3 || m > 9 { 3 } else { 0 };
        let v = self.logistic(c, &mu, &sc, f[2] == 1, set, v);

        let q = &mut self.st[i];
        let z = (v as f32 - clim) / sd;
        for e in 0..E {
            let err = (z - zs[e]) / unit[e];
            for k in 0..2 {
                let r = clamp(1.0 / (q.total + 3.0), 0.025 + 0.06 * k as f32, 1.0);
                let x = &mut q.var[e][k];
                *x += (clamp(err * err, 0.0, *x * 16.0) - *x) * r;
            }
        }
        let err = z - h;
        let e2 = err * err / (q.var[1][0] * kv * self.fm[m] * flags);
        self.dev[i] = clamp(e2, 0.0, 6.0);
        if q.total > 24.0 {
            let e2 = clamp(e2 / calm, 0.0, 20.0) - 1.0;
            self.fm[m] *= 1.0 + e2 * 0.0008;
            for k in 0..3 {
                let x = &mut self.ff[k][f[k] as usize];
                *x = clamp(*x * (1.0 + e2 * 0.0015), 0.2, 50.0);
            }
        }
        learn(&mut q.w[0], &mut q.p[0][0], &x[0], F, clamp(err, -1.5, 1.5), 0.997);
        for (k, g) in [g, gb].into_iter().enumerate() {
            let fix = &mut q.fix[k];
            learn(&mut fix.w[0], &mut fix.p[0][0], &near[0], M, clamp(z - g - own, -0.4, 0.4), FIX[k].1);
        }
        let r = z - g;
        q.r[0] = r;
        q.r[1] += (r - q.r[1]) * 0.35;
        q.r[2] += (r - q.r[2]) * 0.06;
        q.last[m] = r;
        q.zprev = z;
        q.seen[m] += 1.0;
        q.seas[m] += (r - q.seas[m]) / (clamp(q.seen[m], 0.0, 12.0) + 1.0);
        q.total += 1.0;
        // Others see it without what is usual for this station alone.
        let clean = clamp(z - 0.5 * clamp(own, -1.5, 1.5), -6.0, 6.0);
        self.z[i] = clean / size;
        q.size = [q.size[0] * 0.998 + clean * clean, q.size[1] * 0.998 + 1.0];
        self.ok[i] = true;
        v
    }

    // Codes v, given logistic distributions with means mu and scales sc.
    fn logistic(&mut self, c: &mut impl Coder, mu: &V<E>, sc: &V<E>, even: bool, set: usize, v: i32) -> i32 {
        // First which 25 hundredths, by halving the probability that is left.
        let (mut lo, mut hi) = (-400, 400);
        let (mut below, mut under) = (A([0f64; E]), A([1f64; E]));
        let (mut depth, mut path) = (0, 1);
        let part = v.div_euclid(25);
        while hi - lo > 1 {
            let f = (below[1] + under[1]) * 0.5;
            let m = if f > 1e-9 && f < 1.0 - 1e-9 { mu[1] as f64 + sc[1] as f64 * ln(f / (1.0 - f)) } else { (lo + hi) as f64 * 12.5 };
            let s = (m / 25.0 + 1000.5) as i32 - 1000;
            let s = if s <= lo { lo + 1 } else if s >= hi { hi - 1 } else { s };
            let mut at = A([0f64; E]);
            let mut x = zero::<I>();
            for e in 0..E {
                at[e] = 1.0 / (1.0 + exp(-((s as f32 * 25.0 - 0.5 - mu[e]) / sc[e]) as f64));
                let d = under[e] - below[e];
                x[e] = stretch(if d > 1e-12 { (under[e] - at[e]) / d } else { 0.5 } as f32);
            }
            x[E] = 0.3;
            let deep = if depth < 12 { depth } else { 12 };
            let sets = [if depth < 5 { path } else { 32 + deep }, 64 + set * 16 + deep];
            let bit = self.mixed(c, &x, sets.map(|x| x + VALUE_SETS), 0.002, (part >= s) as u32);
            if bit == 1 {
                lo = s;
                below = at;
            } else {
                hi = s;
                under = at;
            }
            path = path * 2 + bit as usize;
            depth += 1;
        }
        // Then where in them. Most values are multiples of 0.05 F, so in hundredths of a
        // degree Celsius some of the 25 are far more common than others.
        // Below zero they are other ones. Recent values, without a source, are spread evenly.
        let base = lo * 25;
        let cls = if even { 1 } else if lo < 0 { 2 } else { 0 };
        let mut sum = A([zero::<26>(); E]);
        for e in 0..E {
            for r in 0..25 {
                let d = ((base + r as i32) as f32 - mu[e]) / sc[e];
                let t = exp(if d < 0.0 { d } else { -d } as f64) as f32;
                sum[e][r + 1] = sum[e][r] + (t / ((1.0 + t) * (1.0 + t)) + 1e-9) * self.lat[cls][r];
            }
        }
        let (mut a, mut b) = (0, 25);
        while b - a > 1 {
            let s = (a + b) / 2;
            let mut x = zero::<I>();
            for e in 0..E {
                x[e] = stretch((sum[e][b] - sum[e][s]) / (sum[e][b] - sum[e][a]));
            }
            x[E] = 0.3;
            let sets = [VALUE_SETS + 256 + cls * 32 + s, VALUE_SETS + 352 + cls];
            if self.mixed(c, &x, sets, 0.002, (v >= base + s as i32) as u32) == 1 { a = s } else { b = s }
        }
        self.lat[cls][a] += 1.0;
        base + a as i32
    }

    pub fn run(&mut self, c: &mut impl Coder) {
        self.set = 1023;
        for s in 0..VALUE_SETS + 355 {
            self.mix[s] = A([0.25; I]);
        }
        self.lat = A([A([2.0; 25]); 3]);
        self.sd = A([295.0, 277.0, 238.0, 174.0, 166.0, 151.0, 134.0, 137.0, 158.0, 173.0, 196.0, 245.0]);
        self.fm = A([1.0; 12]);
        self.ff = A([A([1.0; 32]); 3]);
        c.cat(0);
        self.stations(c);
        for t in 0..YEARS * 12 {
            let (y, m) = (t / 12, t % 12);
            let year = y as u32;
            if m == 0 {
                c.cat(1);
                let mut near = 0;
                for i in 0..N {
                    let was = self.st[i].started * 2 + self.st[i].row as u32;
                    let ctx = A([was, was << 8 | year, was << 4 | near & 15, 1, 1, 1]);
                    let b = self.bit(c, &ctx, 2000, 1 + (was & 1) as usize, self.row[y][i] as u32);
                    self.row[y][i] = b == 1;
                    self.st[i].row = b == 1;
                    self.st[i].started |= b;
                    near = near << 1 | b;
                }
                c.cat(100 + y);
                self.neighbours();
            }
            let mut moved = A([0u32; 3]);
            for i in 0..N {
                self.ok[i] = false;
                if self.st[i].row {
                    self.cell(c, i, t, m, year, &mut moved);
                }
            }
            let (mut sum, mut have) = (0f32, 0f32);
            for i in 0..N {
                if self.ok[i] {
                    let q = &self.st[i];
                    let a = clamp(self.z[i] * self.z[i] * q.size[0] / q.size[1], 0.0, 16.0);
                    sum += a;
                    have += 1.0;
                }
            }
            if have > 20.0 {
                self.sd[m] *= 0.9 + 0.1 * sqrt(sum / have);
            }
        }
    }

    fn cell(&mut self, c: &mut impl Coder, i: usize, t: usize, m: usize, year: u32, moved: &mut A<u32, 3>) {
        let who = i as u32;
        c.cat(2);
        let q = self.st[i].gaps(m);
        let run = if q.run < 40 { q.run } else { 40 };
        let few = q.miss & 3;
        let ctx = A([q.miss & 0xfff, run << 8 | m as u32, few << 4 | q.miss12 & 7 | q.some << 6, year << 2 | few, who << 2 | few,
            q.source << 8 | (q.hist & 31) << 3 | q.miss & 7]);
        let miss = self.bit(c, &ctx, 3000, 4 + few as usize, (self.val[t][i] as i32 == MISSING) as u32);
        let q = &mut self.st[i];
        q.run = if miss == q.miss & 1 { q.run + 1 } else { 0 };
        q.miss = q.miss << 1 | miss;
        q.miss12[m] = q.miss12[m] << 1 | miss;
        let gap = miss as usize;
        // Source first: it says a lot about the other two. For each, whether it is the usual
        // one, and only if not, which.
        let p = q.f[gap];
        let mut f = A([0u32; 3]);
        for n in 0..3 {
            let k = [2, 0, 1][n];
            c.cat(3 + k + gap * 3);
            let kind = n as u32 + 3 * miss;
            let usual = if k == 2 { p[2] } else { 0 };
            let v = self.flag[t][i][k] as u32;
            let base = kind << 28 | f[2] << 24 | f[0] << 19;
            let q = &self.st[i];
            let (h, old, odd, gaps) = (q.hist[n], q.f12[m][k], q.odd[n], q.miss >> 1 & 7);
            let rate = clamp(q.rate[n] * 40.0, 0.0, 15.0) as u32;
            let ctx = A([base | h & 0x3ff, base | (old != usual) as u32 | (h & 7) << 1 | 1 << 14 | rate << 4, base | 2 << 14 | year,
                base | 3 << 14 | moved[n] & 0xff, base ^ who << 5 ^ 4 << 14, base | 5 << 14 | rate << 6 | gaps << 3 | (h & 7)]);
            self.set = 1024 + (kind * 16 + rate) as usize;
            let other = 1 - self.bit(c, &ctx, 4000 + kind, (8 + kind * 8 + (h & 7)) as usize, (v == usual) as u32);
            self.set = 1023;
            f[k] = usual;
            if other == 1 {
                let ctx = A([base, base | p[k], base | old | 1 << 14, base | 2 << 14 | year, base ^ who << 5 ^ 3 << 14, base | 4 << 14 | odd]);
                f[k] = self.symbol(c, &ctx, 1 + kind, [5, 2, 4][k], v);
            }
            let q = &mut self.st[i];
            q.hist[n] = h << 1 | other;
            q.rate[n] += (other as f32 - q.rate[n]) * 0.04;
            if other == 1 {
                q.odd[n] = odd << 5 & 0x3ff | f[k];
            }
            if miss == 0 {
                moved[n] = moved[n] << 1 | other;
            }
            self.flag[t][i][k] = f[k] as u8;
        }
        let q = &mut self.st[i];
        q.f[gap] = f;
        q.f12[m] = f;
        if miss == 1 {
            self.val[t][i] = MISSING as i16;
            q.r[0] *= 0.7;
            q.zprev *= 0.5;
            return;
        }
        c.cat(9);
        self.val[t][i] = self.value(c, i, m, &f, self.val[t][i] as i32) as i16;
    }

    /// The text of the whole target.
    pub fn print(&self, out: &mut [u8]) {
        let mut o = out.as_mut_ptr();
        let mut put = |b: u8| unsafe {
            *o = b;
            o = o.add(1);
        };
        for i in 0..N {
            for y in 0..YEARS {
                if !self.row[y][i] {
                    continue;
                }
                put(b'U');
                put(b'S');
                put(b'H');
                digits(&mut put, self.id[i] as i32, 8, b'0');
                put(b' ');
                digits(&mut put, (y + Y0) as i32, 4, b' ');
                for m in 0..12 {
                    let t = y * 12 + m;
                    digits(&mut put, self.val[t][i] as i32, 6, b' ');
                    for k in 0..3 {
                        put(unsafe { *FLAG[k].get_unchecked(self.flag[t][i][k] as usize) });
                    }
                }
                put(b'\n');
            }
        }
    }
}

fn digits(put: &mut impl FnMut(u8), v: i32, width: usize, pad: u8) {
    let mut s = A([pad; 8]);
    let mut a = v.unsigned_abs();
    let mut i = 8;
    while i == 8 || a > 0 {
        i -= 1;
        s[i] = b'0' + (a % 10) as u8;
        a /= 10;
    }
    if v < 0 {
        s[i - 1] = b'-';
    }
    for k in 8 - width..8 {
        put(s[k]);
    }
}

fn insert<const L: usize>(best: &mut A<(i32, usize), L>, n: usize, x: (i32, usize)) {
    let mut p = n;
    while p > 0 && best[p - 1].0 > x.0 {
        if p < n {
            best[p] = best[p - 1];
        }
        p -= 1;
    }
    if p < n {
        best[p] = x;
    }
}

struct Gaps {
    miss: u32,
    miss12: u32,
    run: u32,
    some: u32,
    source: u32,
    hist: u32,
}
impl Station {
    fn gaps(&self, m: usize) -> Gaps {
        Gaps { miss: self.miss, miss12: self.miss12[m], run: self.run, some: (self.total > 0.0) as u32, source: self.f[0][2], hist: self.hist[1] }
    }

    // The best weights for the known neighbours, by Cholesky's method.
    #[inline(never)]
    fn solve(&mut self) {
        let mut l = A([zero::<M>(); M]);
        let (mut y, mut inv) = (zero::<M>(), zero::<M>());
        self.kv = 1.08;
        for a in 0..self.nbs {
            if self.known >> a & 1 == 0 {
                continue; // its row and column stay 0
            }
            for b in 0..a {
                l[a][b] = (self.near[a][b] - dot(&l[a][0], &l[b][0], b)) * inv[b];
            }
            let d = self.near[a][a] - dot(&l[a][0], &l[a][0], a);
            inv[a] = 1.0 / sqrt(d);
            y[a] = (self.own[a] - dot(&l[a][0], &y[0], a)) * inv[a];
            self.kv -= y[a] * y[a];
        }
        for a in (0..self.nbs).rev() {
            let w = y[a] * inv[a];
            self.kw[a] = w;
            blend(&mut y[0], 1.0, -w, &l[a][0], a);
        }
    }
}
