// The DNA cause: the files in the repository rebuild the target, and the numbers that the
// README publishes are those of the files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256, verify } from "../causes/hutter/verify.mjs";

const read = (path) => readFileSync(new URL(`../causes/dna/${path}`, import.meta.url));
const number = (n) => n.toLocaleString("en-US");

test("the DNA baseline is exact and has the published size", async () => {
  const task = JSON.parse(read("tasks/dna-chr21-1.json")), decoder = read("baseline/decoder.wasm"), blob = read("baseline/blob.bin");
  const { result } = await verify(task, decoder, blob);
  assert.equal(result.saved_bytes, 0);
  assert.ok(read("README.md").includes(`${number(decoder.length)} decoder + ${number(blob.length)} blob | ${number(task.baseline_bytes)}`));
});

test("the warm-up is the beginning of the target, and the README counts its bases", () => {
  const dir = mkdtempSync(join(tmpdir(), "dna-")), readme = read("README.md").toString();
  const rebuild = (id) => {
    const out = join(dir, id), task = JSON.parse(read(`tasks/${id}.json`));
    execFileSync(process.execPath, [fileURLToPath(new URL("../causes/dna/rebuild.mjs", import.meta.url)), out, id]);
    const data = readFileSync(out);
    assert.deepEqual([data.length, sha256(data)], [task.target_bytes, task.target_sha256]);
    return data;
  };
  try {
    const main = rebuild("dna-chr21-1"), start = rebuild("warmup-dna-16k");
    assert.ok(main.subarray(0, start.length).equals(start));
    const counts = new Array(256).fill(0);
    for (const b of main) counts[b]++;
    for (const base of "ACGT") assert.ok(readme.includes(`| ${base} | ${number(counts[base.charCodeAt(0)])} |`), base);
    assert.equal([..."ACGT"].reduce((n, b) => n + counts[b.charCodeAt(0)], 0), main.length);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
