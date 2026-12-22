// Schemes for tests/test_fmm_verify.mjs.

// Strassen (1969), in the full format: u over A, v over B, w over C transposed, all row-major.
export const strassen = () => ({
  n: [2, 2, 2], m: 7,
  u: [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 0, 0], [0, 0, 0, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 1, 0, -1]],
  v: [[1, 0, 0, 1], [1, 0, 0, 0], [0, 1, 0, -1], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1]],
  w: [[1, 0, 0, 1], [0, 1, 0, -1], [0, 0, 1, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 0, 0, 0]],
});

// The next three are data from https://github.com/dronperminov/FastMatrixMultiplication
// (README.md and schemes/results/addition_reduced_ZT/), MIT License,
// Copyright (c) 2025 Andrew Perminov. They pin this verifier to that catalogue's format.
export const perminovFull222 = () => ({
  n: [2, 2, 2], m: 7, z2: false,
  u: [[1, 0, 0, 1], [0, 1, 0, -1], [-1, 0, 1, 0], [1, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 1]],
  v: [[1, 0, 0, 1], [0, 0, 1, 1], [1, 1, 0, 0], [0, 0, 0, 1], [0, 1, 0, -1], [-1, 0, 1, 0], [1, 0, 0, 0]],
  w: [[1, 0, 0, 1], [1, 0, 0, 0], [0, 0, 0, 1], [-1, 0, 1, 0], [0, 0, 1, 1], [1, 1, 0, 0], [0, 1, 0, -1]],
});

// Rows written as [[index, value], ...].
const sparse = (rows) => rows.map((row) => row.map(([index, value]) => ({ index, value })));

// Published there with 15 additions.
export const perminovReduced222 = () => ({
  n: [2, 2, 2], m: 7, z2: false, complexity: { naive: 24, reduced: 15 },
  u_fresh: sparse([[[2, 1], [3, 1]], [[0, 1], [4, 1]]]),
  v_fresh: sparse([[[0, 1], [2, -1]], [[1, 1], [4, -1]]]),
  w_fresh: sparse([[[3, 1], [5, 1]], [[4, 1], [7, -1]]]),
  u: sparse([[[3, 1]], [[4, 1]], [[1, 1]], [[0, 1]], [[0, 1], [2, 1]], [[5, 1]], [[5, 1], [1, 1]]]),
  v: sparse([[[3, 1], [5, -1]], [[0, 1], [1, -1]], [[3, 1]], [[1, 1]], [[4, 1]], [[5, -1]], [[2, 1]]]),
  w: sparse([[[1, -1], [7, 1], [6, 1]], [[1, 1], [8, 1]], [[2, 1], [3, 1]], [[0, 1], [8, 1]]]),
});

// Published there with 17 additions.
export const perminovReduced223 = () => ({
  n: [2, 2, 3], m: 11, z2: false, complexity: { naive: 26, reduced: 17 },
  u_fresh: sparse([[[0, 1], [1, -1]], [[2, 1], [4, -1]]]),
  v_fresh: sparse([[[0, 1], [3, 1]], [[1, 1], [6, -1]]]),
  w_fresh: sparse([[[0, 1], [6, -1]], [[4, 1], [11, -1]]]),
  u: sparse([[[5, -1]], [[3, 1]], [[0, 1]], [[5, -1], [3, 1]], [[4, 1]], [[2, -1], [0, 1]],
    [[2, 1]], [[2, 1]], [[3, 1]], [[1, 1]], [[1, 1]]]),
  v: sparse([[[7, -1]], [[5, 1]], [[2, 1]], [[3, 1]], [[1, -1], [0, 1]], [[6, 1]],
    [[1, 1]], [[2, 1]], [[4, 1]], [[7, -1], [4, -1]], [[5, 1]]]),
  w: sparse([[[12, 1], [5, 1]], [[12, 1], [3, 1]], [[11, -1], [9, -1], [5, 1]],
    [[8, 1], [6, 1]], [[10, 1], [2, 1]], [[7, 1], [1, 1]]]),
});

// The product of two full schemes: <a,b,c> x <d,e,f> gives <ad,be,cf> with rank m1*m2.
function kronRows(p, q, [r1, s1], [r2, s2]) {
  const out = [];
  for (const x of p) {
    for (const y of q) {
      const row = new Array(r1 * r2 * s1 * s2).fill(0);
      x.forEach((cx, i) => {
        if (!cx) return;
        y.forEach((cy, j) => {
          if (!cy) return;
          const r = Math.floor(i / s1) * r2 + Math.floor(j / s2);
          row[r * s1 * s2 + (i % s1) * s2 + (j % s2)] = cx * cy;
        });
      });
      out.push(row);
    }
  }
  return out;
}

export function product(p, q) {
  const [a, b, c] = p.n;
  const [d, e, f] = q.n;
  return {
    n: [a * d, b * e, c * f], m: p.m * q.m,
    u: kronRows(p.u, q.u, [a, b], [d, e]),
    v: kronRows(p.v, q.v, [b, c], [e, f]),
    w: kronRows(p.w, q.w, [c, a], [f, d]),
  };
}

// The schoolbook algorithm: one multiplication per A[i][j] B[j][k].
export function naive([a, b, c]) {
  const s = { n: [a, b, c], m: a * b * c, u: [], v: [], w: [] };
  for (let i = 0; i < a; i++) {
    for (let j = 0; j < b; j++) {
      for (let k = 0; k < c; k++) {
        const unit = (len, at) => Array.from({ length: len }, (_, t) => (t === at ? 1 : 0));
        s.u.push(unit(a * b, i * b + j));
        s.v.push(unit(b * c, j * c + k));
        s.w.push(unit(c * a, k * a + i));
      }
    }
  }
  return s;
}
