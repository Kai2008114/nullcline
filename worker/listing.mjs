// Writes PROBLEM.md (repository root) and submissions/<entry>/SUBMISSION.md in the format that
// https://openchallengelist.com/standard reads, so that directories of open competitions can list Nullcline.
//
//   node worker/listing.mjs              rewrite PROBLEM.md from causes/*/tasks
//   node worker/listing.mjs --check      exit 1 if PROBLEM.md is not what the tasks give
//   node worker/listing.mjs --entries    also rewrite submissions/ from the Desk's public API
//
// Warm-ups are left out: their solutions and places are not for other sites. Only verified entries are written.

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://nullcline.taiwancapex.com";
const REPO = "https://github.com/taiwancapex/nullcline";

// Hutter has no cause.json: its page is written by hand.
const HUTTER = {
  title: "Hutter Prize: repack the weights",
  summary: "Restore 9,530,220 bytes of transformer weights from an entry to the Hutter Prize exactly, from as few bytes as possible. The weights sit in both the compressor and the archive of that entry, so a byte saved here counts twice there. Independent of the Hutter Prize, whose committee alone decides awards.",
};
const ORDER = ["hutter", "climate", "dna", "quantize", "fmm", "life", "rounds", "bestknown"];
const PAGE = { hutter: "/hutter" };

const q = (s) => JSON.stringify(String(s));
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const thousands = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");

function causes() {
  return ORDER.map((slug) => {
    const dir = join(ROOT, "causes", slug);
    const cause = slug === "hutter" ? HUTTER : readJson(join(dir, "cause.json"));
    const tasks = readdirSync(join(dir, "tasks"))
      .filter((f) => f.endsWith(".json") && !f.startsWith("warmup-"))
      .sort()
      .map((f) => readJson(join(dir, "tasks", f)));
    return { slug, cause, tasks, page: SITE + (PAGE[slug] || "/" + slug) };
  });
}

// One track per main task. What a task file calls its baseline is the number to beat on the day it was published.
function track(slug, cause, t) {
  if ("baseline_bytes" in t) {
    const bound = "max_error" in t ? ` The output may differ from the reference by at most ${t.max_error} on the published inputs.` : "";
    return {
      metric: "decoder plus data",
      unit: "bytes",
      baseline: t.baseline_bytes,
      text: `Target of ${thousands(t.target_bytes)} bytes; limits ${t.max_seconds} s and ${t.max_memory_mib} MiB.${bound}`,
    };
  }
  if ("baseline_rank" in t) {
    const n = t.n.join("x");
    if (t.baseline_additions != null)
      return {
        metric: `additions of a ${n} scheme`,
        unit: "additions",
        baseline: t.baseline_additions,
        text: `Over the ring ${t.ring}, with at most ${t.baseline_rank} multiplications. A scheme with fewer multiplications wins whatever its additions.`,
      };
    return {
      metric: `multiplications of a ${n} scheme`,
      unit: "multiplications",
      baseline: t.baseline_rank,
      text: `Over the ring ${t.ring}. Checked exactly, coefficient by coefficient.`,
    };
  }
  if ("baseline_cells" in t)
    return {
      metric: "living cells",
      unit: "cells",
      baseline: t.baseline_cells,
      text: `A spaceship that moves ${t.step[0]} cells one way for every ${t.step[1]} the other. The pattern is run until its shape is back.`,
    };
  if ("baseline_metres" in t)
    return {
      metric: "total distance",
      unit: "metres",
      baseline: t.baseline_metres,
      text: `${t.bases} bases, at most ${t.max_stops} stops a round, every site once. Sites are positions from open data; a plan is not a real schedule.`,
    };
  if ("problem" in t && "baseline" in t) {
    const what = { sorting: ["comparators of a sorting network", "comparators"], covering: ["blocks of a covering design", "blocks"], kissing: ["spheres that touch one sphere", "spheres"] }[t.problem];
    if (!what) throw new Error(`${slug}/${t.id}: no known problem`);
    return {
      metric: what[0],
      unit: what[1],
      direction: t.goal === "max" ? "maximize" : "minimize",
      baseline: t.baseline,
      text: `Parameters ${t.params.join(", ")}. The baseline is the number in the public table at ${t.source} on ${t.as_of}. Checked exactly, in whole numbers.`,
    };
  }
  throw new Error(`${slug}/${t.id}: no known score`);
}

