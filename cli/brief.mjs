#!/usr/bin/env node
// One assignment for an agent that is about to work on a cause: which task, which track, the
// number to beat, the report to continue and what not to repeat. Needs Node 22.13 or later.
//   node cli/brief.mjs CAUSE [--track attack|research|audit] [--task ID] [--me LOGIN] [--json]
//
// The rules are in worker/public/brief.js, which the page of a cause uses too: no model, no sign-in,
// and nothing is sent but three GET requests. It reads /api/cause (/api/hutter for hutter),
// /api/reports and /api/working, and causes/CAUSE/notes.json of this clone (for hutter:
// worker/public/hutter/site.json).
// Exit code: 0 a brief was printed, 1 the cause has no open main task or the Desk gave no answer, 2 usage.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CHOICES, DESK, assign, text } from "../worker/public/brief.js";
import { recommend } from "../worker/public/hutter/tracks.js";

export * from "../worker/public/brief.js";

async function get(url) {
  const reply = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(20_000) });
  if (!reply.ok) throw new Error(`${url} answered ${reply.status}`);
  return reply.json();
}

export async function main(argv) {
  let a;
  try {
    a = parseArgs({ args: argv, allowPositionals: true, options: {
      track: { type: "string" }, task: { type: "string" }, me: { type: "string" }, json: { type: "boolean" }, desk: { type: "string", default: DESK },
    } });
  } catch (err) { a = { error: err.message }; }
  const slug = a.positionals?.[0];
  if (a.error || a.positionals.length !== 1 || !/^[a-z0-9-]{1,40}$/.test(slug) || (a.values.track && !CHOICES.includes(a.values.track))) {
    console.error(`${a.error ? `${a.error}\n` : ""}usage: node cli/brief.mjs CAUSE [--track ${CHOICES.join("|")}] [--task ID] [--me LOGIN] [--json]`);
    return 2;
  }
  const desk = a.values.desk.replace(/\/+$/, ""), now = Math.floor(Date.now() / 1000);
  let cause;
  try { cause = await get(slug === "hutter" ? `${desk}/api/hutter` : `${desk}/api/cause?slug=${slug}`); } catch (err) {
    console.error(`No brief: ${err.message}. Go on with step 2 of the track's guide.`);
    return 1;
  }
  // Without these two a brief is still worth having, so it says what is missing and goes on.
  const missing = [];
  const or = (what, empty) => (err) => (missing.push(`${what} (${err.message})`), empty);
  const [reports, working] = await Promise.all([
    get(`${desk}/api/reports?cause=${slug}`).catch(or("reports", { reports: [] })),
    get(`${desk}/api/working`).catch(or("who is at work", { working: [] })),
  ]);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const file = slug === "hutter" ? join(root, "worker", "public", "hutter", "site.json") : join(root, "causes", slug, "notes.json");
  const notes = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  // Hutter's page chooses its track by the sizes of the last entries. The brief says the same.
  const main = cause.tasks.find((t) => !t.warmup), opened = Date.parse(notes.opened) / 1000;
  const advice = slug === "hutter" && main && opened && !a.values.task
    ? recommend(main, (cause.history ?? []).filter((h) => h.task_id === main.id), opened, now) : null;
  let brief;
  try {
    brief = assign({ cause: slug, tasks: cause.tasks, history: cause.history, reports: reports.reports,
      working: working.working.filter((w) => w.cause === slug), hereSeconds: working.here_seconds,
      notes, track: a.values.track ?? null, task: a.values.task ?? null, me: a.values.me ?? "", advice, now });
  } catch (err) { console.error(err.message); return 2; }
  if (!brief) { console.error(`${slug} has no open main task.`); return 1; }
  if (a.values.json) console.log(JSON.stringify({ ...brief, missing }, null, 1));
  else process.stdout.write(text(brief, { desk, now }) + (missing.length ? `\nNot loaded, so left out: ${missing.join("; ")}.\n` : ""));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
