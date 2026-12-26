use std::env;
use std::fs::{self, File};
use std::io::Write;
use std::time::Instant;

use decoder::codec::{run, DnaState, Range4, SCALE};

struct Enc {
    low: u64,
    range: u32,
    cache: u8,
    ff_num: u32,
    first: bool,
    out: Vec<u8>,
}

impl Enc {
    fn new(cap: usize) -> Self {
        Self { low: 0, range: u32::MAX, cache: 0, ff_num: 0, first: true, out: Vec::with_capacity(cap) }
    }
    #[inline(always)]
    fn shift_low(&mut self) {
        let hi = (self.low >> 32) as u32;
        if (self.low as u32) < 0xFF00_0000 || hi != 0 {
            if !self.first { self.out.push(self.cache.wrapping_add(hi as u8)); } else { self.first = false; }
            let fill = if hi != 0 { 0x00u8 } else { 0xFFu8 };
            for _ in 0..self.ff_num { self.out.push(fill); }
            self.ff_num = 0;
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        } else {
            self.ff_num += 1;
        }
        self.low = ((self.low as u32) << 8) as u64;
    }
    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 { self.shift_low(); }
        self.out
    }
}

impl Range4 for Enc {
    #[inline(always)]
    fn sym(&mut self, cdf: &[u32; 5], actual: usize) -> usize {
        let r = self.range >> 16;
        let cum = cdf[actual];
        let freq = cdf[actual + 1] - cum;
        self.low += (cum * r) as u64;
        self.range = if actual < 3 { freq * r } else { self.range - cum * r };
        while self.range < (1u32 << 24) {
            self.range <<= 8;
            self.shift_low();
        }
        actual
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let target_path = &args[1];
    let out_blob = &args[2];
    let limit: usize = args.get(3).map(|s| s.parse().unwrap()).unwrap_or(10_000_000);

    let full = fs::read(target_path).expect("read target.txt");
    let data = &full[..limit.min(full.len())];
    let mut st: Box<DnaState> = unsafe {
        let layout = std::alloc::Layout::new::<DnaState>();
        let ptr = std::alloc::alloc_zeroed(layout) as *mut DnaState;
        Box::from_raw(ptr)
    };

    let t0 = Instant::now();
    let mut enc = Enc::new(data.len() / 4);
    run(&mut st, &mut enc, data.len(), false, data, &mut []);
    let blob = enc.finish();
    let dt = t0.elapsed().as_secs_f64();
    let bpb = (blob.len() as f64) * 8.0 / (data.len() as f64);
    println!("[DNA R3] len={} -> blob={} B ({:.4} bpb) in {:.2}s (extrapolated 10M: {:.0} B)",
        data.len(), blob.len(), bpb, dt, (blob.len() as f64) * (10_000_000.0 / data.len() as f64));
    let _ = SCALE;
    File::create(out_blob).unwrap().write_all(&blob).unwrap();
}
