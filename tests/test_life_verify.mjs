// Spaceships in the Game of Life: the shared engine and the verifier.
// node --test tests/test_life_verify.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyApart } from "../causes/fmm/run-verify.mjs";
import { MAX_BYTES, Rejected, VERIFIER_VERSION, checkTask, verify } from "../causes/life/verify.mjs";
import { cut, misfit, parseBox, paste, toRle } from "../cli/life_patch.mjs";
import { delayed, follow, scan } from "../cli/life_phase.mjs";
import { COPPERHEAD, cell, direction, fly, parseRle, place, speed, step } from "../worker/public/life/engine.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const GLIDER = "bo$2bo$3o!", LIGHT = "bo2bo$o$o3bo$4o!";
const LOAFER = "x = 9, y = 9, rule = B3/S23\nb2o2bob2o$o2bo2b2o$bobo$2bo$8bo$6b3o$5bo$6bo$7b2o!";
const task = (steps, cells, id = "t") => ({ id, step: steps, baseline_cells: cells, source: "https://example.com/" });
const code = (rle, t = task([1, 0], 40)) => {
  try { verify(t, Buffer.from(rle)); } catch (err) { assert.ok(err instanceof Rejected, err.stack); return err.code; }
  return null;
};

test("known ships have their published size, period and direction", () => {
  assert.deepEqual(fly(parseRle(GLIDER)), { cells: 5, period: 4, dx: 1, dy: 1 });
  assert.deepEqual(fly(parseRle(LIGHT)), { cells: 9, period: 4, dx: -2, dy: 0 });
  assert.deepEqual(fly(parseRle(LOAFER)), { cells: 20, period: 7, dx: -1, dy: 0 });
  const { rle, ...copperhead } = COPPERHEAD;
  assert.deepEqual(fly(parseRle(rle)), copperhead);
  assert.equal(speed(copperhead), "c/10");
  assert.equal(speed({ dx: -2, dy: 0, period: 4 }), "2c/4");
  assert.equal(speed({ dx: 4, dy: -12, period: 62 }), "(12,4)c/62");
});

test("the smallest generation counts, whichever generation is sent", () => {
  let cells = parseRle(LIGHT);
  const sizes = new Set();
  for (let i = 0; i < 4; i++, cells = step(cells)) {
    sizes.add(cells.size);
    assert.equal(fly(cells).cells, 9);
  }
  assert.deepEqual([...sizes].sort((a, b) => a - b), [9, 12]);
});

test("one step agrees with counting neighbours on a plain grid", () => {
  const N = 40;
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  let grid = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => Number(x > 9 && x < 30 && y > 9 && y < 30 && random() < 0.4)));
  let cells = new Set(grid.flatMap((row, y) => row.flatMap((v, x) => (v ? [cell(x, y)] : []))));
  for (let i = 0; i < 9; i++) {
    grid = grid.map((row, y) => row.map((v, x) => {
      let n = -v;
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) n += grid[y + a]?.[x + b] ?? 0;
      return Number(n === 3 || (n === 2 && v));
    }));
    cells = step(cells);
    assert.deepEqual([...cells].map(place).map(([x, y]) => y * N + x).sort((a, b) => a - b), grid.flat().flatMap((v, k) => (v ? [k] : [])));
  }
});

test("a direction is the same for every reflection and rotation", () => {
  for (const [dx, dy] of [[12, 4], [-12, 4], [4, -12], [-4, -12], [3, 1], [-1, 3]]) assert.deepEqual(direction({ dx, dy }), [3, 1]);
  for (const [dx, dy, want] of [[-2, 0, [1, 0]], [0, 5, [1, 0]], [2, -2, [1, 1]], [2, 1, [2, 1]], [6, 4, [3, 2]], [10, 3, [10, 3]]]) assert.deepEqual(direction({ dx, dy }), want);
  assert.equal(code(GLIDER), "wrong_direction");
  assert.equal(code(LIGHT, task([3, 1], 1414)), "wrong_direction");
  assert.equal(code(LIGHT, task([2, 1], 300)), "wrong_direction");
});

