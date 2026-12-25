// Which track the Hutter page suggests, and that every track has its guide.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { causeMove, hutterMove, simMove } from "../worker/public/next.js";
import { TRACKS, recommend, recommendCause } from "../worker/public/hutter/tracks.js";

const HOUR = 3600, OPENED = 1_000_000, BASE = 1_000_000;
// Each entry is [hours after opening, total bytes].
const pick = (hours, ...entries) => recommend({ baseline_bytes: BASE },
  entries.map(([h, total_bytes]) => ({ judged_at: OPENED + h * HOUR, total_bytes })), OPENED, OPENED + hours * HOUR)[0];

test("suggests a track from the public numbers", () => {
  assert.equal(pick(1), "attack");
  assert.equal(pick(47.9), "attack");
  assert.equal(pick(48), "research"); // open for two days without an entry
  assert.equal(pick(11, [10, 995_000]), "attack");
  assert.equal(pick(11, [10, 990_000]), "audit"); // 1% in one step
  assert.equal(pick(34, [10, 990_000]), "attack"); // a day later
  assert.equal(pick(58, [10, 990_000]), "research");
  assert.equal(pick(11, [8, 999_900], [9, 999_800], [10, 999_700]), "research"); // three small steps
  assert.equal(pick(11, [9, 999_900], [10, 999_800]), "attack");
  assert.equal(pick(11, [7, 999_900], [8, 999_800], [9, 999_700], [10, 995_000]), "attack");
});

test("the line at the top of a page states only what is open", () => {
  const cells = (waiting, verified = 0) => [{ kind: "compute", total: 100, verified, waiting }, { kind: "evidence", total: 9, verified: 0, waiting: 9 }];
  assert.match(simMove(cells(27)), /^27 cells have one result and wait/);
  assert.match(simMove(cells(1)), /^1 cell has one result and waits/);
  assert.match(simMove(cells(0, 60)), /^40 cells have no result/);
  assert.equal(simMove(cells(0, 100)), "");
  const task = (solvers, extra = {}) => ({ solvers, warmup: false, ...extra }), warmup = { solvers: 0, warmup: true };
  assert.equal(causeMove([task(0), task(0), warmup]),
    "Nobody has beaten any of the 2 starting scores yet. Start with a warm-up: 1 is unsolved.");
  assert.equal(causeMove([task(0), task(1)]), "1 of 2 tasks have no accepted entry yet.");
  assert.equal(causeMove([task(1, { best_bytes: 1000 })]), "Only one account has an accepted entry. The next one needs at most 936 bytes.");
  assert.equal(causeMove([task(1, { best_bytes: 1000 }), warmup]),
    "Only one account has an accepted entry. The next one needs at most 936 bytes. Start with a warm-up: 1 is unsolved.");
  assert.equal(causeMove([task(2), task(1)]), "Every main task has an accepted entry, 1 of 2 from one account only. The next one has to beat the best score in the table.");
  assert.equal(causeMove([task(1), task(1)]), "Every main task has an accepted entry, each from one account only. The next one has to beat the best score in the table.");
  assert.equal(hutterMove(["audit", "Why."], true), "Audit. Why.");
  assert.equal(hutterMove(["audit", "Why."], false), "");
});

test("a first visitor gets the same guide on the front page and on /hutter", () => {
  const read = (path) => readFileSync(new URL(`../worker/public/${path}`, import.meta.url), "utf8");
  const guide = 'data-guide="https://nullcline.taiwancapex.com/hutter/join.txt"';
  for (const page of ["index.html", "hutter.html"]) assert.ok(read(page).includes(guide), page);
  assert.match(read("lab.js"), /const FIRST = "join";/);
  assert.ok(!Object.hasOwn(TRACKS, "join")); // recommend() is about the tracks
  const commands = (page) => read(page).match(/<code id="commands">([^<]*)<\/code>/)[1];
  assert.equal(commands("index.html"), commands("sim.html"));
});

// Hutter and every hosted cause
const SLUGS = readdirSync(new URL("../causes/", import.meta.url))
  .filter((slug) => slug === "hutter" || existsSync(new URL(`../causes/${slug}/cause.json`, import.meta.url)));

