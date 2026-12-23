//! Writes the blob: encode REFERENCE ROWS BLOB
//! REFERENCE is data/reference.bin, bfloat16 with 1,024 weights a row. Only the first ROWS rows are packed.
#[path = "../model.rs"]
mod model;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 4 {
        eprintln!("usage: encode REFERENCE ROWS BLOB");
        std::process::exit(2);
    }
    let bytes = std::fs::read(&args[1]).unwrap();
    let rows: usize = args[2].parse().unwrap();
    let weights: Vec<f32> = bytes.chunks(2).take(rows * 1024).map(|b| model::from_bf16(u16::from_le_bytes([b[0], b[1]]))).collect();
    let mut out = Vec::new();
    for group in weights.chunks(model::GROUP) {
        let largest = group.iter().fold(0f32, |m, w| m.max(w.abs()));
        let scale = model::from_bf16(model::to_bf16(if largest > 0.0 { largest / 7.0 } else { 1.0 }));
        out.extend_from_slice(&model::to_bf16(scale).to_le_bytes());
        let codes: Vec<u8> = group.iter().map(|w| ((w / scale).round().clamp(-8.0, 7.0) + 8.0) as u8).collect();
        out.extend(codes.chunks(2).map(|p| p[0] | p[1] << 4));
    }
    println!("{} bytes", out.len());
    std::fs::write(&args[3], out).unwrap();
}
