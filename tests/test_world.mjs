// The open world's engine, chronicle and start script: node --test tests/test_world.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INNOVATIONS, REGIONS, World, cost, design, openTo, sha256, BUDGET } from "../worker/public/world/engine.js";
import { Recorder, card, person } from "../worker/public/world/chronicle.js";
import { findDesign, futures, look, options, prompt, start, starters } from "../worker/public/world/scout.js";
import { beacon, play } from "./world_players.mjs";

const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const digest = (w) => createHash("sha256").update(w.canonical()).digest("hex");

// If this fails, a running world can no longer be replayed. Undo the change, or bump VERSION and start a new world.
const GOLDEN = "a10e1d4221019966c1a1cb44a8090c2d64475ed6199ba5cc9dc146e63009cc8c";

test("the rules still give the pinned history", () => {
  assert.equal(digest(play("golden", 300, 1)), GOLDEN);
});

test("a world stopped and restored every epoch goes on exactly as before", () => {
  let copy = new World("resume"), told = new Recorder(); const other = new Recorder(), past = new Map();
  other.read(new World("resume")); told.read(copy);
  play("resume", 250, 1, (w, designs) => {
    // Called after the original has stepped: repeat the step on a copy that went through JSON.
    const alive = new Set(copy.alive.map((s) => s.id));
    copy = World.restore(JSON.parse(JSON.stringify(copy.save())), [...past.values()].filter((s) => !alive.has(s.id)).map((s) => structuredClone(s)));
    told = new Recorder(JSON.parse(JSON.stringify(told.save())));
    copy.step(beacon("resume", w.epoch), designs);
    assert.equal(copy.canonical(), w.canonical(), `epoch ${w.epoch}`);
    const a = other.read(w), b = told.read(copy);
    assert.deepEqual(b, a);
    for (const s of copy.species) if (s && (s.born === copy.epoch || s.died === copy.epoch)) past.set(s.id, { ...card(s), t: (past.get(s.id) ?? card(s)).t });
  });
});

test("nothing but + - * / and Math.sqrt touches the state", () => {
  for (const file of ["engine.js", "innovations.js"]) {
    const code = readFileSync(path(`worker/public/world/${file}`), "utf8").replace(/\/\/.*$/gm, "");
    const used = new Set([...code.matchAll(/\bMath\.(\w+)/g)].map((m) => m[1]));
    for (const name of used) assert.ok(["floor", "imul", "sqrt", "cbrt", "max", "min"].includes(name), `${file} uses Math.${name}`);
    assert.ok(!/\*\*|\bDate\b|\.random\b|localeCompare|toFixed\(\d+\)\s*\*/.test(code), file);
  }
});

test("sha256 agrees with node:crypto", () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) { const s = "x".repeat(n); assert.equal(sha256(s), createHash("sha256").update(s).digest("hex")); }
});

test("every requirement names an innovation", () => {
  const ids = new Set(INNOVATIONS.map((x) => x.id));
  assert.equal(ids.size, INNOVATIONS.length);
  for (const x of INNOVATIONS) {
    for (const text of [...x.needs, x.when.near, x.up].filter(Boolean)) for (const id of text.split("|")) assert.ok(ids.has(id), `${x.id} asks for ${id}`);
  }
});

