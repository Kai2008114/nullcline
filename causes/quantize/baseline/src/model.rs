// Shared by the decoder and the encoder: plain 4-bit rounding in groups of 128 weights.
// Each group is its scale as bfloat16, then 128 codes of 4 bits, two to a byte, low half first.
// A code c stands for (c - 8) times the scale.

pub const GROUP: usize = 128;
#[allow(dead_code)]
pub const GROUP_BYTES: usize = 2 + GROUP / 2;

pub fn to_bf16(x: f32) -> u16 {
    let b = x.to_bits();
    ((b + 0x7fff + (b >> 16 & 1)) >> 16) as u16 // round to nearest, ties to even
}

pub fn from_bf16(h: u16) -> f32 {
    f32::from_bits((h as u32) << 16)
}

/// Writes the weights of one group from its bytes.
#[allow(dead_code)]
pub fn unpack(group: &[u8], out: &mut [u16]) {
    let scale = from_bf16(u16::from_le_bytes([group[0], group[1]]));
    for (i, w) in out.iter_mut().enumerate() {
        let code = group[2 + i / 2] >> (4 * (i & 1)) & 15;
        *w = to_bf16((code as f32 - 8.0) * scale);
    }
}