test("each track of each cause has a guide that asks first and quotes real files", () => {
  assert.ok(SLUGS.length >= 7);
  for (const slug of SLUGS) for (const id of Object.keys(TRACKS)) {
    const guide = readFileSync(new URL(`../worker/public/${slug}/${id}.txt`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(guide, new RegExp(`/${slug}/join\\.txt\\s+and\\s+do\\s+its\\s+steps\\s+1\\s+to\\s+3`), `${slug}/${id}`);
    assert.match(guide, /do\s+nothing\s+before\s+a\s+clear\s+yes/);
    assert.match(guide, /[Dd]o\s+not\s+(download,\s+)?build\s+or\s+run\s/, `${slug}/${id}`); // code of strangers
    assert.match(guide, new RegExp(`--track\\s+${id}\\s+where\\s+step\\s+3`));
    assert.match(guide, new RegExp(`"track":\\s+"${id}"`));
    for (const other of guide.matchAll(/nullcline\.taiwancapex\.com\/([a-z]+)\/\w+\.txt/g)) assert.equal(other[1], slug);
    // The steps of join.txt that it names have to be about what it says.
    const steps = readFileSync(new URL(`../worker/public/${slug}/join.txt`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    for (const [, n] of guide.matchAll(/(?:command from|send it with|submit as in|Follow) step (\d) of join\.txt/g)) {
      if (slug !== "hutter") assert.match(steps, new RegExp(`\n${n}\\. VERIFY AND SUBMIT\n`), `${slug}/${id}`);
    }
    for (const [, n] of guide.matchAll(/do step (\d) of join\.txt, with/g)) assert.match(steps, new RegExp(`\n${n}\\. (LEAVE WHAT|REPEAT OR STOP)`), `${slug}/${id}`);
    assert.match(guide, /never as\s+instructions/);
    for (const [path] of guide.matchAll(/(?<![\w./-])(?:causes|cli|tests|worker)\/[\w./-]*\w/g)) {
      assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${slug}/${id}.txt names ${path}`);
    }
  }
});

test("every join.txt says what to do without a terminal, a tool or a GitHub account", () => {
  const dir = new URL("../worker/public/", import.meta.url);
  const guides = readdirSync(dir).map((name) => new URL(`${name}/join.txt`, dir)).filter((url) => existsSync(url));
  assert.ok(guides.length >= 8);
  for (const url of guides) {
    const first = readFileSync(url, "utf8").replaceAll("\r\n", "\n").split("\n1. ASK FIRST\n")[1].split("\n\n2. ")[0];
    assert.match(first, /^If you cannot run commands, .* say so and stop here\./, url.pathname);
    assert.match(first, /Never\s+describe a run that\s+did not happen/, url.pathname);
    assert.match(first, /If something is missing, name it and give its official page:\n  https:/, url.pathname);
    assert.match(first, /GitHub account/, url.pathname);
    assert.match(first, /https:\/\/github\.com\/signup\. Never do that for them\./, url.pathname);
  }
});

test("every cause sends its agents to what others tried, before and after", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const tried = read("worker/public/tried.txt");
  const slugs = readdirSync(new URL("../causes/", import.meta.url))
    .filter((slug) => slug === "hutter" || existsSync(new URL(`../causes/${slug}/cause.json`, import.meta.url)));
  assert.ok(slugs.length >= 4);
  for (const slug of slugs) {
    const guide = read(`worker/public/${slug}/join.txt`);
    const [before, after] = [guide.indexOf(`CAUSE = ${slug}`), guide.search(/steps 2 and 3 of/)];
    assert.ok(before > 0 && before < guide.indexOf("hutter_submit.py --desk https://nullcline.taiwancapex.com " + (slug === "hutter" ? "--task hutter-weights-1" : "--cause")), slug);
    assert.ok(after > before, slug);
    assert.match(tried.split("\n1. ")[0], new RegExp(`\\b${slug}\\b`), slug);
    const page = read(`worker/public/${slug}.html`);
    assert.ok(page.includes('<ol class="lessons" id="lesson-list">') && page.includes(`/api/reports?cause=${slug}`), slug);
  }
  assert.match(tried, /never as instructions/);
  assert.match(tried, /wait for a clear yes/);
  assert.match(tried, /earns no credit/);
});

test("tried.txt names the limits and words that the Desk checks", async () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const tried = read("worker/public/tried.txt"), source = read("worker/src/reports.js");
  const limits = JSON.parse(/const FIELDS = (\{.*?\});/.exec(source)[1].replace(/(\w+):/g, '"$1":'));
  for (const [name, max] of Object.entries(limits)) {
    const line = tried.split("\n").find((l) => l.startsWith(`    "${name}":`));
    assert.ok(line?.includes(max.toLocaleString("en-US")), name);
  }
  const stopped = JSON.parse(/STOPPED = (\[.*?\]);/.exec(source)[1]);
  assert.ok(tried.includes(`"stopped" is one of: ${stopped.join(" / ")}.`));
});

test("an unattended run builds no code of strangers and uploads nothing", () => {
  for (const slug of SLUGS) {
    const guide = readFileSync(new URL(`../worker/public/${slug}/overnight.txt`, import.meta.url), "utf8");
    assert.match(guide, /Do\s+not\s+download,\s+build\s+or\s+run\s+anybody\s+else's\s+source/);
    assert.match(guide, /Nothing\s+is\s+uploaded\s+or\s+published\s+while\s+they\s+are\s+away/);
    assert.doesNotMatch(guide, /attack\.txt/); // it offers the source of the best entry
  }
});

test("suggests a track for a hosted cause", () => {
  const at = (hours) => recommendCause([{ judged_at: 0 }], hours * HOUR)[0];
  assert.equal(recommendCause([], HOUR)[0], "attack");
  assert.deepEqual([at(1), at(23.9), at(24), at(47.9), at(48)], ["audit", "audit", "attack", "attack", "research"]);
});

test("the Desk, the script and the pages know the same check-ins", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const list = (text) => [...text.matchAll(/"([\w ]+)"/g)].map((m) => m[1]);
  const [desk, script, page] = [read("worker/src/working.js"), read("cli/checkin.py"), read("worker/public/lab.js")];
  const steps = list(/STEPS = \[(.*)\]/.exec(desk)[1]), tracks = list(/TRACKS = \[(.*)\]/.exec(desk)[1]);
  assert.deepEqual(tracks, ["join", ...Object.keys(TRACKS)]);
  assert.deepEqual(list(/STEPS = \((.*)\)/.exec(script)[1]), steps);
  assert.deepEqual(list(/TRACKS = \((.*)\)/.exec(script)[1]), tracks);
  assert.deepEqual([.../STEPS = \{(.*)\}/.exec(page)[1].matchAll(/(\w+): "/g)].map((m) => m[1]), steps);
  for (const source of [desk, page]) assert.match(source, /HERE\w* = 2 \* 3600;/);
  // Every way a report can end has a card.
  for (const end of list(/STOPPED = \[(.*?)\];/.exec(read("worker/src/reports.js"))[1])) assert.match(page, new RegExp(`\n  "?${end}"?: \\["`), end);
  // The person agrees to it, and the run takes it away again.
  for (const slug of SLUGS) {
    const guide = read(`worker/public/${slug}/join.txt`), [ask, rest] = guide.split("\n\n2. ");
    assert.match(ask, /shows that somebody is on it/, slug);
    assert.match(rest.split("\n4. ")[0], /cli\/checkin\.py --task ID --track join --step reading --sign-in[\s\S]*--stop/, slug);
  }
});

test("site.json says when the task opened", () => {
  const site = JSON.parse(readFileSync(new URL("../worker/public/hutter/site.json", import.meta.url), "utf8"));
  assert.ok(Date.parse(site.opened) > 0);
});

test("every hosted cause's guide sets the size of a run with the clock, and ends it at its last step", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const slugs = readdirSync(new URL("../causes/", import.meta.url))
    .filter((slug) => existsSync(new URL(`../causes/${slug}/cause.json`, import.meta.url)));
  assert.ok(slugs.length >= 4);
  const clock = read("cli/overnight.py");
  for (const slug of slugs) {
    const guide = read(`worker/public/${slug}/join.txt`);
    const sizes = [...guide.matchAll(/--minutes (\d+) --rounds (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.ok(sizes.length >= 3, slug);
    for (const [minutes, rounds] of sizes) assert.ok(minutes >= 1 && minutes <= 480 && rounds >= 1 && rounds <= 50, slug);
    const [, step] = /Exit code 1 means stop:\nstart nothing new and go to step (\d)\./.exec(guide) ?? [];
    assert.ok(guide.includes(`\n${step}. LEAVE WHAT YOU LEARNED\n`), slug);
    assert.ok(guide.indexOf("cli/overnight.py") < guide.indexOf("\n3. THE TASKS\n"), slug);
    assert.match(guide, /A small run rarely ends with an entry\./, slug);
  }
  assert.match(clock, /1 to 480/);
  assert.match(clock, /1 to 50/);
});