test("patterns that are no ship are turned away for the right reason", () => {
  for (const [rle, want] of [
    ["", "empty"], ["!", "empty"], ["5b3$!", "empty"], ["o!", "dies"], ["2o$2o!", "stays"], ["3o!", "stays"],
    ["3x!", "bad_rle"], ["{}", "bad_rle"], ["2.3o!", "bad_rle"], ["3!", "bad_rle"], ["0obo2bo$o$o3bo$4o!", "bad_rle"], ["b00o!", "bad_rle"],
    ["\u00a0bo2bo$o$o3bo$4o!", "bad_rle"], [`x = 5, y = 4, rule = B36/S125\n${LIGHT}`, "other_rule"], [`x=5,y=4,rule=B3/S23Investigator\n${LIGHT}`, "other_rule"], ["3", "bad_rle"], ["99999999o!", "bad_rle"], [`${GLIDER.slice(0, -1)}A!`, "bad_rle"],
    ["999999o!", "too_wide"], ["100001b!", "too_wide"], ["99999b9b!", "too_wide"], ["100001$!", "too_wide"], ["20001o!", "too_many_cells"],
    ["o$".repeat(1), "dies"], [`${LIGHT.slice(0, -1)}20$2o$2o!`, "not_back"],
    ["b2o$2o$bo!", "not_back"], ["x".repeat(MAX_BYTES + 1), "too_large"]]) assert.equal(code(rle), want, rle.slice(0, 60));
  // Two ships side by side are one ship of twice the size.
  assert.equal(verify(task([1, 0], 40), Buffer.from("bo2bo11bo2bo$o14bo$o3bo10bo3bo$4o11b4o!")).result.cells, 18);
});

test("a file is read as Golly writes it", () => {
  const want = [...parseRle(GLIDER)].sort();
  for (const same of [`#N Glider\r\n#C a comment, 3o!\r\nx = 3, y = 3, rule = B3/S23\r\n${GLIDER}\r\n`, "bo$2b\no$3\no!", "1b1o$2bo$3o! any text", " b o $ 2b o $ 3o", "bo$2bo$3o",
    ...["B3/S23", "b3/s23", "23/3", "Life"].map((rule) => `x = 3, y = 3, rule = ${rule}\r\n${GLIDER}`), `x = 3, y = 3\n${GLIDER}`, `#C caf\u00e9, rule = B36/S23\n${GLIDER}`])
    assert.deepEqual([...parseRle(same)].sort(), want, same);
});

test("the verdict compares with the task, and a warm-up only has to reach it", () => {
  const of = (t) => verify(t, Buffer.from(LIGHT)).verdict;
  assert.equal(of(task([1, 0], 10)), "improves");
  assert.equal(of(task([1, 0], 9)), "no_gain");
  assert.equal(of(task([1, 0], 9, "warmup-t")), "reached");
  assert.equal(of(task([1, 0], 8, "warmup-t")), "no_gain");
  const bytes = Buffer.from(LIGHT), a = verify(task([1, 0], 10), bytes), b = verify(task([1, 0], 10), Buffer.from(`${LIGHT}\n`));
  assert.equal(a.result.verifier_version, VERIFIER_VERSION);
  assert.equal(a.result.pattern_bytes, bytes.length);
  assert.notEqual(a.state_hash, b.state_hash); // it names the file
});

test("the published tasks are valid, and a changed one is not", () => {
  const dir = file("causes/life/tasks"), tasks = readdirSync(dir).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
  assert.equal(tasks.length, 3);
  tasks.forEach(checkTask);
  assert.equal(verify(tasks.find((t) => t.id === "warmup-life-diagonal"), Buffer.from(GLIDER)).verdict, "reached");
  assert.equal(verify(tasks.find((t) => t.id === "warmup-life-straight"), Buffer.from(LIGHT)).verdict, "reached");
  for (const bad of [{ step: [1, 3] }, { step: [0, 0] }, { step: "3,1" }, { step: [3, 1, 0] }, { baseline_cells: 0 }, { baseline_cells: "9" }, { source: "http://x" }, { id: "A" }, { extra: 1 }])
    assert.throws(() => checkTask({ ...tasks[0], ...bad }), TypeError, JSON.stringify(bad));
  for (const bad of [null, [], "x"]) assert.throws(() => checkTask(bad), TypeError);
});

test("the Desk expects this verifier and these limits", () => {
  const desk = readFileSync(file("worker/src/life.js"), "utf8");
  assert.ok(desk.includes(`const VERIFIER_VERSION = "${VERIFIER_VERSION}";`));
  assert.ok(desk.includes("const MAX_BYTES = 128 * 1024;") && MAX_BYTES === 128 * 1024);
});

test("the judge runs it in a process of its own and stops a slow one", async () => {
  const t = task([1, 0], 40), out = await verifyApart(t, Buffer.from(LIGHT), { kind: "life" });
  assert.deepEqual(out, verify(t, Buffer.from(LIGHT)));
  await assert.rejects(verifyApart(t, Buffer.from(GLIDER), { kind: "life" }), (err) => err instanceof Rejected && err.code === "wrong_direction");
  await assert.rejects(verifyApart(t, Buffer.from("b2o$2o$bo!"), { kind: "life", seconds: 0.2 }), (err) => err instanceof Rejected && err.code === "timeout");
});

