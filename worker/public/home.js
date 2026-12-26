import {
  $, agentCard, badge, bytes, causeState, compact, countUp, el, everyMinute, getCause, getHutter, getJson, judgeLate, mainTask, mb, now, savedBytes, when,
} from "/common.js";
import { causeMove, hutterMove, showMove, simMove } from "/next.js";
import { recommend } from "/hutter/tracks.js";
import { loadWorking, showNow } from "/lab.js";

const loaded = { hutter: false, summary: false };

let judge = null; // { seen, late }
let lab = null;

// "2 of 3, be the first": tasks that nobody has solved are the best place to start.
function unsolved(tasks) {
  const open = tasks.filter((t) => !t.solvers).length;
  return `${bytes(open)} of ${bytes(tasks.length)}${open ? ", be the first" : ""}`;
}

// A task stays open after somebody solved it, so a hosted cause shows what there is to beat.
function toBeat(tasks) {
  const main = tasks.filter((t) => !t.warmup);
  const untouched = main.filter((t) => !t.solvers).length;
  if (main.length === 1 && main[0].solvers && main[0].best_bytes) return `${bytes(main[0].best_bytes)} bytes`;
  if (main.length === 1 && main[0].best_cells) return `${bytes(main[0].best_cells)} cells`;
  const count = `${bytes(main.length)} ${main.length === 1 ? "task" : "tasks"}`;
  if (!untouched) return count;
  return untouched === main.length ? `${count}, be the first` : `${count}, ${bytes(untouched)} without an entry`;
}

// The last of the four large numbers is the judge, or the reported tokens once there are some. The judge
// then moves to the line below, where its place is kept free until then.
function drawStatus() {
  const told = lab?.token_reports;
  const state = !judge ? "Offline" : !judge.seen ? "Not yet" : judge.late ? "Late" : "Active";
  $("lab-last-name").textContent = told ? "Tokens reported" : "Judge status";
  $("lab-last").textContent = told ? compact(lab.reported_tokens) : state;
  $("lab-last").classList.toggle("alert", !told && state === "Late");
  if (told) $("lab-last-note").textContent = `self-reported, ${bytes(told)} ${told === 1 ? "entry" : "entries"}`;
  else $("lab-last-note").replaceChildren(...(!judge ? ["trying again every minute"] : judge.seen ? ["last ran ", when(judge.seen)] : ["has not run"]));
  $("lab-other").style.visibility = told ? "visible" : "hidden"; // here too: style.css may be older than this script
  if (told) $("lab-other").replaceChildren("Judge last ran: ", judge?.seen ? when(judge.seen) : state, judge?.late ? ", late" : "");
}

// Accepted entries of every cause, newest first, with at most three warm-ups among them.
const feeds = new Map(); // slug -> rows
const shown = new Set(); // rows already in the list, which do not slide in again
const ROWS = 6, WARMUPS = 3;
function feed(slug, { entries, warmups = [] }) { // a copy from before the last deploy may lack them
  feeds.set(slug, [
    ...entries.filter((e) => e.status === "verified")
      .map((e) => ({ ...e, key: String(e.entry_id), link: `/entry/${e.entry_id}`, said: saving(e) })),
    ...warmups.map((w) => ({ ...w, warmup: true, key: `${w.task_id} ${w.handle} ${w.judged_at}`,
      link: slug === "hutter" ? "/hutter#warmups" : `/${slug}#tasks`,
      said: w.first ? "first to solve it" : w.holds ? "best so far" : "solved" })),
  ]);
}
const km = (metres) => `${(metres / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} km`;
function saving(e) {
  const count = (n, unit) => `saved ${bytes(n)} ${unit}${n === 1 ? "" : "s"}`;
  if (e.saved_multiplications) return count(e.saved_multiplications, "multiplication");
  if (e.saved_additions) return count(e.saved_additions, "addition");
  if (e.saved_cells) return count(e.saved_cells, "cell");
  if (e.saved_metres) return `saved ${km(e.saved_metres)}`;
  if (e.saved_score) return `${bytes(e.saved_score)} ${e.unit}${e.saved_score === 1 ? "" : "s"} past a table`;
  return e.credit_bytes ? count(e.credit_bytes, "byte") : "accepted";
}
function drawActivity(complete) {
  let warmups = 0;
  const recent = [...feeds.values()].flat().sort((a, b) => b.judged_at - a.judged_at)
    .filter((e) => !e.warmup || ++warmups <= WARMUPS).slice(0, ROWS);
  if (!recent.length && !complete) return; // the next file may have some
  const arrives = (e) => {
    const known = shown.has(e.key);
    shown.add(e.key);
    return known ? "" : "arrives";
  };
  $("activity").replaceChildren(...(recent.length ? recent.map((e) => el("li", { className: arrives(e) }, when(e.judged_at),
    el("a", { href: `/u/@${e.handle}`, textContent: `@${e.handle}` }),
    el("a", { href: e.link, textContent: e.task_id }), el("span", { textContent: e.said })))
    : [el("li", { className: "soft", textContent: feeds.size ? "No entry has been accepted yet." : "Entries could not be loaded. The page tries again every minute." })]));
}

