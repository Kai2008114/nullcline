#![cfg_attr(target_arch = "wasm32", no_std)]
use core::ptr::addr_of_mut;

pub mod codec;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 4 << 20;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [u8; codec::MAX_OUT] = [0; codec::MAX_OUT];
static mut STATE: codec::DnaState = codec::DnaState::zeroed();

struct Dec<'a> {
    data: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl<'a> Dec<'a> {
    #[inline(always)]
    fn next_byte(&mut self) -> u8 {
        if self.pos < self.data.len() {
            let b = unsafe { *self.data.get_unchecked(self.pos) };
            self.pos += 1;
            b
        } else { 0 }
    }
}

impl codec::Range4 for Dec<'_> {
    #[inline(never)]
    fn sym(&mut self, cdf: &[u32; 5], _: usize) -> usize {
        let r = self.range >> 16;
        let v = (self.code / r).min(codec::SCALE - 1);
        let mut s = 0usize;
        while cdf[s + 1] <= v { s += 1; }
        let cum = cdf[s];
        let freq = cdf[s + 1] - cum;
        self.code -= cum * r;
        self.range = if s < 3 { freq * r } else { self.range - cum * r };
        while self.range < (1u32 << 24) {
            self.range <<= 8;
            self.code = (self.code << 8) | (self.next_byte() as u32);
        }
        s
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
    let data = core::slice::from_raw_parts(blob, blob_len.min(MAX_BLOB));
    let mut d = Dec { data, pos: 0, range: u32::MAX, code: 0 };
    for _ in 0..4 { d.code = (d.code << 8) | (d.next_byte() as u32); }
    let out = &mut *addr_of_mut!(OUTPUT);
    let st = &mut *addr_of_mut!(STATE);
    let n = out_len.min(codec::MAX_OUT);
    codec::run(st, &mut d, n, true, &[], &mut out[..n]);
    addr_of_mut!(OUTPUT) as *mut u8
}
