// Frontier: the five models, the verifier, the page and the command line. node --test tests/test_frontier.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_BYTES, Rejected, VERIFIER_VERSION, checkTask, verify } from "../causes/frontier/verify.mjs";
import { ARK, DOSE, DRIVE, PROBLEMS, REWILD, Rng, THERAPY, VERSIONS, beats, driveSize, evaluate, rewildRoom } from "../worker/public/frontier/engine.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(file(path), "utf8");
const IDS = Object.keys(PROBLEMS);
const TASKS = Object.fromEntries(IDS.map((id) => [id, JSON.parse(read(`causes/frontier/tasks/${id}-1.json`))]));
const bytesOf = (strategy) => Buffer.from(`${JSON.stringify(strategy)}\n`);
const cli = (...args) => spawnSync(process.execPath, [file("cli/frontier.mjs"), ...args], { encoding: "utf8" });
const code = (id, value) => {
  try { verify(TASKS[id], Buffer.from(typeof value === "string" ? value : JSON.stringify(value))); } catch (err) { assert.ok(err instanceof Rejected, err.stack); return err.code; }
  return null;
};
const edit = (id, change) => { const copy = structuredClone(PROBLEMS[id].baseline); change(copy); return copy; };

// The starting score of every problem and the hash of its whole result. A change here means that the
// problem computes something else: it needs a new version and a new task, not a new number in this list.
const GOLDEN = {
  "ark-founders": [16212, "71611327f5a070b97d4c0b1f15427a2f15e46396444cec72d80b3499a59c2f09"],
  "drive-spread": [11310, "e10f4f02dd7eeba6514385f30c6345968fed7cb583d9f35aebeaeb00879ef266"],
  "dose-schedule": [1774, "00b269fe6b5393d0a529c70e7c412837aaa5d0369cf84a524d78e0b103342564"],
  "adaptive-therapy": [2162, "4738abf04ee182311c906c41bc2fb0627bcf1f726163369d957db8bb86c43e31"],
  "rewild-release": [58048, "5990dac99b51ca8f9d270db21a6478b9b13b28ada32be65d6504a32a2eb93eb3"],
};
// One strategy for each problem that is better than its start, so that no start is the best there is.
const BETTER = {
  "ark-founders": [{ founders: 12, plan: [{ from: 1, pairing: "least-related", limit: 500, children: 4 }] }, 12214],
  "drive-spread": [{ releases: Array.from({ length: 8 }, (_, deme) => ({ generation: 1, deme, count: 6 })) }, 12320],
  "dose-schedule": [{ doses: Array.from({ length: 120 }, (_, t) => (t % 3 ? 0 : 4)) }, 3782],
  "adaptive-therapy": [{ while_off: "0000000000000011", while_on: "0000000000000011" }, 7439],
  "rewild-release": [{ releases: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 60] }, 96052],
};

