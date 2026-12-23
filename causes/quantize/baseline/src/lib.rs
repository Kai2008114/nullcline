//! Baseline decoder of the quantize tasks: unpacks 4-bit codes with a scale per 128 weights.
#![no_std]
use core::ptr::addr_of_mut;

mod model;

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
/// The host passes the address from `alloc`, and calls this once.
#[no_mangle]
pub unsafe extern "C" fn decode(blob: *const u8, blob_len: usize, out_len: usize) -> *mut u8 {
    let blob = core::slice::from_raw_parts(blob, blob_len.min(MAX_BLOB));
    let out = &mut *addr_of_mut!(OUTPUT);
    let weights = (out_len / 2).min(MAX_WEIGHTS);
    for (g, chunk) in out[..weights].chunks_mut(model::GROUP).enumerate() {
        if let Some(group) = blob.get(g * model::GROUP_BYTES..(g + 1) * model::GROUP_BYTES) {
            model::unpack(group, chunk);
        }
    }
    addr_of_mut!(OUTPUT) as *mut u8 // little-endian, as the verifier reads it
}
