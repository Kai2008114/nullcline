//! Baseline decoder of climate-ushcn-1: an adaptive binary range decoder driven by model.rs.
#![no_std]
use core::ptr::addr_of_mut;

mod model;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 4 << 20;
const MAX_OUT: usize = 20 << 20;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [u8; MAX_OUT] = [0; MAX_OUT];
static mut MODEL: [u16; core::mem::size_of::<model::Model>() / 2] = [0; core::mem::size_of::<model::Model>() / 2];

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
    fn bit(&mut self, p: &mut u16, _: u32) -> u32 {
        let bound = (self.range >> 16) * (*p as u32);
        let bit = if self.code < bound {
            self.range = bound;
            *p += (65535 - *p) >> 5;
            1
        } else {
            self.code -= bound;
            self.range -= bound;
            *p -= *p >> 5;
            0
        };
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
    let probabilities = addr_of_mut!(MODEL) as *mut u16;
    for i in 0..core::mem::size_of::<model::Model>() / 2 {
        *probabilities.add(i) = 1 << 15;
    }
    let mut d = Decoder {
        input: core::slice::from_raw_parts(blob, blob_len),
        pos: 1, // the encoder's first byte is always 0
        range: u32::MAX,
        code: 0,
    };
    for _ in 0..4 {
        d.code = d.code << 8 | d.byte();
    }
    let data = core::slice::from_raw_parts_mut(out, out_len.min(MAX_OUT));
    model::run(&mut *(probabilities as *mut model::Model), &mut d, data, true);
    out
}
