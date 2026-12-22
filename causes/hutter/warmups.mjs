// Writes the target files of the warm-up tasks.
//   node causes/hutter/warmups.mjs OUT_DIR [weights.bin]
// weights.bin is the target of hutter-weights-1; only warmup-3-weights needs it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./verify.mjs";

// Byte i is i * i / 256, rounded down, modulo 256.
function squares() {
  return Buffer.from(Array.from({ length: 65536 }, (_, i) => Math.floor((i * i) / 256) % 256));
}

// 256 rows of 256 cells and a line feed. Row 0 has one live cell, at column 128.
// A cell's next state is bit (4 * left + 2 * itself + right) of 110; edges wrap.
function rule110() {
  let row = Array.from({ length: 256 }, (_, i) => (i === 128 ? 1 : 0));
  let text = "";
  for (let y = 0; y < 256; y++) {
    text += `${row.join("")}\n`;
    row = row.map((c, i) => (110 >> (4 * row[(i + 255) % 256] + 2 * c + row[(i + 1) % 256])) & 1);
  }
  return Buffer.from(text);
}

// The first layer's query projection: 192 x 192 weights, one int8 each.
const slice = (weights) => weights.subarray(173496, 173496 + 192 * 192);

const [dir, weightsPath] = process.argv.slice(2);
if (!dir) {
  console.error("usage: warmups.mjs OUT_DIR [weights.bin]");
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
const targets = { "warmup-1-squares": squares(), "warmup-2-rule110": rule110() };
if (weightsPath) targets["warmup-3-weights"] = slice(readFileSync(weightsPath));
for (const [id, data] of Object.entries(targets)) {
  const task = JSON.parse(readFileSync(new URL(`./tasks/${id}.json`, import.meta.url), "utf8"));
  if (data.length !== task.target_bytes || sha256(data) !== task.target_sha256) {
    throw new Error(`${id}: the file does not match the task${id === "warmup-3-weights" ? "; is weights.bin right?" : ""}`);
  }
  writeFileSync(join(dir, `${id}.bin`), data);
  console.log(`${id}.bin  ${data.length} bytes`);
}