test("the engine uses nothing whose last bit depends on the machine", () => {
  const source = read("worker/public/frontier/engine.js").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(source, /Math\.(?!floor\b|imul\b|min\b)\w+|\*\*|Date|toFixed|toPrecision|\.sort\(|\bimport\b/);
  assert.deepEqual(Object.keys(VERSIONS), IDS);
  for (const id of IDS) assert.equal(VERSIONS[id], `${id}/1`);
  for (const constants of [ARK, DRIVE, DOSE, THERAPY, REWILD]) assert.ok(Object.isFrozen(constants));
  const a = new Rng("x"), b = new Rng("x"), c = new Rng("y");
  const draw = (rng) => Array.from({ length: 5 }, () => rng.u32());
  assert.deepEqual(draw(a), draw(b));
  assert.notDeepEqual(draw(new Rng("x")), draw(c));
  assert.deepEqual(Array.from({ length: 4 }, () => new Rng("frontier").below(1000)), [206, 206, 206, 206]);
});

for (const id of IDS) {
  test(`${id}: the start has its pinned score and hash, twice`, () => {
    const strategy = PROBLEMS[id].baseline, [score, hash] = GOLDEN[id];
    assert.deepEqual(JSON.parse(read(`causes/frontier/baselines/${id}.json`)), strategy);
    const first = verify(TASKS[id], bytesOf(strategy)), second = verify(TASKS[id], bytesOf(structuredClone(strategy)));
    assert.equal(first.result_json, second.result_json);
    assert.equal(first.state_hash, second.state_hash);
    assert.equal(first.state_hash, hash);
    assert.equal(first.result.score, score);
    assert.equal(TASKS[id].baseline_score, score);
    assert.equal(first.result.runs, PROBLEMS[id].runs);
    assert.equal(first.result.verifier_version, VERIFIER_VERSION);
    assert.equal(first.verdict, "no_gain");
    assert.equal(verify({ ...TASKS[id], id: `warmup-${id}` }, bytesOf(strategy)).verdict, "reached");
    for (const value of Object.values(first.result)) assert.ok(typeof value === "string" || Number.isSafeInteger(value));
  });

  test(`${id}: a better strategy improves, and a run does not depend on the others`, () => {
    const [strategy, score] = BETTER[id], out = verify(TASKS[id], bytesOf(strategy));
    assert.equal(out.result.score, score);
    assert.ok(beats(id, score, GOLDEN[id][0]));
    assert.equal(out.verdict, "improves");
    assert.notEqual(out.state_hash, GOLDEN[id][1]);
    const all = evaluate(id, strategy).outcomes;
    assert.deepEqual(evaluate(id, strategy, 3).outcomes, all.slice(0, 3));
    assert.deepEqual(PROBLEMS[id].play(strategy, 7), all[7]);
  });
}

test("files that are not strategies are refused with a reason", () => {
  assert.equal(code("ark-founders", "{"), "bad_json");
  assert.equal(code("ark-founders", " ".repeat(MAX_BYTES + 1)), "too_large");
  for (const id of IDS) {
    for (const value of ["null", "7", '"x"', "[]"]) assert.equal(code(id, value), "not_an_object", id);
    assert.equal(code(id, { ...PROBLEMS[id].baseline, extra: 1 }), "wrong_fields", id);
    assert.equal(code(id, {}), "wrong_fields", id);
    assert.equal(code(id, PROBLEMS[id].baseline), null, id);
  }
  const ark = (change) => code("ark-founders", edit("ark-founders", change));
  assert.equal(ark((s) => { s.founders = 1; }), "founders_out_of_range");
  assert.equal(ark((s) => { s.founders = 81; }), "founders_out_of_range");
  assert.equal(ark((s) => { s.founders = 10.5; }), "founders_out_of_range");
  assert.equal(ark((s) => { s.plan = []; }), "wrong_length");
  assert.equal(ark((s) => { s.plan[0].from = 2; }), "phases_out_of_order");
  assert.equal(ark((s) => { s.plan.push({ ...s.plan[0] }); }), "phases_out_of_order");
  assert.equal(ark((s) => { s.plan[0].pairing = "best"; }), "unknown_pairing");
  assert.equal(ark((s) => { s.plan[0].children = 5; }), "phase_out_of_range");
  assert.equal(ark((s) => { s.plan[0].limit = -1; }), "phase_out_of_range");
  assert.equal(ark((s) => { s.plan[0].more = 1; }), "wrong_fields");
  const drive = (releases) => code("drive-spread", { releases });
  assert.equal(drive([]), "wrong_length");
  assert.equal(drive([{ generation: 1, deme: 0, count: 49 }]), "release_out_of_range");
  assert.equal(drive([{ generation: 0, deme: 0, count: 1 }]), "release_out_of_range");
  assert.equal(drive([{ generation: 1, deme: 8, count: 1 }]), "release_out_of_range");
  assert.equal(drive([{ generation: 1, deme: 0, count: 30 }, { generation: 2, deme: 0, count: 19 }]), "over_budget");
  assert.equal(drive([{ generation: 2, deme: 0, count: 1 }, { generation: 1, deme: 0, count: 1 }]), "releases_out_of_order");
  assert.equal(drive([{ generation: 1, deme: 0, count: 1 }, { generation: 1, deme: 0, count: 1 }]), "releases_out_of_order");
  assert.equal(drive(Array.from({ length: 13 }, (_, i) => ({ generation: i + 1, deme: 0, count: 1 }))), "wrong_length");
  const dose = (doses) => code("dose-schedule", { doses });
  assert.equal(dose(Array(119).fill(1)), "wrong_length");
  assert.equal(dose(Array(120).fill(5)), "dose_out_of_range");
  assert.equal(dose(Array(120).fill(1.5)), "dose_out_of_range");
  assert.equal(dose(Array(120).fill(2)), "over_budget");
  assert.equal(code("adaptive-therapy", { while_off: "1".repeat(15), while_on: "1".repeat(16) }), "rows_need_16_digits");
  assert.equal(code("adaptive-therapy", { while_off: "2".repeat(16), while_on: "1".repeat(16) }), "rows_need_16_digits");
  assert.equal(code("adaptive-therapy", { while_off: Array(16).fill(1), while_on: "1".repeat(16) }), "rows_need_16_digits");
  const wild = (releases) => code("rewild-release", { releases });
  assert.equal(wild(Array(14).fill(0)), "wrong_length");
  assert.equal(wild([11, ...Array(14).fill(0)]), "not_bred_yet");
  assert.equal(wild([...Array(14).fill(0), 61]), "release_out_of_range");
  assert.equal(wild([...Array(13).fill(0), 30, 31]), "not_bred_yet");
  assert.equal(wild(Array(15).fill(0)), "nothing_released");
  assert.equal(wild(Array(15).fill(-1)), "release_out_of_range");
});

test("a task names a problem and the version that it was made for", () => {
  assert.deepEqual(readdirSync(file("causes/frontier/tasks")).sort(), IDS.map((id) => `${id}-1.json`).sort());
  assert.deepEqual(readdirSync(file("causes/frontier/baselines")).sort(), IDS.map((id) => `${id}.json`).sort());
  assert.equal(existsSync(file("causes/frontier/cause.json")), false); // seed_hutter.mjs would read these tasks as Hutter tasks
  for (const id of IDS) {
    const task = TASKS[id];
    checkTask(task);
    assert.equal(task.id, `${id}-1`);
    for (const wrong of [{ ...task, problem_version: `${id}/2` }, { ...task, problem: "none" }, { ...task, baseline_score: 1.5 }, { ...task, extra: 1 }, { id: task.id }, null, []]) {
      assert.throws(() => checkTask(wrong), TypeError);
    }
  }
});

test("the models behave as their descriptions say", () => {
  const score = (id, strategy) => evaluate(id, strategy).score;
  // Too few founders do not last, and a population that does not last cannot win.
  assert.equal(score("ark-founders", edit("ark-founders", (s) => { s.founders = 2; })), 1000000);
  // Nobody is unrelated for long, so a habitat that forbids every related pair empties.
  assert.equal(score("ark-founders", edit("ark-founders", (s) => { s.plan[0].limit = 0; s.founders = 80; })), 1000000);
  // A drive that is never common holds no deme, and no dose or no drug fails at once.
  assert.ok(score("drive-spread", { releases: [{ generation: 60, deme: 0, count: 1 }] }) < 50);
  assert.ok(score("dose-schedule", { doses: Array(120).fill(0) }) < 400);
  assert.ok(score("adaptive-therapy", { while_off: "0".repeat(16), while_on: "0".repeat(16) }) < 400);
  assert.equal(evaluate("adaptive-therapy", PROBLEMS["adaptive-therapy"].baseline).steps_on_drug, GOLDEN["adaptive-therapy"][0]);
  assert.equal(score("rewild-release", { releases: [1, ...Array(14).fill(0)] }), 0);
  assert.deepEqual([driveSize(0, 0), driveSize(0, 5), driveSize(1, 3), driveSize(3, 2)], [300, 30, 30, 300]);
  assert.deepEqual([rewildRoom(0), rewildRoom(10), rewildRoom(20), rewildRoom(39)], [20, 70, 120, 120]);
});

test("the page, the guide and the README say what the files say", () => {
  const html = read("worker/public/frontier.html"), app = read("worker/public/frontier/app.js"), guide = read("worker/public/frontier/join.txt"), readme = read("causes/frontier/README.md");
  const ids = new Set([...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]));
  for (const [, id] of app.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.has(id), id);
  assert.deepEqual([...html.matchAll(/<section class="problem" id="([\w-]+)">\s*<h2>(.*?)<\/h2>/g)].map((m) => [m[1], m[2]]), IDS.map((id) => [id, PROBLEMS[id].title]));
  assert.deepEqual([...html.matchAll(/data-try="([\w-]+)"/g)].map((m) => m[1]), IDS);
  for (const id of IDS) {
    const start = TASKS[id].baseline_score;
    assert.ok(html.includes(`<span data-start="${id}">${start.toLocaleString("en-US")}</span>`), id);
    assert.ok(readme.includes(`| \`${id}-1\` | \`${VERSIONS[id]}\` | ${PROBLEMS[id].runs} | ${PROBLEMS[id].better} | ${start} |`), id);
    assert.match(guide, new RegExp(`^  ${id} .*${PROBLEMS[id].better} is better$`, "m"));
  }
  for (const [, example] of readme.matchAll(/```json\n(\{.*\})\n```/g)) JSON.parse(example);
  assert.deepEqual(JSON.parse(readme.match(/```json\n(\{"founders".*)\n/)[1]), PROBLEMS["ark-founders"].baseline);
  assert.deepEqual(JSON.parse(readme.match(/```json\n(\{"releases": \[\{.*)\n/)[1]), PROBLEMS["drive-spread"].baseline);
  assert.deepEqual(JSON.parse(readme.match(/```json\n(\{"releases": \[1.*)\n/)[1]), PROBLEMS["rewild-release"].baseline);
  assert.equal(code("adaptive-therapy", JSON.parse(readme.match(/```json\n(\{"while_off".*)\n/)[1])), null);
  // What the models are not has to be said wherever a score is shown.
  for (const text of [html, guide, readme]) {
    assert.match(text, /forecast/);
    assert.match(text, /advice/);
    assert.match(text, /allele frequencies\s+only/);
    assert.match(text, /illustrative\s+constants/);
    assert.match(text, /not\s+(?:open|collected)/i);
    assert.doesNotMatch(text.replace(/<[^>]+>/g, ""), /\?(?:\s|$)|breakthrough|cure[sd]?\b|world record|optimal treatment/i);
  }
  for (const [path] of guide.matchAll(/(?<![\w./-])(?:causes|cli|tests|worker)\/[\w./-]*\w/g)) assert.ok(existsSync(file(path)), path);
  assert.match(html, /<p class="badge" id="state">Not open yet<\/p>/);
});

test("the command line lists, scores and refuses nonsense", () => {
  const list = cli("list");
  assert.equal(list.status, 0, list.stderr);
  for (const id of IDS) assert.match(list.stdout, new RegExp(`^${id}  ${VERSIONS[id]}  ${PROBLEMS[id].runs} runs, ${PROBLEMS[id].better} is better, start ${TASKS[id].baseline_score}$`, "m"));
  assert.deepEqual(JSON.parse(cli("baseline", "rewild-release").stdout), PROBLEMS["rewild-release"].baseline);
  const scored = cli("score", "rewild-release", file("causes/frontier/baselines/rewild-release.json"));
  assert.equal(scored.status, 0, scored.stderr);
  assert.match(scored.stdout, /^\{"score":58048,"lasted":58,"mean_size":48\}\nNot better than the start of 58048 \(higher is better\)\.\n$/);
  const verified = spawnSync(process.execPath, [file("causes/frontier/verify.mjs"), "--task", file("causes/frontier/tasks/rewild-release-1.json"), "--strategy", file("causes/frontier/baselines/rewild-release.json")], { encoding: "utf8" });
  assert.equal(verified.status, 1);
  assert.equal(JSON.parse(verified.stdout).state_hash, GOLDEN["rewild-release"][1]);
  for (const args of [[], ["list", "x"], ["score"], ["score", "none", "x.json"], ["score", "rewild-release"], ["score", "rewild-release", file("no-such-file.json")], ["score", "ark-founders", file("causes/frontier/baselines/rewild-release.json")], ["try", "ark-founders"]]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});