test("the costliest files end long before the judge's time limit", () => {
  const start = performance.now();
  // 20,000 cells, and a glider gun, whose ships fly on for ever.
  assert.equal(code("200o$".repeat(100)), "not_back");
  assert.equal(code("24bo$22bobo$12b2o6b2o12b2o$11bo3bo4b2o12b2o$2o8bo5bo3b2o$2o8bo3bob2o4bobo$10bo5bo7bo$11bo3bo$12b2o!"), "not_back");
  assert.ok(performance.now() - start < 60_000);
});

test("the command line says what it found", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-")), taskFile = file("causes/life/tasks/warmup-life-straight.json"), ship = join(dir, "ship.rle");
  const cli = (...args) => spawnSync(process.execPath, [file("causes/life/verify.mjs"), ...args], { encoding: "utf8" });
  try {
    for (const [rle, status, want] of [[LIGHT, 0, "reached"], [LOAFER, 1, "no_gain"], ["2o$2o!", 1, "rejected"], ["x".repeat(MAX_BYTES + 1), 1, "rejected"]]) {
      writeFileSync(ship, rle);
      const r = cli("--task", taskFile, "--pattern", ship);
      assert.deepEqual([r.status, JSON.parse(r.stdout).verdict], [status, want], r.stderr);
    }
    for (const args of [[], ["--task", taskFile], ["--task", ship, "--pattern", ship], ["--task", taskFile, "--pattern", join(dir, "none")]]) assert.equal(cli(...args).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Two ships side by side, 9 cells each: the second one is the part to work on.
const PAIR = "bo2bo11bo2bo$o14bo$o3bo10bo3bo$4o11b4o!";

test("a part that is cut out and put back leaves the ship as it was", () => {
  const same = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());
  const { rle } = COPPERHEAD;
  for (const ship of [PAIR, rle, `3$5b${GLIDER}`, "!"].map(parseRle)) {
    same(parseRle(toRle(ship)), ship);
    for (const text of ["0,0,1,1", "2,1,5,6", "14,0,6,4", "0,0,999,999", "500,500,3,3"]) {
      const box = parseBox(text), piece = parseRle(toRle(cut(ship, box)));
      same(paste(ship, box, piece), ship);
    }
  }
  const wide = parseRle("o2bo$".repeat(400)), text = toRle(wide);
  same(parseRle(text), wide);
  assert.ok(text.split("\n").every((line) => line.length <= 70));
  assert.throws(() => paste(parseRle(PAIR), parseBox("0,0,2,2"), parseRle("2bo!")), TypeError);
  for (const bad of [undefined, "", "1,2,3", "1,2,0,4", "1,2,3,0", "-1,2,3,4", "1.5,2,3,4", "1,2,3,4,5"]) assert.throws(() => parseBox(bad), TypeError);
});

test("a misfit is counted and located in the coordinates of the file", () => {
  const pair = parseRle(PAIR), ship = fly(pair);
  assert.deepEqual(misfit(pair, ship), { generation: 4, missing: 0, extra: 0, box: null });
  // A block in place of the second ship stays behind while the first one moves 2 cells.
  const block = paste(pair, parseBox("15,0,5,4"), parseRle("2o$2o!"));
  assert.deepEqual([ship.dx, ship.dy], [-2, 0]);
  assert.deepEqual(misfit(block, ship), { generation: 4, missing: 4, extra: 4, box: [15, 0, 4, 2] });
});

test("the patch tool writes the whole ship and gives the verifier's verdict", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-")), at = (name) => join(dir, name);
  const cli = (...args) => spawnSync(process.execPath, [file("cli/life_patch.mjs"), ...args], { encoding: "utf8" });
  const put = (piece, box = "15,0,5,4") => {
    writeFileSync(at("piece.rle"), piece);
    return cli("paste", "--base", at("ship.rle"), "--box", box, "--piece", at("piece.rle"), "--task", at("task.json"), "--out", at("new.rle"));
  };
  try {
    writeFileSync(at("ship.rle"), PAIR);
    writeFileSync(at("task.json"), JSON.stringify(task([1, 0], 18)));
    let r = cli("cut", "--base", at("ship.rle"), "--box", "15,0,5,4", "--out", at("part.rle"));
    assert.deepEqual([r.status, JSON.parse(r.stdout)], [0, { cells_in_box: parseRle(LIGHT).size, cells_outside: parseRle(LIGHT).size }], r.stderr);
    r = put(readFileSync(at("part.rle")));
    assert.deepEqual([r.status, JSON.parse(r.stdout).verdict], [1, "no_gain"], r.stderr);
    r = put("!");
    const out = JSON.parse(r.stdout);
    assert.deepEqual([r.status, out.verdict, out.base_cells, out.saved_against_base], [0, "improves", 18, 9], r.stderr);
    // The file is what the verifier accepts by itself.
    assert.deepEqual(verify(task([1, 0], 18), readFileSync(at("new.rle"))).result, out.result);
    r = put("2o$2o!");
    assert.deepEqual([r.status, JSON.parse(r.stdout).reason, JSON.parse(r.stdout).misfit.box], [1, "not_back", [15, 0, 4, 2]], r.stderr);
    r = put("!", "0,0,99,99");
    assert.deepEqual([r.status, JSON.parse(r.stdout)], [1, { verdict: "rejected", reason: "empty", misfit: null }], r.stderr);
    const paths = ["--base", at("ship.rle"), "--box", "0,0,5,4"];
    for (const args of [[], ["cut", ...paths], ["glue", ...paths, "--out", at("x")], ["cut", ...paths, "--out", at("ship.rle")], ["cut", "--base", at("none"), "--box", "0,0,5,4", "--out", at("x")],
      ["paste", ...paths, "--piece", at("piece.rle"), "--out", at("x")]]) assert.equal(cli(...args).status, 2, args.join(" "));
    assert.equal(put("9bo!").status, 2);
    r = put("3x!");
    assert.ok(r.status === 2 && r.stderr.includes("piece.rle"), r.stderr);
    writeFileSync(at("still.rle"), "2o$2o!");
    r = cli("paste", "--base", at("still.rle"), "--box", "0,0,2,2", "--piece", at("part.rle"), "--task", at("task.json"), "--out", at("x"));
    assert.ok(r.status === 2 && r.stderr.includes("still.rle"), r.stderr);
    assert.equal(readFileSync(at("ship.rle"), "utf8"), PAIR);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a part of a ship can run behind the rest, and the smallest generation is counted again", () => {
  // Two light ships, 15 cells apart, each with 9 and 12 cells in turn. One generation apart, 9 never meets 9.
  const pair = parseRle(PAIR), box = parseBox("15,0,5,4"), { ship, part, found } = scan(pair, box);
  assert.deepEqual([ship.cells, ship.period, part], [18, 4, 9]);
  assert.deepEqual(found.map(({ delay, cells }) => [delay, cells]), [[1, 21], [2, 18], [3, 21]]);
  // The delayed ship is the same pattern two generations on, where it was then: nothing else moves.
  const late = delayed(pair, ship, follow(pair, ship, box), 2), first = [...pair].filter((c) => place(c)[0] < 15);
  assert.ok(first.every((c) => late.has(c)));
  assert.deepEqual(fly(late), { cells: 18, period: 4, dx: -2, dy: 0 });
  // An empty box delays nothing.
  assert.deepEqual(scan(pair, parseBox("40,40,5,5")).found.map(({ cells }) => cells), [18, 18, 18]);
});

test("a part takes a resting block with it, and a block that rests in the box is not the part", () => {
  // A glider that will hit a block: no ship, but the glider is followed and the block changes hands.
  const cells = parseRle("bo$2bo$3o3$6b2o$6b2o!"), ship = { period: 8, dx: 0, dy: 0 };
  const { part, taken } = follow(cells, ship, parseBox("0,0,9,9"));
  assert.equal(part[0].size, 5);
  assert.deepEqual(taken.map(({ cells: block }) => block.length), [4]);
  assert.ok(taken[0].at > 0 && part[taken[0].at + 1].size > 5);
});

test("the phase tool lists the delays and exits with 1 when none is smaller", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-")), at = (name) => join(dir, name);
  const cli = (...args) => spawnSync(process.execPath, [file("cli/life_phase.mjs"), ...args], { encoding: "utf8" });
  try {
    writeFileSync(at("ship.rle"), PAIR);
    writeFileSync(at("task.json"), JSON.stringify(task([1, 0], 18)));
    const r = cli("--base", at("ship.rle"), "--box", "15,0,5,4", "--task", at("task.json"), "--out", at("new.rle"));
    const lines = r.stdout.trim().split("\n");
    assert.deepEqual([r.status, lines.slice(0, 3).map((line) => JSON.parse(line))], [1, [{ delay: 1, cells: 21 }, { delay: 2, cells: 18 }, { delay: 3, cells: 21 }]], r.stderr);
    assert.deepEqual(JSON.parse(lines.slice(3).join("")), { base_cells: 18, cells_in_part: 9, delays_tried: 3, ships: 3, best: { delay: 2, cells: 18 }, verdict: "no_gain" });
    assert.equal(verify(task([1, 0], 18), readFileSync(at("new.rle"))).result.cells, 18);
    for (const args of [[], ["--base", at("ship.rle")], ["--base", at("ship.rle"), "--box", "0,0,5,4", "--out", at("x")], ["--base", at("none"), "--box", "0,0,5,4"],
      ["--base", at("ship.rle"), "--box", "0,0,5,4", "--task", at("task.json"), "--out", at("ship.rle")]]) assert.equal(cli(...args).status, 2, args.join(" "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
