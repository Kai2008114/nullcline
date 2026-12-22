// Rewrites worker/seed_hutter.sql from causes/hutter/tasks/*.json.
//   node worker/seed_hutter.mjs
// A published task never changes: a changed file only takes effect under a new id.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { canonicalJson, checkTask, sha256 } from "../causes/hutter/verify.mjs";

const dir = new URL("../causes/hutter/tasks/", import.meta.url);
const rows = readdirSync(dir).sort().map((file) => {
  const task = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  checkTask(task); // also limits every value to characters that are safe to quote
  if (Object.keys(task).length !== 7) throw new TypeError(`${file}: unknown field`);
  const text = canonicalJson(task);
  return `INSERT OR IGNORE INTO hutter_tasks VALUES ('${task.id}', '${text}', '${sha256(text)}', `
    + `${task.baseline_bytes}, ${task.copies});\n`;
});
writeFileSync(new URL("./seed_hutter.sql", import.meta.url), rows.join(""));
