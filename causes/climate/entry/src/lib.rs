//! Decoder of climate-ushcn-1: a binary arithmetic decoder driven by model.rs.
#![cfg_attr(target_arch = "wasm32", no_std)]
pub mod model;

#[cfg(target_arch = "wasm32")]
mod wasm {
    use crate::model::{self, World};
    use core::mem::MaybeUninit;
    use core::ptr::addr_of_mut;

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }

    const MAX_BLOB: usize = 2 << 20;
    const MAX_OUT: usize = 17 << 20;
    static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
    static mut OUTPUT: [u8; MAX_OUT] = [0; MAX_OUT];
    static mut WORLD: MaybeUninit<World> = MaybeUninit::zeroed();

    struct Decoder<'a> {
        input: &'a [u8],
        pos: usize,
        lo: u32,
        hi: u32,
        x: u32,
    }
    impl Decoder<'_> {
        fn byte(&mut self) {
            let b = if self.pos < self.input.len() { self.input[self.pos] } else { 0 };
            self.pos += 1;
            self.x = self.x << 8 | b as u32;
        }
    }
    impl model::Coder for Decoder<'_> {
        fn code(&mut self, _: u32, p: u32) -> u32 {
            let mid = self.lo + ((self.hi - self.lo) as u64 * p as u64 >> 16) as u32;
            let bit = (self.x <= mid) as u32;
            if bit == 1 {
                self.hi = mid;
            } else {
                self.lo = mid + 1;
            }
            while (self.lo ^ self.hi) >> 24 == 0 {
                self.lo <<= 8;
                self.hi = self.hi << 8 | 255;
                self.byte();
            }
            bit
        }
    }

    #[no_mangle]
    pub extern "C" fn alloc(_: usize) -> *mut u8 {
        addr_of_mut!(INPUT) as *mut u8
    }

    /// # Safety
    /// The host passes the address from `alloc`, and calls this once.
    #[no_mangle]
    pub unsafe extern "C" fn decode(blob: *const u8, n: usize, _: usize) -> *mut u8 {
        let mut c = Decoder { input: core::slice::from_raw_parts(blob, n), pos: 0, lo: 0, hi: u32::MAX, x: 0 };
        for _ in 0..4 {
            c.byte();
        }
        let w = &mut *(addr_of_mut!(WORLD) as *mut World);
        w.run(&mut c);
        let out = &mut *addr_of_mut!(OUTPUT);
        w.print(out);
        out.as_mut_ptr()
    }
}