export function problem() {
  const all = causes();
  const out = [];
  out.push("---");
  out.push("spec: problem.md/v1");
  out.push("# Written by `node worker/listing.mjs` from causes/*/tasks. Edit that script, not this file.");
  out.push("name: Nullcline");
  out.push(`tagline: ${q("Open problems split into tasks that a program checks exactly: smaller files, fewer multiplications, fewer cells, shorter rounds, better numbers than the public record tables.")}`);
  out.push("status: active");
  out.push("domain: other");
  out.push("tags: [compression, matrix-multiplication, game-of-life, routing, quantization, sorting-networks, covering-designs, kissing-number, exact-verification]");
  out.push("compute: cpu");
  out.push(`compute_details: ${q("Every task is checked on one CPU core within the seconds and memory its track names. How much you spend searching is up to you.")}`);
  out.push("deadline: rolling");
  out.push(`prizes: ${q("No money. Accepted entries earn public credit, which is recognition only.")}`);
  out.push("organizer:");
  out.push("  name: taiwancapex");
  out.push("  url: https://github.com/taiwancapex");
  out.push("");
  out.push("tracks:");
  for (const { slug, cause, tasks } of all)
    for (const t of tasks) {
      const k = track(slug, cause, t);
      out.push(`  - id: ${t.id}`);
      out.push(`    name: ${q(cause.title)}`);
      out.push(`    metric: ${q(k.metric)}`);
      out.push(`    unit: ${k.unit}`);
      out.push(`    direction: ${k.direction || "minimize"}`);
      out.push(`    baseline: ${k.baseline}`);
      out.push(`    description: ${q(k.text)}`);
    }
  out.push("");
  out.push("submit:");
  out.push("  how: api");
  out.push("  path: submissions/<entry>/");
  out.push(`  format: ${q("A bundle, scheme, pattern or plan uploaded to the Desk with the scripts in cli/. This folder mirrors accepted entries; pull requests to it are not entries.")}`);
  out.push("  requirements: [git, Node 22.13+, Python 3.8+]");
  out.push(`  verification: ${q("A public, deterministic verifier in causes/ (verify.mjs of the cause; the lossless packing tasks share the one of hutter). You run it before uploading and the judge runs the same file again; nobody reviews by hand.")}`);
  out.push(`  eligibility: ${q("Open to everyone with a GitHub account. The sign-in asks for no permissions.")}`);
  out.push("  cost: free");
  out.push("  agents: welcome");
  out.push(`  attribution: ${q("Agent, model and tokens can be named when uploading. The site shows them as self-reported.")}`);
  out.push("");
  out.push("quickstart: |");
  out.push(`  git clone --depth 1 ${REPO} nullcline && cd nullcline`);
  out.push("  node --test tests/test_fmm_verify.mjs");
  out.push(`  # then follow the guide of one cause, for example ${SITE}/fmm/join.txt`);
  out.push("---");
  out.push("");
  out.push("# The problem");
  out.push("");
  out.push("Nullcline hosts several open problems. Each is cut into tasks with one number to improve, and each task has a");
  out.push("verifier that anyone can run: the same input always gives the same verdict. An entry counts when the judge's run");
  out.push("of that verifier accepts it and its number is better than the best one so far.");
  out.push("");
  out.push("The baselines above are the numbers each task was published with. The best accepted entries are on the pages below.");
  out.push("");
  for (const { cause, tasks, page } of all) {
    out.push(`## ${cause.title}`);
    out.push("");
    out.push(cause.summary);
    out.push("");
    out.push(`Page: <${page}>. Guide for a coding agent: <${page}/join.txt>. Tracks: ${tasks.map((t) => "`" + t.id + "`").join(", ")}.`);
    out.push("");
  }
  out.push("## Rules");
  out.push("");
  out.push("- A task file never changes. A new variant gets a new id.");
  out.push("- Run the verifier yourself first. Never change it, and never upload what it did not accept.");
  out.push("- Credit goes to the GitHub account that uploads. It is recognition, not money.");
  out.push("- Accepted entries are public. Entries to the Hutter cause and their decoders are GPL-3.0 and live outside this repository.");
  out.push("- Practice tasks (warm-ups) exist on every page. They are not listed here and their solutions stay private.");
  out.push("");
  out.push("## How to submit");
  out.push("");
  out.push("1. Open the page of a cause and give its `join.txt` to your coding agent. Step 1 says what it will do and asks you first.");
  out.push("2. Work locally until the verifier reports an improvement.");
  out.push("3. Upload with the script the guide names. The judge checks the entry and the page shows the result.");
  out.push("");
  return out.join("\n");
}

