//! Decoder for mixed 2/3/4-bit rounding in groups of 128 weights.
//! Each group: 16 bits, then 128 codes packed from the low bit up. The top two of the 16 bits say
//! how many bits a code has, 4 minus their value; the other 14 are the scale, a positive bfloat16
//! below 2. A code c stands for (c - 2), (c - 4) or (c - 8) times the scale.
#![no_std]
use core::ptr::addr_of_mut;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 2 << 20;
const MAX_WEIGHTS: usize = 3072 * 1024;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [u16; MAX_WEIGHTS] = [0; MAX_WEIGHTS];

#[no_mangle]
pub extern "C" fn alloc(_blob_len: usize) -> *mut u8 {
    addr_of_mut!(INPUT) as *mut u8
}

/// # Safety
/// The host passes the address from `alloc`, and calls this once. A blob never needs more than
/// 66 bytes a group, which stays inside INPUT.
#[no_mangle]
pub unsafe extern "C" fn decode(mut p: *const u8, _blob_len: usize, out_len: usize) -> *mut u8 {
    let out = addr_of_mut!(OUTPUT) as *mut u16;
    let weights = (out_len / 2).min(MAX_WEIGHTS);
    let mut i = 0;
    while i < weights {
        let h = *p as u32 | (*p.add(1) as u32) << 8;
        p = p.add(2);
        let bits = 4 - (h >> 14);
        let scale = f32::from_bits((h & 0x3fff) << 16);
        let half = (1u32 << (bits - 1)) as f32;
        let (mut acc, mut n) = (0u32, 0u32);
        for _ in 0..128 {
            if n < bits {
                acc |= (*p as u32) << n;
                p = p.add(1);
                n += 8;
            }
            let code = acc & ((1 << bits) - 1);
            acc >>= bits;
            n -= bits;
            let b = ((code as f32 - half) * scale).to_bits();
            *out.add(i) = ((b + 0x7fff + (b >> 16 & 1)) >> 16) as u16;
            i += 1;
        }
    }
    out as *mut u8
}
