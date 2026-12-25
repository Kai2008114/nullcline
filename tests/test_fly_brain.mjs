// The article /fly-brain: its table is what runs.json holds, and it keeps its cautions.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const data = JSON.parse(read("worker/public/fly-brain/runs.json"));
const html = read("worker/public/fly-brain.html"), text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const n = (x) => x.toLocaleString("en-US");
const span = (values) => (values.length ? (Math.min(...values) === Math.max(...values) ? n(values[0]) : `${n(Math.min(...values))} to ${n(Math.max(...values))}`) : "not run");
export const rows = () => [...new Set(data.runs.map((r) => r.scale))].sort((a, b) => a - b).map((scale) => {
  const of = (group, key) => span(data.runs.filter((r) => r.group === group && r.scale === scale).map((r) => r[key]));
  return `<tr><th scope="row">${scale.toFixed(2)}</th><td>${of("sugar", "fired")}</td><td>${of("sugar", "mn9_left_hz")}</td><td>${of("bitter", "fired")}</td><td>${of("bitter", "mn9_left_hz")}</td></tr>`;
});

test("the table of the article is what the runs say", () => {
  const found = [...html.matchAll(/<tr><th scope="row">[\d.]+<\/th>.*?<\/tr>/g)].map((m) => m[0]);
  assert.deepEqual(found, rows());
});

test("the numbers in its sentences are those of the runs", () => {
  for (const number of [data.neurons, data.connections, data.synapses, data.stimulated.sugar, data.stimulated.bitter, data.stimulated.water])
    assert.ok(text.includes(n(number)), String(number));
  const at = (group, scale) => data.runs.filter((r) => r.group === group && r.scale === scale);
  assert.ok(text.includes(`${n(at("sugar", 1)[0].fired)} neurons`));
  assert.ok(at("sugar", 0.5).every((r) => r.mn9_left_hz > 0) && at("bitter", 0.5).every((r) => r.mn9_left_hz === 0));
  assert.ok(text.includes(`${at("water", 0.5)[0].fired} neurons`));
  assert.ok(text.includes(`${(data.weight_mv * 0.5).toFixed(4)} mV`));
});

test("it says what it is not", () => {
  for (const sentence of ["A model, not a fly.", "not conscious", "proposed from the shape", "one run", "not deterministic", "CC BY 4.0", "non-commercial"])
    assert.ok(text.includes(sentence), sentence);
  assert.ok(!/\bmind\b|\bthinks?\b|\bfeels?\b/i.test(text));
  assert.ok(!html.includes("<script src") && !html.includes('type="module"'));
});