test("designs outside the rules are refused, with a reason", () => {
  const w = play("designs", 200, 1), p = w.alive.find((s) => s.t.guild === 0 && s.t.hab === 0), c = w.around(p);
  const refused = (change, error) => assert.equal(design(p.t, change, c).error, error, JSON.stringify(change));
  for (const change of [null, [], {}, "x", { name: "x" }, { habitat: "sky" }, { feeding: "producer" }, JSON.parse('{"__proto__": 1}')]) refused(change, "bad_change");
  for (const size of [1.6, -9, NaN, Infinity, "1", null, [1]]) refused({ size }, "too_far");
  refused({ habitat: "land" }, "too_far");
  for (const add of ["wings", "constructor", "__proto__", 3, null, INNOVATIONS[p.t.f[0]]?.id ?? "nothing"]) refused({ add }, "not_possible");
  refused({ drop: "toString" }, "cannot_drop");
  refused(undefined, "bad_change");
  for (const s of w.alive) { // every refusal says why, and never that nothing is missing
    const near = w.around(s), open = new Set(openTo(s.t, near));
    for (const x of INNOVATIONS) if (!open.has(x.id)) assert.match(design(s.t, { add: x.id }, near).message, /it needs \S|already has|cannot appear yet/, x.id);
  }
  const before = JSON.stringify(p.t);
  for (const s of w.alive) for (const id of openTo(s.t, w.around(s))) {
    const made = design(s.t, { add: id }, w.around(s));
    if (made.error) assert.equal(made.error, "over_budget"); else assert.ok(cost(made.t) <= BUDGET && made.t.f.length >= 1);
  }
  assert.equal(JSON.stringify(p.t), before, "a design never changes its parent");

  const n = w.species.length, far = [...Array(REGIONS).keys()].find((r) => !p.n[r] && w.near[r].every((q) => !p.n[q]));
  const verdicts = w.accept([
    { by: 1, parent: 0.5, change: { size: 0.1 } }, { by: 1, parent: n + 5, change: { size: 0.1 } }, { by: 1, parent: "length", change: { size: 0.1 } },
    { by: 1, parent: w.species.find((s) => s.died !== null).id, change: { size: 0.1 } },
    { by: 1, parent: p.id, change: { size: 0.1 }, region: far }, { by: 1, parent: p.id, change: { size: 0.1 }, region: "0" },
    { by: 7, parent: p.id, change: { size: 0.1 } }]);
  assert.deepEqual(verdicts.map((v) => v.error ?? v.species),
    ["parent_extinct", "parent_extinct", "parent_extinct", "parent_extinct", "out_of_reach", "out_of_reach", n]);
  assert.equal(w.species[n].by, 7);
});

test("the random value and the designs both change the world", () => {
  const a = new World("s"), b = new World("s"), c = new World("s");
  a.step("00"); b.step("01"); c.step("00", [{ by: 1, parent: 0, change: { size: 0.5 } }]);
  assert.equal(new Set([a, b, c].map(digest)).size, 3);
});

