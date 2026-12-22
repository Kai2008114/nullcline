//! Writes the blob: encode TARGET BLOB
#[path = "../model.rs"]
mod model;

struct Encoder {
    low: u64,
    range: u32,
    cache: u8,
    pending: u64,
    out: Vec<u8>,
}

impl Encoder {
    fn shift(&mut self) {
        if self.low < 0xff00_0000 || self.low > 0xffff_ffff {
            let carry = (self.low >> 32) as u8;
            if self.pending > 0 {
                self.out.push(self.cache.wrapping_add(carry));
                for _ in 1..self.pending {
                    self.out.push(0xffu8.wrapping_add(carry));
                }
            }
            self.pending = 0;
            self.cache = (self.low >> 24) as u8;
        }
        self.pending += 1;
        self.low = (self.low & 0x00ff_ffff) << 8;
    }
}

impl model::Coder for Encoder {
    fn bit(&mut self, p: &mut u16, bit: u32) -> u32 {
        let bound = (self.range >> 16) * (*p as u32);
        if bit == 1 {
            self.range = bound;
            *p += (65535 - *p) >> 5;
        } else {
            self.low += bound as u64;
            self.range -= bound;
            *p -= *p >> 5;
        }
        while self.range < 1 << 24 {
            self.range <<= 8;
            self.shift();
        }
        bit
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 {
        eprintln!("usage: encode TARGET BLOB");
        std::process::exit(2);
    }
    let mut data = std::fs::read(&args[1]).unwrap();
    let mut probabilities = vec![1u16 << 15; std::mem::size_of::<model::Model>() / 2];
    let mut e = Encoder { low: 0, range: u32::MAX, cache: 0, pending: 1, out: Vec::new() };
    // A Model is only u16 values, so any contents of this buffer are a valid one.
    let m = unsafe { &mut *(probabilities.as_mut_ptr() as *mut model::Model) };
    model::run(m, &mut e, &mut data, false);
    for _ in 0..5 {
        e.shift();
    }
    // The decoder reads zeros past the end.
    while e.out.last() == Some(&0) {
        e.out.pop();
    }
    println!("{} bytes", e.out.len());
    std::fs::write(&args[2], e.out).unwrap();
}