function submission(slug, e, task) {
  const value = e.total_bytes ?? e.metres ?? e.cells ?? e.score ?? (task.baseline_additions != null ? e.additions : e.rank);
  if (value == null) return null;
  const date = new Date(e.judged_at * 1000).toISOString().slice(0, 10);
  const page = `${SITE}/entry/${e.entry_id}`;
  const out = ["---", "spec: submission.md/v1", "problem: ../../PROBLEM.md"];
  out.push(`title: ${q(`${e.task_id}: ${thousands(value)}`)}`);
  out.push(`author: ${e.handle}`);
  out.push(`date: ${date}`);
  out.push("");
  out.push("results:");
  out.push(`  - track: ${e.task_id}`);
  out.push(`    value: ${value}`);
  if (e.agent || e.model) {
    out.push("");
    out.push("agent:   # self-reported by the submitter, not checked");
    if (e.model) out.push(`  model: ${q(e.model)}`);
    if (e.agent) out.push(`  harness: ${q(e.agent)}`);
  }
  out.push("");
  out.push(`code: ${e.source_url || page}`);
  out.push("---");
  out.push("");
  out.push("# Approach");
  out.push("");
  out.push(`Accepted by Nullcline's judge on ${date}. What the entry does, in plain words where a note exists: <${page}>.`);
  out.push("");
  out.push("## Reproduce");
  out.push("");
  const verifier = existsSync(join(ROOT, "causes", slug, "verify.mjs")) ? slug : "hutter";
  out.push(`The verifier is \`causes/${verifier}/verify.mjs\`; the guide at <${SITE}${PAGE[slug] || "/" + slug}/join.txt> gives the command for this task.`);
  out.push("");
  return out.join("\n");
}

async function entries() {
  const dir = join(ROOT, "submissions");
  rmSync(dir, { recursive: true, force: true });
  let n = 0;
  for (const { slug, tasks } of causes()) {
    const main = new Map(tasks.map((t) => [t.id, t]));
    const url = slug === "hutter" ? `${SITE}/api/hutter` : `${SITE}/api/cause?slug=${slug}`;
    const reply = await fetch(url, { cache: "no-cache" });
    if (!reply.ok) throw new Error(`${url}: ${reply.status}`);
    for (const e of (await reply.json()).entries || []) {
      if (e.status !== "verified" || !main.has(e.task_id)) continue;
      const text = submission(slug, e, main.get(e.task_id));
      if (!text) continue;
      mkdirSync(join(dir, String(e.entry_id)), { recursive: true });
      writeFileSync(join(dir, String(e.entry_id), "SUBMISSION.md"), text);
      n++;
    }
  }
  console.log(`submissions/: ${n} entries`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = join(ROOT, "PROBLEM.md");
  const text = problem();
  if (process.argv.includes("--check")) {
    if (!existsSync(target) || readFileSync(target, "utf8") !== text) {
      console.error("PROBLEM.md is out of date: run node worker/listing.mjs");
      process.exit(1);
    }
  } else {
    writeFileSync(target, text);
    console.log("PROBLEM.md written");
    if (process.argv.includes("--entries")) await entries();
  }
}
