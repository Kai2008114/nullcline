// The mathematics of /nullcline: reads two formulas in x and y, finds the curves where each is
// zero, the points where both are, and what happens near those points. No page, no eval.

const FUNCTIONS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, tanh: Math.tanh, exp: Math.exp, ln: Math.log, sqrt: Math.sqrt, abs: Math.abs,
};
const TOKEN = /\s*(?:(\d+\.?\d*|\.\d+)|(tanh|sin|cos|tan|exp|ln|sqrt|abs|pi|e|x|y)|([-+*/^()]))/y;

// "x(1 - y)" becomes a function of x and y. Throws an Error with a sentence for the visitor.
export function parse(source) {
  const text = source.toLowerCase().replace(/[−–]/g, "-").replace(/[×·]/g, "*").replace(/\*\*/g, "^").trimEnd();
  if (!text.trim()) throw new Error("Write a formula in x and y.");
  const tokens = [];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < text.length;) {
    const from = TOKEN.lastIndex, m = TOKEN.exec(text);
    if (!m) throw new Error(`Cannot read “${text.slice(from).trim().slice(0, 12)}”. Use x, y, numbers, + - * / ^ and ${Object.keys(FUNCTIONS).join(", ")}.`);
    tokens.push(m[1] ? { number: Number(m[1]) } : { name: m[2] ?? m[3] });
  }
  let at = 0;
  const next = () => tokens[at]?.name;
  const take = (name) => next() === name && ++at > 0;
  const close = () => { if (!take(")")) throw new Error("A closing bracket is missing."); };

  function sum() {
    let left = product();
    for (;;) {
      const a = left;
      if (take("+")) { const b = product(); left = (x, y) => a(x, y) + b(x, y); }
      else if (take("-")) { const b = product(); left = (x, y) => a(x, y) - b(x, y); }
      else return left;
    }
  }
  function product() {
    let left = signed();
    for (;;) {
      const a = left;
      if (take("/")) { const b = signed(); left = (x, y) => a(x, y) / b(x, y); }
      else if (take("*") || /^([a-z]+|\()$/.test(next() ?? "")) { const b = signed(); left = (x, y) => a(x, y) * b(x, y); } // 2x, x(1 - y)
      else return left;
    }
  }
  function signed() {
    if (take("-")) { const a = signed(); return (x, y) => -a(x, y); }
    if (take("+")) return signed();
    const base = atom();
    if (!take("^")) return base;
    const power = signed(); // so that x^-1 and x^y^2 work
    return (x, y) => base(x, y) ** power(x, y);
  }
  function atom() {
    const token = tokens[at++];
    if (!token) throw new Error("The formula stops too early.");
    if (token.number !== undefined) return () => token.number;
    const { name } = token;
    if (name === "x") return (x) => x;
    if (name === "y") return (x, y) => y;
    if (name === "pi" || name === "e") return () => (name === "e" ? Math.E : Math.PI);
    if (name === "(") { const inside = sum(); close(); return inside; }
    if (!FUNCTIONS[name]) throw new Error(`“${name}” is in the wrong place.`);
    if (!take("(")) throw new Error(`Write ${name} with brackets, as in ${name}(x).`);
    const inside = sum(), f = FUNCTIONS[name];
    close();
    return (x, y) => f(inside(x, y));
  }
  const all = sum();
  if (at < tokens.length) throw new Error(next() === ")" ? "There is one closing bracket too many." : "An operator is missing between two numbers.");
  return all;
}

// Where f changes its sign on the way from (ax, ay) to (bx, by). A jump, such as at the pole of 1/x, is no zero.
function crossing(f, ax, ay, fa, bx, by, fb) {
  if (!Number.isFinite(fa) || !Number.isFinite(fb) || fa >= 0 === fb >= 0) return null;
  let low = 0, high = 1;
  for (let i = 0; i < 45; i++) {
    const mid = (low + high) / 2;
    if (f(ax + (bx - ax) * mid, ay + (by - ay) * mid) >= 0 === fa >= 0) low = mid; else high = mid;
  }
  const t = (low + high) / 2, p = [ax + (bx - ax) * t, ay + (by - ay) * t];
  return Math.abs(f(...p)) <= 1e-3 * (Math.abs(fa) + Math.abs(fb)) ? p : null;
}

