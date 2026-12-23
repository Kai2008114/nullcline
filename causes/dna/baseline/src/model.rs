// Shared by the decoder and the encoder, so that both make the same predictions.
// Integer arithmetic only.
//
// The last 11 bases are the context. DNA is read in both directions, so every base also teaches
// the table what the other strand would have shown: complement each base and read backwards.

const ORDER: u32 = 11;
const MASK: usize = (1 << (2 * ORDER)) - 1;
const LETTERS: [u8; 4] = *b"ACGT"; // the complement of number x is 3 - x

pub const TABLE: usize = 4 << (2 * ORDER);

pub trait Coder {
    /// Codes one bit that is 1 with probability `p` / 65536.
    /// An encoder writes `bit` and returns it, a decoder ignores it and returns what it reads.
    fn bit(&mut self, p: u32, bit: u32) -> u32;
}

// Counters are stored as the distance from one half, so that a table of zeros is ready to use.
fn chance(t: &[i16], at: usize) -> u32 {
    (t[at] as i32 + 32768) as u32
}

fn learn(t: &mut [i16], at: usize, bit: u32) {
    let p = t[at] as i32;
    let goal = if bit == 1 { 32000 } else { -32000 };
    t[at] = (p + (goal - p) / 20) as i16;
}

pub fn run(t: &mut [i16], c: &mut impl Coder, data: &mut [u8], decoding: bool) {
    let mut forward = 0usize; // the last bases, newest in the lowest two bits
    let mut reverse = 0usize; // the same bases on the other strand, newest in the highest two
    for i in 0..data.len() {
        let known = if decoding { 0 } else { LETTERS.iter().position(|&l| l == data[i]).unwrap_or(0) as u32 };
        let at = (forward & MASK) * 4;
        let high = c.bit(chance(t, at + 1), known >> 1);
        learn(t, at + 1, high);
        let low = c.bit(chance(t, at + 2 + high as usize), known & 1);
        learn(t, at + 2 + high as usize, low);
        let base = (high << 1 | low) as usize;
        if decoding {
            data[i] = LETTERS[base];
        }
        // On the other strand, the base before the last 11 comes after them.
        let before = 3 - (forward >> (2 * (ORDER - 1)) & 3) as u32;
        forward = forward << 2 | base;
        reverse = reverse >> 2 | (3 - base) << (2 * (ORDER - 1));
        if i >= ORDER as usize {
            let at = (reverse & MASK) * 4;
            learn(t, at + 1, before >> 1);
            learn(t, at + 2 + (before >> 1) as usize, before & 1);
        }
    }
}
