// Shared by the decoder and the encoder, so that both make the same predictions.
// `Coder::bit` takes the bit to write when encoding and ignores it when decoding.
// Integer arithmetic only.

pub const LINE: usize = 125;
const MISSING: i32 = -9999;

pub trait Coder {
    fn bit(&mut self, p: &mut u16, bit: u32) -> u32;
}

pub struct Model {
    more_stations: u16,
    id: [[u16; 32]; 3],
    year: [[u16; 32]; 3],
    missing: [u16; 32],
    class: [[[u16; 16]; 24]; 3],
    sign: [u16; 3],
    mantissa: [[u16; 64]; 16],
    flags: [[[u16; 256]; 256]; 6],
}

// Exp-Golomb code with adaptive bits: how many digits, then the digits.
fn number(c: &mut impl Coder, t: &mut [[u16; 32]; 3], v: u32) -> u32 {
    let v = v + 1;
    let len = 31 - v.leading_zeros();
    let mut n = 0;
    while c.bit(&mut t[0][n as usize & 31], (n < len) as u32) == 1 {
        n += 1;
    }
    let mut x = 1;
    for i in (0..n).rev() {
        x = x << 1 | c.bit(&mut t[1 + (i + 1 == n) as usize][i as usize & 31], v >> i & 1);
    }
    x - 1
}

fn symbol(c: &mut impl Coder, t: &mut [u16; 256], v: u8) -> u8 {
    let mut x = 1usize;
    for i in (0..8).rev() {
        x = x << 1 | c.bit(&mut t[x & 255], v as u32 >> i & 1) as usize;
    }
    x as u8
}

impl Model {
    // `scale` is the bit length of the recent error, which picks the statistics.
    fn residual(&mut self, c: &mut impl Coder, kind: usize, scale: usize, v: i32) -> i32 {
        let a = v.unsigned_abs() + 1;
        let len = 31 - a.leading_zeros();
        let mut n = 0u32;
        while c.bit(&mut self.class[kind][scale][n as usize & 15], (n < len) as u32) == 1 {
            n += 1;
        }
        let mut x = 1u32;
        for i in (0..n).rev() {
            // Only the leading digits are worth modelling.
            let slot = if x < 32 { x as usize } else { 0 };
            x = x << 1 | c.bit(&mut self.mantissa[n as usize & 15][slot], a >> i & 1);
        }
        let x = x as i32 - 1;
        if x != 0 && c.bit(&mut self.sign[kind], (v < 0) as u32) == 1 { -x } else { x }
    }
}

fn read(s: &[u8]) -> i32 {
    let (mut v, mut neg) = (0, false);
    for &b in s {
        match b {
            b'-' => neg = true,
            b'0'..=b'9' => v = v * 10 + (b - b'0') as i32,
            _ => {}
        }
    }
    if neg { -v } else { v }
}

fn write(s: &mut [u8], v: i32, pad: u8) {
    let mut a = v.unsigned_abs();
    let mut i = s.len();
    loop {
        i -= 1;
        s[i] = b'0' + (a % 10) as u8;
        a /= 10;
        if a == 0 || i == 0 {
            break;
        }
    }
    if v < 0 && i > 0 {
        i -= 1;
        s[i] = b'-';
    }
    s[..i].fill(pad);
}

/// Encoding reads `data`; decoding fills it.
pub fn run(m: &mut Model, c: &mut impl Coder, data: &mut [u8], decoding: bool) {
    let rows = data.len() / LINE;
    let (mut row, mut id) = (0, 0);
    while row < rows {
        // A station: mean and count per month, the last departure, its usual size.
        let (mut sum, mut count) = ([0i32; 12], [0i32; 12]);
        let (mut depart, mut usual) = (0i32, 200i32);
        let (mut gone, mut gone_prev, mut last_year) = ([1usize; 12], 1usize, 1700);
        let mut flag = [[b' '; 3]; 2];
        let station = row;
        id += number(c, &mut m.id, if decoding { 0 } else { (read(&data[row * LINE + 5..][..6]) - id) as u32 }) as i32;
        loop {
            let line = &mut data[row * LINE..][..LINE];
            let year = last_year + 1
                + number(c, &mut m.year, if decoding { 0 } else { (read(&line[12..16]) - last_year - 1) as u32 }) as i32;
            if decoding {
                line[..5].copy_from_slice(b"USH00");
                write(&mut line[5..11], id, b'0');
                line[11] = b' ';
                write(&mut line[12..16], year, b' ');
                line[LINE - 1] = b'\n';
            }
            last_year = year;
            for month in 0..12 {
                let cell = &mut line[16 + 9 * month..][..9];
                let value = if decoding { 0 } else { read(&cell[..6]) };
                let ctx = gone_prev & 7 | (gone[month] & 3) << 3;
                let miss = c.bit(&mut m.missing[ctx], (value == MISSING) as u32) as usize;
                gone_prev = gone_prev << 1 | miss;
                gone[month] = gone[month] << 1 | miss;
                let mut v = MISSING;
                if miss == 0 {
                    let n = count[month];
                    // A new station has no mean yet: start from the month before.
                    let (kind, mean) = if n > 0 {
                        (if n < 5 { 1 } else { 0 }, sum[month] / n)
                    } else {
                        let p = (month + 11) % 12;
                        (2, if count[p] > 0 { sum[p] / count[p] } else { 1000 })
                    };
                    let guess = mean + depart / 4;
                    let scale = (32 - (usual as u32 * usual as u32 / 64).leading_zeros()) as usize;
                    v = guess + m.residual(c, kind, scale.min(23), value - guess);
                    usual += ((v - guess).abs().min(2000) - usual) / 16;
                    depart = v - mean;
                    sum[month] += v;
                    count[month] += 1;
                } else {
                    depart /= 2;
                }
                if decoding {
                    write(&mut cell[..6], v, b' ');
                }
                for k in 0..3 {
                    let before = flag[miss][k] as usize;
                    let f = symbol(c, &mut m.flags[miss * 3 + k][before], cell[6 + k]);
                    flag[miss][k] = f;
                    cell[6 + k] = f;
                }
            }
            row += 1;
            let more = !decoding && row < rows && data[row * LINE..][..11] == data[station * LINE..][..11];
            if row >= rows || c.bit(&mut m.more_stations, more as u32) == 0 {
                break;
            }
        }
    }
}