// The curve f = 0 as short pieces [x1, y1, x2, y2]. `view` is { x0, x1, y0, y1 }.
// The grid is moved a little, because in many models a nullcline is an axis and would lie exactly on it.
export function zeroCurve(f, view, n = 120) {
  const dx = (view.x1 - view.x0) / n, dy = (view.y1 - view.y0) / n, pieces = [];
  const X = (i) => view.x0 + (i - 0.37) * dx, Y = (j) => view.y0 + (j - 0.41) * dy;
  const rows = Array.from({ length: n + 2 }, (_, j) => Array.from({ length: n + 2 }, (_, i) => f(X(i), Y(j))));
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const [a, b, c, d] = [rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]];
    const cuts = [
      crossing(f, X(i), Y(j), a, X(i + 1), Y(j), b), crossing(f, X(i + 1), Y(j), b, X(i + 1), Y(j + 1), c),
      crossing(f, X(i), Y(j + 1), d, X(i + 1), Y(j + 1), c), crossing(f, X(i), Y(j), a, X(i), Y(j + 1), d),
    ];
    const found = cuts.filter(Boolean);
    if (found.length === 2) pieces.push([...found[0], ...found[1]]);
    else if (found.length === 4) { // two pieces in this cell: they cross if f is zero where they would meet
      const [[px, py], [qx, qy], [rx, ry], [sx, sy]] = cuts, turn = (rx - px) * (sy - qy) - (ry - py) * (sx - qx);
      const t = ((qx - px) * (sy - qy) - (qy - py) * (sx - qx)) / turn, meet = f(px + t * (rx - px), py + t * (ry - py));
      if (Math.abs(meet) < 0.01 * Math.max(...[a, b, c, d].map(Math.abs))) { pieces.push([px, py, rx, ry], [qx, qy, sx, sy]); continue; }
      // If not, the middle of the cell says which ends belong together.
      const same = f(X(i) + dx / 2, Y(j) + dy / 2) >= 0 === a >= 0;
      for (const [p, q] of same ? [[0, 1], [2, 3]] : [[0, 3], [1, 2]]) pieces.push([...cuts[p], ...cuts[q]]);
    }
  }
  return pieces;
}

function slopes(f, g, x, y, view) {
  const h = 1e-5 * (view.x1 - view.x0), k = 1e-5 * (view.y1 - view.y0);
  return [f, g].map((r) => [(r(x + h, y) - r(x - h, y)) / (2 * h), (r(x, y + k) - r(x, y - k)) / (2 * k)]);
}

// What the linear part says about an equilibrium. It cannot decide the cases on the edge, and then says so.
export function classify([[a, b], [c, d]]) {
  const trace = a + d, det = a * d - b * c, size = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (!(size > 0) || Math.abs(det) < 1e-6 * size * size) return { kind: "undecided", stable: null };
  if (det < 0) return { kind: "saddle", stable: false };
  const turns = trace * trace < 4 * det;
  if (turns && Math.abs(trace) < 1e-6 * size) return { kind: "centre or slow spiral", stable: null };
  return { kind: turns ? "spiral" : "node", stable: trace < 0 };
}

export const MOST = 12;
// Points in view where both rates are zero, or null if there are more than MOST, such as a whole curve of them.
export function equilibria(f, g, view) {
  const n = 60, wide = (view.x1 - view.x0) / n, high = (view.y1 - view.y0) / n, cells = (r) => new Set(
    zeroCurve(r, view).map(([a, b, c, d]) => `${Math.floor(((a + c) / 2 - view.x0) / wide)} ${Math.floor(((b + d) / 2 - view.y0) / high)}`));
  const other = cells(g), found = [];
  for (const cell of cells(f)) {
    const [i, j] = cell.split(" ").map(Number);
    if (![-1, 0, 1].some((p) => [-1, 0, 1].some((q) => other.has(`${i + p} ${j + q}`)))) continue;
    let x = view.x0 + (i + 0.5) * wide, y = view.y0 + (j + 0.5) * high, step = Infinity;
    for (let k = 0; k < 40 && step > 1e-11; k++) { // Newton's method
      const [[a, b], [c, d]] = slopes(f, g, x, y, view), det = a * d - b * c, u = f(x, y), v = g(x, y);
      const size = a * a + b * b + c * c + d * d, flat = Math.abs(det) < 1e-9 * size; // both curves run side by side here
      const p = flat ? (a * u + c * v) / size : (d * u - b * v) / det, q = flat ? (b * u + d * v) / size : (a * v - c * u) / det;
      [x, y, step] = [x - p, y - q, Math.abs(p / wide) + Math.abs(q / high)];
    }
    if (!(step < 1e-6) || x < view.x0 - 1e-6 * wide || x > view.x1 + 1e-6 * wide || y < view.y0 - 1e-6 * high || y > view.y1 + 1e-6 * high) continue;
    if (found.some((e) => Math.abs(e.x - x) < 1e-3 * wide && Math.abs(e.y - y) < 1e-3 * high)) continue;
    if (found.length === MOST) return null;
    found.push({ x, y, ...classify(slopes(f, g, x, y, view)) });
  }
  return found.sort((a, b) => a.x - b.x || a.y - b.y);
}

// The path from (x, y) forward in time, as points. Steps are equally long on the screen, which changes the pace but not
// the path. It ends outside the view, at an equilibrium, or after `most` steps.
export function path(f, g, view, x, y, most = 6000) {
  const wide = view.x1 - view.x0, high = view.y1 - view.y0, step = 0.002, points = [[x, y]];
  const way = (p, q) => {
    const u = f(p, q) / wide, v = g(p, q) / high, speed = Math.hypot(u, v);
    return speed > 0 && Number.isFinite(speed) ? [u / speed, v / speed] : null;
  };
  let before = null;
  for (let i = 0; i < most; i++) {
    const a = way(x, y), b = a && way(x + (a[0] * step * wide) / 2, y + (a[1] * step * high) / 2);
    if (!b || (before && before[0] * b[0] + before[1] * b[1] < 0)) break; // turned round: it has arrived
    x += b[0] * step * wide;
    y += b[1] * step * high;
    points.push([x, y]);
    if (x < view.x0 || x > view.x1 || y < view.y0 || y > view.y1) break;
    before = b;
  }
  return points;
}
