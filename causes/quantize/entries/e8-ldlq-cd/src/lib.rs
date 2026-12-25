//! Tiny #![cfg_attr(target_arch = "wasm32", no_std)] WASM decoder for quantize-up-13 using E8 lattice LDLQ + 32-bit range coding.
#![cfg_attr(target_arch = "wasm32", no_std)]
use core::ptr::addr_of_mut;

pub mod codec;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BLOB: usize = 2 << 20;
const MAX_WEIGHTS: usize = codec::ROWS * codec::COLS;
static mut INPUT: [u8; MAX_BLOB] = [0; MAX_BLOB];
static mut OUTPUT: [u16; MAX_WEIGHTS] = [0; MAX_WEIGHTS];
static mut TABLES: codec::E8Tables = codec::E8Tables {
    dp_even: [[[0; 2]; 2 * codec::K_MAX + 1]; 9],
    dp_odd: [[[0; 4]; codec::K_MAX]; 9],
};

#[no_mangle]
pub extern "C" fn alloc(_blob_len: usize) -> *mut u8 {
    addr_of_mut!(INPUT) as *mut u8
}

/// # Safety
/// The host passes the address from `alloc`, and calls this once.
#[no_mangle]
pub unsafe extern "C" fn decode(blob: *const u8, blob_len: usize, out_len: usize) -> *mut u8 {
    let blob_slice = core::slice::from_raw_parts(blob, blob_len.min(MAX_BLOB));
    let out = &mut *addr_of_mut!(OUTPUT);
    let tables = &mut *addr_of_mut!(TABLES);
    let weights = (out_len / 2).min(MAX_WEIGHTS);
    codec::decode_blob(blob_slice, &mut out[..weights], tables);
    addr_of_mut!(OUTPUT) as *mut u8
}
