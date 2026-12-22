//! Smallest useful decoder: repeats the blob until the output is full.
//! Replace the loop in `decode`. Build with `cargo build --release`.
#![no_std]
use core::ptr::addr_of_mut;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}

static mut INPUT: [u8; 1 << 20] = [0; 1 << 20];
static mut OUTPUT: [u8; 1 << 20] = [0; 1 << 20];

/// The host copies the blob to the address returned here.
#[no_mangle]
pub extern "C" fn alloc(_blob_len: usize) -> *mut u8 {
    addr_of_mut!(INPUT) as *mut u8
}

/// Returns the address of `out_len` decoded bytes.
#[no_mangle]
pub unsafe extern "C" fn decode(blob: *const u8, blob_len: usize, out_len: usize) -> *mut u8 {
    let out = addr_of_mut!(OUTPUT) as *mut u8;
    for i in 0..out_len {
        *out.add(i) = *blob.add(i % blob_len);
    }
    out
}
