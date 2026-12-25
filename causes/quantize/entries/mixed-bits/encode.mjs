// encode.mjs REFERENCE MOMENTS_A MOMENTS_B ROWS BLOB [search]
// Mixed 2/3/4-bit rounding in groups of 128. Fits scales and the choice of groups to moments A and B.
import fs from 'node:fs';
const [ref, ma, mb, rowsArg, outPath, search] = process.argv.slice(2);
const R = +rowsArg, C = 1024, G = 128, NG = R * C / G, BOUND = 0.02099;
const rb = fs.readFileSync(ref);
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
const fromBf = (h) => { u32[0] = h << 16; return f32[0]; };
const bfBits = (x) => { f32[0] = x; const u = u32[0]; return (u + 0x7fff + ((u >>> 16) & 1)) >>> 16; };
const W = new Float64Array(R * C); for (let i = 0; i < R * C; i++) W[i] = fromBf(rb.readUInt16LE(i * 2));
function loadS(p) { const b = fs.readFileSync(p); const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4); const S = new Float64Array(C * C); let k = 0; for (let i = 0; i < C; i++) for (let j = i; j < C; j++) S[i * C + j] = S[j * C + i] = f[k++]; return S; }
const SA = loadS(ma), SB = loadS(mb);
const quad = (S, d, o) => { let t = 0; for (let i = 0; i < C; i++) { const di = d[o + i]; if (di === 0) continue; let s = 0; const r = i * C; for (let j = 0; j < C; j++) s += S[r + j] * d[o + j]; t += di * s; } return t; };
let denA = 0, denB = 0; for (let r = 0; r < R; r++) { denA += quad(SA, W, r * C); denB += quad(SB, W, r * C); }
// one quantization of group g: returns {h, codes, vals}
function q(g, bits, t) {
  const hi = (1 << (bits - 1)) - 1, half = 1 << (bits - 1); let m = 0;
  for (let i = 0; i < G; i++) m = Math.max(m, Math.abs(W[g * G + i]));
  const h = bfBits(m > 0 ? m / hi * t : 1) & 0x7fff, sc = fromBf(h);
  const codes = new Uint8Array(G), vals = new Float64Array(G);
  for (let i = 0; i < G; i++) { const c = Math.min(hi, Math.max(-half, Math.round(W[g * G + i] / sc))); codes[i] = c + half; vals[i] = fromBf(bfBits(Math.fround(c * sc))); }
  return { h, codes, vals, bits };
}
// local error of a group alone, inside its own block of S (both sets, each relative)
function local(g, x) { const c0 = (g * G) % C; let t = 0; for (let i = 0; i < G; i++) { const di = x.vals[i] - W[g * G + i]; let s = 0; for (let j = 0; j < G; j++) s += (SA[(c0 + i) * C + c0 + j] / denA + SB[(c0 + i) * C + c0 + j] / denB) * (x.vals[j] - W[g * G + j]); t += di * s; } return t; }
const ts = search ? Array.from({ length: 21 }, (_, k) => 0.5 + k * 0.025) : [1];
const best = (g, bits) => { let b = null, be = Infinity; for (const t of ts) { const x = q(g, bits, t), e = local(g, x); if (e < be) { be = e; b = x; } } return b; };
const q4 = [], q3 = [], q2 = [], l3 = [], l2 = []; for (let g = 0; g < NG; g++) { q4.push(best(g, 4)); q3.push(best(g, 3)); q2.push(best(g, 2)); l3.push(local(g, q3[g])); l2.push(local(g, q2[g])); if (q4[g].h >> 14 || q3[g].h >> 14 || q2[g].h >> 14) throw new Error('scale of 2 or more'); }
// current difference d = W' - W, all at 4 bits
const d = new Float64Array(R * C); for (let g = 0; g < NG; g++) for (let i = 0; i < G; i++) d[g * G + i] = q4[g].vals[i] - W[g * G + i];
let eA = 0, eB = 0; for (let r = 0; r < R; r++) { eA += quad(SA, d, r * C); eB += quad(SB, d, r * C); }
// change of the error when group g takes values v: e = v - current, delta = 2 e S d + e S e
function delta(S, g, vals) { const r0 = Math.floor(g * G / C) * C, c0 = g * G - r0; let t = 0; for (let i = 0; i < G; i++) { const e = vals[i] - W[g * G + i] - d[g * G + i]; if (e === 0) continue; const row = (c0 + i) * C; let s = 0; for (let j = 0; j < C; j++) s += S[row + j] * d[r0 + j]; let s2 = 0; for (let j = 0; j < G; j++) s2 += S[row + c0 + j] * (vals[j] - W[g * G + j] - d[g * G + j]); t += e * (2 * s + s2); } return t; }
const chosen = new Array(NG).fill(4);
// greedy: repeatedly take the cheapest group, recomputing costs in passes
const cost = (g) => Math.max(delta(SA, g, q3[g].vals) / denA, delta(SB, g, q3[g].vals) / denB);
let order = []; for (let g = 0; g < NG; g++) { order.push([cost(g), g, 3]); order.push([l2[g] - l3[g], g, 2]); } order.sort((a, b) => a[0] - b[0]);
let n3 = 0, n2 = 0;
for (const [, g, to] of order) { if (chosen[g] !== to + 1) continue; const x = to === 3 ? q3[g] : q2[g]; const dA = delta(SA, g, x.vals), dB = delta(SB, g, x.vals); if ((eA + dA) / denA > BOUND || (eB + dB) / denB > BOUND) continue; eA += dA; eB += dB; for (let i = 0; i < G; i++) d[g * G + i] = x.vals[i] - W[g * G + i]; chosen[g] = to; if (to === 3) n3++; else { n3--; n2++; } }
// exact recount
eA = 0; eB = 0; for (let r = 0; r < R; r++) { eA += quad(SA, d, r * C); eB += quad(SB, d, r * C); }
const out = []; for (let g = 0; g < NG; g++) { const x = chosen[g] === 3 ? q3[g] : chosen[g] === 2 ? q2[g] : q4[g]; const h = x.h | (4 - x.bits) << 14; out.push(h & 255, h >> 8); let acc = 0, n = 0; for (const c of x.codes) { acc |= c << n; n += x.bits; while (n >= 8) { out.push(acc & 255); acc >>= 8; n -= 8; } } }
fs.writeFileSync(outPath, Buffer.from(out));
console.log(JSON.stringify({ groups: NG, at3: n3, at2: n2, errA: eA / denA, errB: eB / denB, blob: out.length }));
