// Old Blue: the published map, the model behind it, the page and the command line. node --test tests/test_old_blue.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CELLS, FOUNDERS, GENERATIONS, LOADS, ROOM, RUNS, VERSION, YOUNG, simulate } from "../worker/public/old-blue/engine.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(file(path), "utf8");
const map = JSON.parse(read("worker/public/old-blue/map.json"));
const cli = (...args) => spawnSync(process.execPath, [file("cli/old_blue.mjs"), ...args], { encoding: "utf8" });
const share = (load, young, founders) => {
  const { ends } = map.cells.find((c) => c.load === load && c.young === young && c.founders === founders);
  return ends.filter((e) => e === 0).length / ends.length;
};

test("the map has every cell and every run", () => {
  assert.equal(map.version, VERSION);
  assert.deepEqual([map.generations, map.room, map.runs], [GENERATIONS, ROOM, RUNS]);
  assert.deepEqual(map.cells.map(({ load, young, founders }) => ({ load, young, founders })), CELLS);
  for (const { ends } of map.cells) {
    assert.equal(ends.length, RUNS);
    assert.ok(ends.every((e) => Number.isInteger(e) && e >= 0 && e <= GENERATIONS));
  }
});

test("published runs come out the same again", () => {
  for (let i = 0; i < CELLS.length; i += 3) {
    const seed = (i * 37) % RUNS;
    assert.equal(simulate({ ...CELLS[i], seed }), map.cells[i].ends[seed], JSON.stringify({ ...CELLS[i], seed }));
  }
});

test("the engine uses no arithmetic that differs between platforms", () => {
  const code = read("worker/public/old-blue/engine.js").replace(/\/\/.*$/gm, "");
  assert.deepEqual([...new Set(code.match(/Math\.\w+/g))].sort(), ["Math.floor", "Math.imul"]);
  assert.doesNotMatch(code, /\*\*|Date|random\(/);
});

test("without harm a pair raises as many young as the setting says, and inbreeding costs what theory says", () => {
  for (const load of [0, 7, 12]) {
    let first = 0, second = 0, pairs = 0;
    const runs = 1200;
    for (let seed = 0; seed < runs; seed++) {
      const trace = [];
      simulate({ founders: 2, young: 10, load, room: 400, seed }, trace, 2);
      first += trace[1].size;
      if (trace[2]) { second += trace[2].size; pairs += trace[2].pairs; }
    }
    assert.ok(Math.abs(first / runs - 10) < 0.4, `load ${load}: ${first / runs} young of unrelated parents`);
    // Young of brother and sister have F = 1/4. Half of the diploid lethal equivalents act: e^(-load/2 * F).
    const expected = 10 * Math.exp(-load / 2 / 4);
    assert.ok(Math.abs(second / pairs / expected - 1) < 0.12, `load ${load}: ${second / pairs} young of siblings, expected ${expected}`);
  }
});

test("a population below replacement dies out, and one that stops early is the same run", () => {
  for (let seed = 0; seed < 5; seed++) assert.ok(simulate({ founders: 100, young: 1.5, load: 0, seed }) > 0);
  const settings = { founders: 10, young: 4, load: 7, seed: 3 }, long = [], short = [];
  simulate(settings, long);
  simulate(settings, short, 20);
  assert.deepEqual(short, long.slice(0, short.length));
});

test("more founders and more young never make things clearly worse", () => {
  for (const load of LOADS) for (const young of YOUNG) for (const founders of FOUNDERS) {
    const more = FOUNDERS[FOUNDERS.indexOf(founders) + 1], better = YOUNG[YOUNG.indexOf(young) + 1];
    if (more) assert.ok(share(load, young, more) > share(load, young, founders) - 0.12, `${load} ${young} ${founders} -> ${more}`);
    if (better) assert.ok(share(load, better, founders) > share(load, young, founders) - 0.12, `${load} ${founders} ${young} -> ${better}`);
  }
});

test("the page has every element its script fills, and says what the name and the model allow", () => {
  const html = read("worker/public/old-blue.html"), app = read("worker/public/old-blue/app.js"), guide = read("worker/public/old-blue/join.txt");
  const ids = new Set([...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]));
  for (const [, id] of app.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.has(id), id);
  assert.deepEqual([...html.matchAll(/data-value="(\d+)"/g)].map((m) => Number(m[1])), LOADS);
  assert.match(html, new RegExp(`${(CELLS.length * RUNS).toLocaleString("en-US")} simulated populations`));
  for (const text of [html, guide]) {
    assert.doesNotMatch(text, /Adam|\bEve\b|\bark\b|Mars|is a nullcline/);
    assert.match(text, /forecast/);
  }
});