// Who is checked in, for any cause. While nobody is, the accounts of the latest accepted entries, which are
// known only once every cause has loaded.
async function drawNow(loading, complete) {
  try {
    const rows = await loading, since = now() - 14 * 86400;
    if (!rows.length && !complete) return;
    showNow($("now"), rows, { cause: true, link: "#causes", recent: [...feeds.values()].flat().filter((e) => e.judged_at > since)
      .sort((a, b) => b.judged_at - a.judged_at).map((e) => ({ ...e, at: e.judged_at })) });
  } catch {
    $("now").replaceChildren(el("li", { className: "soft", textContent: "Who is here could not be loaded. The page tries again every minute." }));
  }
}

async function loadHutter(site) {
  try {
    const { data } = await getHutter();
    const task = mainTask(data);
    loaded.hutter = true;
    judge = { seen: data.judge_seen_at, late: judgeLate(data) };
    feed("hutter", data);
    drawActivity(false);
    $("hutter-unsolved").textContent = unsolved(data.tasks.filter((t) => t.warmup));
    if (task) {
      $("hutter-best").textContent = `${bytes(task.best_bytes)} bytes`;
      $("ready-hutter").textContent = `${bytes(task.best_bytes)} bytes is the size to beat`;
      countUp($("hutter-saved"), savedBytes(task), (n) => `${bytes(n)} bytes`);
    }
    const about = await site;
    badge($("hutter-badge"), about?.open ? "Live" : "Staging");
    if (task && about) {
      const history = data.history.filter((h) => h.task_id === task.id);
      showMove($("next-hutter"), hutterMove(recommend(task, history, Date.parse(about.opened) / 1000, now()), about.open));
    }
  } catch {
    if (!loaded.hutter) {
      badge($("hutter-badge"), "Offline");
      showMove($("next-hutter"), "");
      $("ready-hutter").textContent = "Hutter Prize";
    }
  }
}

function drawLab() {
  const { progress: p } = lab;
  countUp($("lab-users"), lab.github_users);
  $("lab-contributors").textContent = `${bytes(lab.active_contributors)} with verified work`;
  countUp($("lab-sessions"), lab.total_sessions);
  $("lab-active").textContent = `${bytes(lab.active_sessions)} still signed in`;
  countUp($("lab-verified"), p.verified_entries + p.verified_sim_cells, (n) => `${bytes(n)} verified`);
  const schemes = p.multiplications_saved_total; // a cached reply from before the last deploy lacks it
  // One line each, as in the placeholder, so that the height does not depend on the numbers.
  const lines = schemes === undefined ? [`${bytes(p.bytes_saved_total)} bytes saved,`]
    : [`${bytes(p.bytes_saved_total)} bytes,`, `${bytes(schemes)} multiplication${schemes === 1 ? "" : "s"},`, `${km(p.metres_saved_total)} saved,`];
  $("lab-saved").replaceChildren(...lines.flatMap((line) => [line, el("br")]), `${bytes(p.verified_24h)} new in 24 h`);
  $("lab-causes").textContent = bytes(p.active_causes);
  $("lab-entries").textContent = bytes(p.verified_entries);
  $("lab-cells").textContent = `${bytes(p.verified_sim_cells)} / ${bytes(p.total_sim_cells)}`;
  $("lab-waiting").textContent = bytes(p.waiting_queue);
}

