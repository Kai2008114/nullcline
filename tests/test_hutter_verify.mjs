// node --test tests/test_hutter_verify.mjs
// The decoders are assembled by hand here, so no WebAssembly toolchain is needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Rejected, checkTask, verify } from "../causes/hutter/verify.mjs";

const VERIFY = fileURLToPath(new URL("../causes/hutter/verify.mjs", import.meta.url));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

function leb(n) {
  const out = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n = Math.floor(n / 128);
  } while (n > 0);
  return out;
}
const vec = (items) => [...leb(items.length), ...items.flat()];
const section = (id, body) => [id, ...leb(body.length), ...body];
const name = (s) => [...leb(s.length), ...Buffer.from(s)];
const func = (...code) => { const b = [0, ...code, 0x0b]; return [...leb(b.length), ...b]; };

const I32 = 0x7f;
const PTR = [0x41, 0x80, 0x08]; // i32.const 1024
const FILL = [ // memory.fill(1024, first blob byte, outLen); return 1024
  ...PTR, 0x20, 0, 0x2d, 0, 0, 0x20, 2, 0xfc, 0x0b, 0, ...PTR,
];

function decoder({ code = FILL, alloc = PTR, memory = [[1, 4, 16]], table, imports, extra = [] } = {}) {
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

const target = Buffer.alloc(100_000, 0x41);
const blob = Buffer.from("A");
const task = {
  id: "fixture-fill",
  target_sha256: sha256(target),
  target_bytes: target.length,
  baseline_bytes: 1000,
  copies: 2,
  max_memory_mib: 1,
  max_seconds: 20,
};
const rejects = (promise, code) =>
  assert.rejects(promise, (e) => e instanceof Rejected && e.code === code);

test("accepts an exact reproduction and measures it from the bytes", async () => {
  const d = decoder();
  const { result, result_json, state_hash } = await verify(task, d, blob);
  assert.equal(result.total_bytes, d.length + 1);
  assert.equal(result.saved_bytes, 2 * (1000 - d.length - 1));
  assert.equal(result.decoder_sha256, sha256(d));
  assert.equal(state_hash, sha256(result_json));
  assert.equal((await verify(task, d, blob)).state_hash, state_hash);
});

test("the hash depends on the task, not on its key order", async () => {
  const shuffled = Object.fromEntries(Object.entries(task).reverse());
  const base = (await verify(task, decoder(), blob)).state_hash;
  assert.equal((await verify(shuffled, decoder(), blob)).state_hash, base);
  assert.notEqual((await verify({ ...task, baseline_bytes: 999 }, decoder(), blob)).state_hash, base);
});

test("data hidden in a custom section still counts", async () => {
  const plain = decoder();
  const padded = decoder({ extra: section(0, [...name("x"), ...Array(500).fill(7)]) });
  const a = await verify(task, plain, blob);
  const b = await verify(task, padded, blob);
  assert.equal(b.result.total_bytes - a.result.total_bytes, padded.length - plain.length);
  assert.ok(padded.length - plain.length > 500);
});

test("rejects a corrupted blob", () => rejects(verify(task, decoder(), Buffer.from("B")), "wrong_output"));

test("rejects a target of the wrong length", () =>
  rejects(verify({ ...task, target_bytes: 99_999 }, decoder(), blob), "wrong_output"));

test("rejects imports", () => rejects(verify(task, decoder({ imports: true }), blob), "has_imports"));

test("rejects memory without a maximum, over the limit, shared, or repeated", async () => {
  for (const memory of [[[0, 4]], [[1, 4, 17]], [[3, 4, 16]], [[1, 4, 16], [1, 4, 16]], []]) {
    await rejects(verify(task, decoder({ memory }), blob), "memory_limit");
  }
});

test("limits tables", async () => {
  await verify(task, decoder({ table: [0x70, 1, 1, 1] }), blob);
  await rejects(verify(task, decoder({ table: [0x70, 0, 1] }), blob), "table_limit");
  await rejects(verify(task, decoder({ table: [0x70, 1, 1, ...leb(65537)] }), blob), "table_limit");
});

test("stops an endless loop", async () => {
  const loop = decoder({ code: [0x03, 0x40, 0x0c, 0, 0x0b, ...PTR] });
  const started = Date.now();
  await rejects(verify({ ...task, max_seconds: 1 }, loop, blob), "timeout");
  assert.ok(Date.now() - started < 10_000);
});

test("reports traps and pointers outside memory", async () => {
  await rejects(verify(task, decoder({ code: [0x00] }), blob), "decoder_trap");
  await rejects(verify(task, decoder({ code: [0x41, 0x7f] }), blob), "bad_pointer");
  await rejects(verify(task, decoder({ alloc: [0x41, 0x7f] }), blob), "bad_pointer");
});

test("rejects files that are not valid modules", async () => {
  const good = decoder();
  await rejects(verify(task, Buffer.from("not wasm"), blob), "bad_module");
  await rejects(verify(task, Buffer.alloc(0), blob), "bad_module");
  for (let n = 0; n < good.length; n += 7) {
    await assert.rejects(verify(task, good.subarray(0, n), blob), Rejected);
  }
});

test("rejects a submission larger than the target", () =>
  rejects(verify(task, decoder(), Buffer.alloc(target.length + 2 ** 20)), "too_large"));

test("rejects malformed task files", () => {
  for (const bad of [null, {}, { ...task, id: "../x" }, { ...task, copies: 0 },
    { ...task, target_sha256: "0" }, { ...task, max_seconds: 1e9 }]) {
    assert.throws(() => checkTask(bad), TypeError);
  }
});

test("published task files are valid and named after their id", () => {
  const dir = new URL("../causes/hutter/tasks/", import.meta.url);
  for (const file of readdirSync(dir)) {
    const published = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    checkTask(published);
    assert.equal(file, `${published.id}.json`);
  }
});

test("command line: verdict and exit code", () => {
  const dir = mkdtempSync(join(tmpdir(), "nc-hutter-"));
  try {
    const run = (t, b = blob) => {
      writeFileSync(join(dir, "t.json"), JSON.stringify(t));
      writeFileSync(join(dir, "d.wasm"), decoder());
      writeFileSync(join(dir, "b.bin"), b);
      const p = spawnSync(process.execPath, [VERIFY, "--task", join(dir, "t.json"),
        "--decoder", join(dir, "d.wasm"), "--blob", join(dir, "b.bin")], { encoding: "utf8" });
      return [p.status, p.stdout ? JSON.parse(p.stdout).verdict : p.stderr.trim()];
    };
    assert.deepEqual(run(task), [0, "improves"]);
    assert.deepEqual(run({ ...task, baseline_bytes: 10 }), [1, "no_gain"]);
    assert.deepEqual(run(task, Buffer.from("B")), [1, "rejected"]);
    assert.deepEqual(run({}), [2, "invalid task file"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
