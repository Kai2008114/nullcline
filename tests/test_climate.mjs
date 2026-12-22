// The climate cause: the files in the repository rebuild the target, and the
// published starting size is the real size of the baseline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verify } from "../causes/hutter/verify.mjs";

const read = (path) => readFileSync(new URL(`../causes/climate/${path}`, import.meta.url));

test("the climate baseline is exact and has the published size", async () => {
  const task = JSON.parse(read("tasks/climate-ushcn-1.json"));
  const { result } = await verify(task, read("baseline/decoder.wasm"), read("baseline/blob.bin"));
  assert.equal(result.saved_bytes, 0);
});
