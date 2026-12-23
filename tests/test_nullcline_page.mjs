// The plotter of /nullcline, and that the text of the page says what it computes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classify, equilibria, parse, path, zeroCurve } from "../worker/public/nullcline/system.js";

const read = (name) => readFileSync(new URL(`../worker/public/${name}`, import.meta.url), "utf8");
const near = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);
const system = (f, g, x0, x1, y0, y1) => [parse(f), parse(g), { x0, x1, y0, y1 }];

test("formulas mean what a reader expects", () => {
  const at = (text, x = 3, y = 2) => parse(text)(x, y);
  for (const [text, value] of [
    ["2x", 6], ["x y", 6], ["xy", 6], ["x(1 - y)", -3], ["-x^2", -9], ["(-x)^2", 9], ["2^-1", 0.5], ["y^x^2", 512], ["1/2x", 1.5],
    ["x - y - 1", 0], ["12/x/y", 2], ["3 − x", 0], ["x**2", 9], ["2sin(pi/2)", 2], ["ln(e)", 1], ["exp(0)", 1], ["tanh(0)", 0], ["e x", 3 * Math.E], [".5X", 1.5],
  ]) near(at(text), value, 1e-12);
  for (const text of ["", "  ", "x +", "(x", "x)", "2 3", "sin x", "z", "x..2", "alert(1)", "constructor", "x = 1", "*x"]) assert.throws(() => parse(text), Error, text);
});

test("nullclines lie where the rate is zero, also on the edge of the window", () => {
  const f = parse("x(3 - x - 2y)"), view = { x0: 0, x1: 4, y0: 0, y1: 3 }, pieces = zeroCurve(f, view);
  for (const [a, b, c, d] of pieces) { near(f(a, b), 0); near(f(c, d), 0); }
  assert.ok(pieces.filter(([a, , c]) => Math.abs(a) + Math.abs(c) < 1e-9).length > 100, "the axis x = 0 is missing");
  assert.equal(zeroCurve(parse("1/x"), { x0: -1, x1: 1, y0: -1, y1: 1 }).length, 0); // a pole is no zero
  assert.equal(zeroCurve(parse("abs(x)/x"), { x0: -1, x1: 1, y0: -1, y1: 1 }).length, 0); // nor is a jump
  assert.equal(zeroCurve(parse("x^2 + 1"), view).length, 0);
});

test("equilibria and their types", () => {
  const types = (...s) => equilibria(...system(...s)).map((e) => [Number(e.x.toFixed(6)) + 0, Number(e.y.toFixed(6)) + 0, e.kind, e.stable]);
  assert.deepEqual(types("x(3 - x - 2y)", "y(2 - x - y)", 0, 4, 0, 3),
    [[0, 0, "node", false], [0, 2, "node", true], [1, 1, "saddle", false], [3, 0, "node", true]]);
  assert.deepEqual(types("y", "-x", -1, 1, -1, 1), [[0, 0, "centre or slow spiral", null]]);
  assert.deepEqual(types("y", "-sin(x) - 0.3y", -7, 7, -3, 3).map((t) => t[2]), ["spiral", "saddle", "spiral", "saddle", "spiral"]);
  assert.deepEqual(types("x", "y + 5", -1, 1, -1, 1), []);
  assert.equal(equilibria(...system("x - y", "2x - 2y", -1, 1, -1, 1)), null); // a whole curve of them
  assert.deepEqual(types("y - x^2", "y", -1, 1, -1, 1), [[0, 0, "undecided", null]]); // the curves only touch
  assert.equal(equilibria(...system("sin(9x)", "sin(9y)", -3, 3, -3, 3)), null);
  assert.deepEqual(classify([[0, 0], [0, 0]]), { kind: "undecided", stable: null });
});

test("paths end where the page says", () => {
  const end = (s, x, y) => path(...system(...s), x, y).at(-1), rivals = ["x(3 - x - 2y)", "y(2 - x - y)", 0, 4, 0, 3];
  let [x, y] = end(rivals, 3, 0.5);
  near(x, 3, 0.02); near(y, 0, 0.02);
  [x, y] = end(rivals, 0.5, 2.5);
  near(x, 0, 0.02); near(y, 2, 0.02);
  // The nerve cell: one equilibrium, unstable, and starts near and far end on the same loop.
  const cell = system("x - x^3/3 - y + 0.5", "0.08(x + 0.7 - 0.8y)", -3, 3, -2, 3), rest = equilibria(...cell);
  assert.deepEqual(rest.map((e) => e.stable), [false]);
  const widest = (a, b) => Math.max(...path(...cell, a, b).slice(-2500).map((p) => p[0]));
  near(widest(rest[0].x + 0.05, rest[0].y), widest(-2.5, 2.5), 0.02);
});

test("the page and its script agree", () => {
  const html = read("nullcline.html"), code = read("nullcline/plot.js"), text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const ids = new Set([...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]));
  for (const [, id] of code.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.has(id), id);
  const examples = [...code.matchAll(/^ {2}(\w+): \["(.+?)", "(.+?)", (.+?)\],$/gm)];
  assert.deepEqual(examples.map((m) => m[1]), [...html.matchAll(/<option value="(\w+)"/g)].map((m) => m[1]));
  for (const [, , f, g, view] of examples) assert.ok(equilibria(...system(f, g, ...view.split(", ").map(Number))).length > 0, f);
  assert.ok(html.includes(`value="${examples[0][2]}"`) && html.includes(`dx/dt = ${examples[0][2]}\n`));
  assert.match(text, /illustrative/);
  assert.doesNotMatch(code, /innerHTML|\beval\b|new Function/);
});
