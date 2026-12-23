// The climate cause: the files in the repository rebuild the target, and the
// published starting size is the real size of the baseline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256, verify } from "../causes/hutter/verify.mjs";

const read = (path) => readFileSync(new URL(`../causes/climate/${path}`, import.meta.url));

test("the climate baseline is exact and has the published size", async () => {
  const task = JSON.parse(read("tasks/climate-ushcn-1.json"));
  const { result } = await verify(task, read("baseline/decoder.wasm"), read("baseline/blob.bin"));
  assert.equal(result.saved_bytes, 0);
});

test("the warm-up's target is one station of the main target, and the README has its numbers", () => {
  const task = JSON.parse(read("tasks/warmup-ushcn-station.json")), dir = mkdtempSync(join(tmpdir(), "climate-")), out = join(dir, "station.bin");
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL("../causes/climate/rebuild.mjs", import.meta.url)), out, task.id]);
    const data = readFileSync(out), lines = data.toString("latin1").split("\n").slice(0, -1), readme = read("README.md").toString();
    assert.deepEqual([data.length, sha256(data)], [task.target_bytes, task.target_sha256]);
    assert.deepEqual([...new Set(lines.map((l) => l.slice(0, 11)))], ["USH00381549"]);
    for (const text of [`${lines.length} of the target's lines`, data.length.toLocaleString("en-US"), `at most ${(task.baseline_bytes - 1).toLocaleString("en-US")} bytes`]) {
      assert.ok(readme.includes(text), text);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
