//! Writes the blob: encode TARGET PARAMS BLOB
//! PARAMS comes from fit.py. BLOB "-" only prints the cost of each field.
use decoder::model::{Coder, World, FLAG, LINE, Q, STEP, Y0};

#[derive(Default)]
struct Encoder {
    lo: u32,
    hi: u32,
    out: Vec<u8>,
    bits: [f64; 10],
    field: usize,
}
impl Coder for Encoder {
    fn code(&mut self, bit: u32, p: u32) -> u32 {
        let q = p as f64 / 65536.0;
        self.bits[self.field] -= if bit == 1 { q.log2() } else { (1.0 - q).log2() };
        let mid = self.lo + ((self.hi - self.lo) as u64 * p as u64 >> 16) as u32;
        if bit == 1 {
            self.hi = mid;
        } else {
            self.lo = mid + 1;
        }
        while (self.lo ^ self.hi) >> 24 == 0 {
            self.out.push((self.hi >> 24) as u8);
            self.lo <<= 8;
            self.hi = self.hi << 8 | 255;
        }
        bit
    }
    fn cat(&mut self, k: usize) {
        if k < 100 {
            self.field = k;
            return;
        }
        // To look at the early years only.
        if std::env::var("LAST_YEAR").map_or(false, |v| k - 100 + Y0 > v.parse().unwrap()) {
            self.report();
            std::process::exit(0);
        }
    }
}
impl Encoder {
    fn report(&self) {
        let by = self.bits.map(|x| (x / 8.0) as u64);
        println!("{} = stations {} rows {} missing {} flags {:?} values {}", by.iter().sum::<u64>(), by[0], by[1], by[2], &by[3..9], by[9]);
    }
}

fn parse(data: &[u8], d: &mut World) {
    let num = |s: &[u8]| -> i32 { std::str::from_utf8(s).unwrap().trim().parse().unwrap() };
    let (mut i, mut last) = (usize::MAX, 0);
    for l in data.chunks(LINE) {
        let id = num(&l[5..11]) as u32;
        if id != last {
            i = i.wrapping_add(1);
            d.id[i] = id;
            last = id;
        }
        let y = num(&l[12..16]) as usize - Y0;
        d.row[y][i] = true;
        for m in 0..12 {
            let t = y * 12 + m;
            d.val[t][i] = num(&l[16 + 9 * m..][..6]) as i16;
            for k in 0..3 {
                d.flag[t][i][k] = FLAG[k].iter().position(|&x| x == l[22 + 9 * m + k]).unwrap() as u8;
            }
        }
    }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.len() != 4 {
        eprintln!("usage: encode TARGET PARAMS BLOB");
        std::process::exit(2);
    }
    let data = std::fs::read(&a[1]).unwrap();
    // World is plain numbers, for which zero is a valid value.
    let mut d = unsafe { Box::<World>::new_zeroed().assume_init() };
    parse(&data, &mut d);
    // The curve in hundredths of a degree, then the place on the map.
    for (i, b) in std::fs::read(&a[2]).unwrap().chunks(4 * Q).enumerate() {
        for k in 0..Q {
            let x = f32::from_le_bytes(b[4 * k..][..4].try_into().unwrap());
            d.par[i][k] = (x / STEP[(k >= 5) as usize]).round() as i32;
        }
    }
    let mut c = Encoder { hi: u32::MAX, ..Default::default() };
    d.run(&mut c);
    c.report();
    c.out.extend((c.lo + 1).to_be_bytes());
    while c.out.last() == Some(&0) {
        c.out.pop();
    }
    if a[3] != "-" {
        let mut o = vec![0u8; data.len()];
        d.print(&mut o);
        assert!(o == data, "the model does not hold the whole target");
        println!("{} bytes", c.out.len());
        std::fs::write(&a[3], c.out).unwrap();
    }
}