test("the findings on the page are what the map says", () => {
  const text = read("worker/public/old-blue.html").match(/<ul class="findings">[\s\S]*?<\/ul>/)[0].replace(/<[^>]+>/g, "");
  const lasted = (load, young, founders) => Math.round(share(load, young, founders) * RUNS);
  const ended = map.cells.flatMap((c) => c.ends).filter(Boolean);
  for (const sentence of [
    `two founders lasted in ${lasted(3, 8, 2)} of 200 runs under a light load, in ${lasted(7, 8, 2)} under a medium one and in ${lasted(12, 8, 2)} under a heavy one`,
    `With 4 young and a medium load they lasted in ${lasted(7, 4, 2)}.`, `ten founders lasted in ${lasted(7, 4, 10)} of 200 runs`,
    `even 100 founders lasted in only ${lasted(12, 2.5, 100)} of 200 runs`,
    `Of the ${ended.length.toLocaleString("en-US")} populations that ended, ${Math.round(100 * ended.filter((e) => e <= 10).length / ended.length)}% did so within ten generations, and none after generation ${Math.max(...ended)}.`,
  ]) assert.ok(text.includes(sentence), sentence);
});

test("the numbers in the article are what the map and the model say", () => {
  const html = read("worker/public/how-many-founders.html"), text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const lasted = (young, founders) => Math.round(share(7, young, founders) * RUNS);
  const rows = [...html.matchAll(/<tr><th scope="row">([\d.]+)<\/th>(.*?)<\/tr>/g)];
  assert.deepEqual(rows.map((r) => Number(r[1])), [...YOUNG].reverse());
  const mostly = (row, column) => share(7, Number(rows[row][1]), FOUNDERS[column]) >= 0.5;
  rows.forEach(([, young, cells], row) => [...cells.matchAll(/<td class="(.*?)">(\d+)<\/td>/g)].forEach(([, names, p], column) => {
    const cell = share(7, Number(young), FOUNDERS[column]), at = `${young} ${FOUNDERS[column]}`;
    assert.equal(Number(p), Math.round(100 * cell), at);
    assert.equal(names.includes("edge-left"), column > 0 && mostly(row, column) !== mostly(row, column - 1), at);
    assert.equal(names.includes("edge-top"), row > 0 && mostly(row, column) !== mostly(row - 1, column), at);
  }));
  const ended = (founders) => map.cells.filter((c) => !founders || c.founders === founders).flatMap((c) => c.ends).filter(Boolean).sort((a, b) => a - b);
  const all = ended(), two = ended(2), hundred = ended(100);
  for (const sentence of [
    `With 3 young per pair they lasted in ${lasted(3, 10)} of 200 runs, with 4 in ${lasted(4, 10)} and with 5 in all ${lasted(5, 10)}.`,
    `Two founders lasted in ${lasted(8, 2)} of 200 runs with 8 young per pair, and in none with 4.`,
    `Of the ${all.length.toLocaleString("en-US")} populations that ended, ${Math.round(100 * all.filter((e) => e <= 10).length / all.length)}% did so within ten generations.`,
    `past generation ${two.at(-1)} died out later`,
    `Of the ${hundred.length} populations that ended after starting with 100 founders, ${hundred.filter((e) => e > 20).length} were still alive after 20 generations, about half after 47`,
    `the last one ended in generation ${hundred.at(-1)}.`,
  ]) assert.ok(text.includes(sentence), sentence);
  assert.equal(lasted(4, 2), 0);
  assert.ok(Math.abs(hundred.filter((e) => e > 47).length / hundred.length - 0.5) < 0.02);
  assert.doesNotMatch(text, /Adam|\bEve\b|\bark\b|Mars|is a nullcline/);
  // Every one of these populations that lasts 40 generations also lasts 500, so the test can stop early.
  const cases = [...html.matchAll(/<tr><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td><\/tr>/g)].map((m) => m.slice(1).map(Number));
  assert.equal(cases.length, 3);
  for (const [founders, young, load, , without] of cases) for (const [hidden, count] of [[load, cases.find((c) => c[0] === founders && c[1] === young)[3]], [0, without]]) {
    let n = 0;
    for (let seed = 0; seed < 400; seed++) if (!simulate({ founders, young, load: hidden, seed }, null, 40)) n++;
    assert.equal(n, count, `${founders} ${young} ${hidden}`);
  }
});

test("the command line shows, checks and tries, and refuses nonsense", () => {
  assert.match(cli("show").stdout, /Hidden load 12/);
  const check = cli("check", "2", "2.5", "12");
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /All 200 runs are the same/);
  assert.match(cli("try", "--founders", "2", "--young", "3", "--load", "7", "--runs", "20").stdout, /of 20 populations lasted/);
  for (const args of [[], ["check", "3", "4", "7"], ["try", "--founders", "1", "--young", "3", "--load", "7"], ["try", "--founders", "2", "--young", "x", "--load", "7"], ["try", "--founders", "300", "--young", "3", "--load", "7"], ["try", "--bad"]]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});