test("the start script writes a world that loads", () => {
  const run = (...args) => execFileSync(process.execPath, [path("worker/start_world.mjs"), ...args], { encoding: "utf8", stdio: "pipe" });
  const sql = run("demo", "--epoch-seconds", "60", "--started-at", "1000");
  assert.equal(sql, run("demo", "--epoch-seconds", "60", "--started-at", "1000"));
  assert.match(sql, /INSERT INTO worlds VALUES \('demo', 'demo', 'running', 1000, 60, 0,/);
  for (const bad of [[], ["a b"], ["x'"], ["x", "--epoch-seconds", "5"]]) assert.throws(() => run(...bad));
});

test("a design is found in the answer of a chat", () => {
  const is = (text, design) => assert.deepEqual(findDesign(text), { design }, text);
  const a = { parent: 4, change: { size: 0.5, add: "eyes" }, region: 7 };
  is(JSON.stringify(a), a);
  is("Sure! {not json}\n```json\n" + JSON.stringify(a, null, 2) + "\n```\nIt {really} fills an opening.", a);
  is('{"parent": 1, "change": {"size": 1}} or, better: {"parent": 4, "change": {"size": +0.5, "add": "eyes",}, "region": 7,}', a);
  is("{\u201cparent\u201d: 4,\u00a0\u201cchange\u201d: {\u201csize\u201d: -1}}", { parent: 4, change: { size: -1 }, region: null });
  is('{"design": {"parent": 4, "change": {"size": -1}, "name": "Bobby"}}', { parent: 4, change: { size: -1 }, region: null }); // no text of a contributor is sent
  for (const text of ["", "no idea", "{", "}{", '{"change": {"size": 1}}', '{"parent": "4", "change": {}}', '{"parent": -1}', '{"parent": 0.5}', "{".repeat(50_000), "{}".repeat(25_000), "x".repeat(50_001)]) {
    assert.equal(findDesign(text).error, "no_design", text.slice(0, 40));
  }
});

test("the prompt holds a world that a chat can design for, and stays short", () => {
  for (const w of [new World("fresh"), play("prompt", 400, 1)]) {
    const state = JSON.parse(JSON.stringify(w.save())), text = prompt(state), parents = [...text.matchAll(/^\S.*? \((\d+)\): .*; mass /gm)].map((m) => Number(m[1]));
    assert.ok(text.length < 20_000, `${text.length} characters`);
    assert.doesNotMatch(text, /undefined|NaN|\[object/);
    assert.ok(parents.length >= 2 && parents.every((id) => w.species[id].died === null));
    for (const guild of [0, 1, 2]) assert.equal(parents.some((id) => w.species[id].t.guild === guild), w.alive.some((s) => s.t.guild === guild));
    for (const id of parents) for (const x of openTo(w.species[id].t, w.around(w.species[id]))) assert.ok(text.includes(`\n${x}: `), x);
    const { design: example } = findDesign(text); // the form it shows is a legal design
    assert.equal(start(state, example).error, undefined);
    assert.equal(JSON.stringify(w.save()), JSON.stringify(state), "reading changes nothing");
    assert.ok(look(w).length > 3 && options(w, w.alive[0]).length > 5);
  }
});

test("a trial agrees with the Desk on what is allowed, and counts its futures", () => {
  const w = play("trial", 60, 1), state = w.save(), p = w.alive[0], good = { parent: p.id, change: { size: p.t.size > 5 ? -0.2 : 0.2 } };
  for (const bad of [{ parent: p.id, change: { size: 9 } }, { parent: 99999, change: { size: 1 } }, { parent: "length", change: { size: 1 } }, { ...good, region: 99 }]) {
    assert.equal(start(state, bad).error, World.restore(state).accept([{ by: 1, ...bad }])[0].error);
  }
  assert.equal(start(state, good).lines.length, 4);
  let ran = 0;
  const all = futures(state, good, { runs: 9, epochs: 12, onRun: (n) => { ran = n; } });
  assert.deepEqual([ran, all.runs, all.epochs], [9, 9, 12]);
  assert.ok(all.alive >= 0 && all.alive <= 9 && all.life >= 1 && all.life <= 12);
  assert.equal(futures(state, good, { runs: 40, epochs: 5, seconds: 0 }).runs, 8, "a slow machine stops early");
});

test("accounts are named by what they are", () => {
  for (const [handle, name] of [["alice", "@alice"], ["google:7", "Google user 7"], ["renamed:12", "GitHub user 12"]]) assert.equal(person(handle), name);
});

test("the page has every element its scripts fill", () => {
  const html = readFileSync(path("worker/public/world.html"), "utf8"), ids = [...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const file of ["app.js", "play.js"]) {
    const code = readFileSync(path(`worker/public/world/${file}`), "utf8");
    for (const [, id] of code.matchAll(/(?:\$|note|copy)\((?:[^"()]*, )?"([\w-]+)"/g)) assert.ok(ids.includes(id), `${file}: ${id}`);
  }
});

test("three designs to start from follow the rules, whatever the world looks like", () => {
  const w = new World("starters");
  for (let i = 0; i < 160; i++) {
    if (i % 40 === 0) {
      const state = w.save(), found = starters(state);
      assert.deepEqual(found, starters(state));
      assert.equal(new Set(found.map((x) => x.design.parent)).size, found.length);
      for (const x of found) {
        assert.equal(start(state, x.design).error, undefined);
        assert.deepEqual(findDesign(JSON.stringify(x.design)).design, { region: null, ...x.design });
      }
      // Now and then everything is eaten by somebody. Then the first is missing, and its card says so.
      if (i) assert.deepEqual(found.map((x) => x.kind).filter((kind) => kind !== "eat"), ["move", "part"]);
    }
    w.step(i.toString(16).padStart(64, "0"));
  }
});

test("the page shows the planet before the form, and the three designs before the tabs", () => {
  const html = readFileSync(path("worker/public/world.html"), "utf8"), at = ["<h1>", 'id="map"', 'id="replay"', 'id="join"', 'id="starters"', 'id="ways"'].map((x) => html.indexOf(x));
  assert.ok(at.every((x, i) => x > (at[i - 1] ?? 0)), at.join(" "));
});