async function loadSummary() {
  try {
    const summary = await getJson("/api/summary");
    if (summary.lab) { // a cached reply from before the last deploy may lack it
      lab = summary.lab;
      drawLab();
    }
    const grid = summary.progress.filter((p) => p.kind === "compute");
    const sum = (name) => grid.reduce((n, p) => n + p[name], 0);
    const verified = sum("verified"), total = sum("total"), waiting = sum("waiting");
    loaded.summary = true;
    showMove($("next-sim"), simMove(summary.progress));
    $("ready-sim").textContent = waiting ? `${bytes(waiting)} ${waiting === 1 ? "result waits" : "results wait"} for a second run`
      : `${bytes(total - verified)} simulations are open`;
    $("sim-cells").textContent = `${bytes(verified)} / ${bytes(total)} cells verified`
      + (waiting ? `, ${bytes(waiting)} waiting for a match` : "");
    $("sim-fill").style.width = `${total ? (verified / total) * 100 : 0}%`;
    badge($("sim-badge"), "Live");
  } catch {
    if (!loaded.summary) {
      badge($("sim-badge"), "Offline");
      showMove($("next-sim"), "");
      $("ready-sim").textContent = "Phase maps";
      $("lab-contributors").textContent = "Offline, trying again";
    }
  }
}

function drawSite(site) {
  if (!site) return;
  const sizes = site.records.map((r) => r.bytes);
  const best = Math.min(...sizes), widest = Math.max(...sizes);
  $("hutter-fill").classList.add("squeeze");
  $("hutter-fill").style.width = `${(best / widest) * 100}%`;
  $("hutter-goal").style.left = `${(site.goal_bytes / widest) * 100}%`;
  $("hutter-goal").hidden = false;
  $("hutter-gap").textContent = `Smallest tested entry, by another team: ${mb(best)}, `
    + `${mb(best - site.goal_bytes)} above the 90 MB goal`;
}

const site = getJson("/hutter/site.json").catch(() => null);
site.then(drawSite);

// Two ways to start, each with its own card. The browser may restore a choice after "back".
agentCard($("agent-sim"), $("commands").textContent);
const hutterCard = agentCard($("agent-hutter"));
site.then((s) => { if (s?.open === false) hutterCard.close("Joining opens when sign-in is ready."); });
const drawPath = () => {
  const path = $("paths").querySelector(":checked").value;
  for (const box of document.querySelectorAll("[data-path]")) box.hidden = box.dataset.path !== path;
};
$("paths").addEventListener("change", drawPath);
addEventListener("pageshow", drawPath);
drawPath();

// A hosted cause changes rarely and its own page has the live numbers, so it is loaded once
// per visit, and again only if that failed.
async function loadCause(cell) {
  const slug = cell.dataset.toBeat;
  if (feeds.has(slug)) return;
  const state = document.querySelector(`[data-state="${slug}"]`);
  try {
    const data = await getCause(slug), { cause, tasks } = data;
    cell.textContent = toBeat(tasks);
    badge(state, causeState(cause));
    if (slug === "fmm") showMove($("next-fmm"), causeState(cause) === "Live" ? causeMove(tasks) : "");
    feed(slug, data);
    drawActivity(false);
  } catch {
    badge(state, "Offline");
    if (slug === "fmm") showMove($("next-fmm"), "");
  }
}
everyMinute(async () => {
  const here = loadWorking();
  // Each part is drawn as it arrives, so that one slow file does not hold up the rest.
  await Promise.all([
    Promise.all([loadHutter(site), loadSummary()]).then(drawStatus),
    drawNow(here, false),
    ...[...document.querySelectorAll("[data-to-beat]")].map(loadCause),
  ]);
  drawActivity(true);
  await drawNow(here, true);
});

// Task tables on other pages link to /#labels: open the explanation they point at.
const openLabels = () => { if (location.hash === "#labels") $("labels").open = true; };
openLabels();
addEventListener("hashchange", openLabels);
