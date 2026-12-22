// Assembles tiny decoders by hand, so the tests need no WebAssembly toolchain.
// The default one fills the output with the first byte of the blob.
export function leb(n) {
  const out = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n = Math.floor(n / 128);
  } while (n > 0);
  return out;
}
const vec = (items) => [...leb(items.length), ...items.flat()];
export const section = (id, body) => [id, ...leb(body.length), ...body];
export const name = (s) => [...leb(s.length), ...Buffer.from(s)];
const func = (...code) => { const b = [0, ...code, 0x0b]; return [...leb(b.length), ...b]; };

const I32 = 0x7f;
export const PTR = [0x41, 0x80, 0x08]; // i32.const 1024
const FILL = [ // memory.fill(1024, first blob byte, outLen); return 1024
  ...PTR, 0x20, 0, 0x2d, 0, 0, 0x20, 2, 0xfc, 0x0b, 0, ...PTR,
];

export function decoder({ code = FILL, alloc = PTR, memory = [[1, 4, 16]], table, imports, extra = [] } = {}) {
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vec([[0x60, 1, I32, 1, I32], [0x60, 3, I32, I32, I32, 1, I32], [0x60, 0, 0]])),
    ...(imports ? section(2, vec([[...name("env"), ...name("now"), 0, 2]])) : []),
    ...section(3, vec([[0], [1]])),
    ...(table ? section(4, vec([table])) : []),
    ...section(5, vec(memory.map(([flag, min, max]) =>
      [flag, ...leb(min), ...(max === undefined ? [] : leb(max))]))),
    ...section(7, vec([
      [...name("memory"), 2, 0],
      [...name("alloc"), 0, imports ? 1 : 0],
      [...name("decode"), 0, imports ? 2 : 1],
    ])),
    ...section(10, vec([func(...alloc), func(...code)])),
    ...extra,
  ]);
}
