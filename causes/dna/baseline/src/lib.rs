//! Baseline decoder of dna-chr21-1: an adaptive binary range decoder driven by model.rs.
#![no_std]
use core::ptr::addr_of_mut;

mod model;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 4 << 20;
const MAX_OUT: usize = 10 << 20;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [u8; MAX_OUT] = [0; MAX_OUT];
static mut TABLE: [i16; model::TABLE] = [0; model::TABLE];

struct Decoder<'a> {
    input: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl Decoder<'_> {
    fn byte(&mut self) -> u32 {
        let b = self.input.get(self.pos).copied().unwrap_or(0);
        self.pos += 1;
        b as u32
    }
}

impl model::Coder for Decoder<'_> {
    fn bit(&mut self, p: u32, _: u32) -> u32 {
        let bound = (self.range >> 16) * p;
        let bit = (self.code < bound) as u32;
        if bit == 1 {
            self.range = bound;
        } else {
            self.code -= bound;
            self.range -= bound;
        }
        while self.range < 1 << 24 {
            self.range <<= 8;
            self.code = self.code << 8 | self.byte();
        }
        bit
    }
}

#[no_mangle]
pub extern "C" fn alloc(_blob_len: usize) -> *mut u8 {
    addr_of_mut!(INPUT) as *mut u8
}

/// # Safety
/// The host passes the address from `alloc`, and calls this once.
#[no_mangle]
pub unsafe extern "C" fn decode(blob: *const u8, blob_len: usize, out_len: usize) -> *mut u8 {
    let out = addr_of_mut!(OUTPUT) as *mut u8;
    let mut d = Decoder {
        input: core::slice::from_raw_parts(blob, blob_len.min(MAX_BLOB)),
        pos: 1, // the encoder's first byte is always 0
        range: u32::MAX,
        code: 0,
    };
    for _ in 0..4 {
        d.code = d.code << 8 | d.byte();
    }
    let data = core::slice::from_raw_parts_mut(out, out_len.min(MAX_OUT));
    model::run(&mut *addr_of_mut!(TABLE), &mut d, data, true);
    out
}
