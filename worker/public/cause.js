// Live numbers of a hosted cause. Text from contributors is only ever inserted
// as text, never as HTML.
import {
  $, agentCard, badge, bytes, causeState, el, everyMinute, getCause, getHutter, judgeLate, madeWith, now, openSeat, savedBytes,
  waiting, when,
} from "/common.js";
import { causeMove, showMove } from "/next.js";
import { account, showHolder, showNewSteps } from "/holder.js";
import { avatar, openLab, withFace } from "/lab.js";
import { causeFront } from "/front/cause.js";
import { recommendCause } from "/hutter/tracks.js";
import { showRivals } from "/rivals.js";
import { showSteps } from "/steps.js";

const { slug, kind = "bundle", labels = "{}", bounded, near = "" } = document.querySelector("main").dataset;
const LABELS = JSON.parse(labels); // what a win at each task means, and what it takes

const message = (id, text) => $(id).tBodies[0].replaceChildren(
  el("tr", {}, el("td", { className: "soft", colSpan: $(id).tHead.rows[0].cells.length, textContent: text })));

function fill(id, rows, empty) {
  if (!rows.length) return message(id, empty);
  const { cells: heads } = $(id).tHead.rows[0]; // a column of numbers is marked in its heading
  $(id).tBodies[0].replaceChildren(...rows.map((cells) => el("tr", {}, ...cells.map((cell, i) => (
    el("td", { className: heads[i].className }, typeof cell === "number" ? bytes(cell) : cell))))));
}

function sourceLink(url) {
  if (!/^https:\/\//.test(url ?? "")) return "";
  return el("a", { href: url, rel: "nofollow noopener", className: "chip", textContent: "Source \u2197" });
}

function result(entry, noGain) {
  const td = document.createDocumentFragment();
  const text = entry.status === "verified" ? "Accepted"
    : entry.status === "superseded" ? noGain : `Rejected: ${entry.reason}`;
  const source = sourceLink(entry.source_url);
  td.append(text, ...(entry.status === "verified" ? [" ", el("a", { href: `/entry/${entry.entry_id}`, className: "chip", textContent: "Record" })] : []),
    ...(source ? [" ", source] : []));
  return td;
}

const who = (entry) => el("span", {}, withFace(entry), ...madeWith(entry.agent, entry.model));

// Multiplications, then additions where they count.
const score = (rank, additions) => (additions === null ? bytes(rank) : `${bytes(rank)} / ${bytes(additions)}`);

const km = (metres) => (metres / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const improved = (t) => Boolean(t.best_entry_id);

// The cells of each table. PARTS in worker/seed_hutter.mjs has their headings.
const ROWS = {
  bundle: {
    task: (t) => [t.id, t.baseline_bytes, t.best_bytes, t.pending],
    board: (r) => [withFace(r), r.verified_entries + r.warmups, r.credit_bytes],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, bounded || near.split(" ").includes(e.task_id) ? "Within the bound, but not small enough" : "Exact, but not small enough"),
      e.total_bytes ?? ""],
    // The second number of the page's top row, and the line under it.
    gain: (main) => [bytes(main.reduce((n, t) => n + savedBytes(t), 0)),
      main.length === 1 ? `best: ${bytes(main[0].best_bytes)} bytes` : "against the starting files"],
  },
  scheme: {
    task: (t) => [t.id, score(t.baseline_rank, t.baseline_additions),
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, score(t.best_rank, t.best_additions))
        : score(t.best_rank, t.best_additions), t.pending],
    board: (r) => [withFace(r), r.verified_entries + r.warmups, r.saved_multiplications, r.saved_additions],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "Exact, but no better than the best"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, score(e.rank, e.additions)) : ""],
    gain: (main) => [`${bytes(main.filter(improved).length)} of ${bytes(main.length)}`, "beyond the starting score"],
  },
  life: {
    task: (t) => [t.id, t.baseline_cells,
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, bytes(t.best_cells)) : t.best_cells, t.pending],
    board: (r) => [withFace(r), r.verified_entries + r.warmups, r.saved_cells],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "A spaceship, but no smaller than the best"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, bytes(e.cells)) : ""],
    gain: (main) => [bytes(main.reduce((n, t) => n + t.baseline_cells - t.best_cells, 0)), "against the smallest known ship"],
  },
  rounds: {
    task: (t) => [t.id, km(t.baseline_metres),
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, km(t.best_metres)) : km(t.best_metres), t.pending],
    board: (r) => [withFace(r), r.verified_entries + r.warmups, km(r.saved_metres)],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "A valid plan, but not at least 100 metres shorter"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, km(e.metres)) : ""],
    gain: (main) => [`${km(main.reduce((n, t) => n + t.baseline_metres - t.best_metres, 0))} km`, "against the starting plans"],
  },
  bestknown: {
    task: (t) => [t.id, t.baseline,
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, bytes(t.best_score)) : t.best_score, t.pending],
    board: (r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.saved_score],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "Valid, but no better than the best"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, `${bytes(e.score)} ${e.unit}s`) : ""],
    gain: (main) => [`${bytes(main.filter(improved).length)} of ${bytes(main.length)}`, "past the number in their table"],
  },
}[kind];

function drawTotals({ tasks, leaderboard }) {
  const main = tasks.filter((t) => !t.warmup);
  const untouched = main.filter((t) => !t.solvers).length;
  const warmups = tasks.length - main.length;
  $("kpi-tasks").textContent = bytes(tasks.length);
  $("kpi-untouched").textContent = [
    ...(warmups ? [`${bytes(warmups)} ${warmups === 1 ? "warm-up" : "warm-ups"}`] : []),
    untouched ? `${bytes(untouched)} untouched` : "open to beat",
  ].join(", ");
  [$("kpi-gain").textContent, $("kpi-best").textContent] = ROWS.gain(main);
  // The board holds 50 accounts, so a full one may hide more.
  const more = leaderboard.length >= 50 ? "+" : "";
  const accepted = leaderboard.reduce((n, r) => n + r.verified_entries + r.warmups, 0);
  $("kpi-verified").textContent = `${bytes(accepted)}${more}`;
  $("kpi-solvers").textContent = accepted
    ? `by ${bytes(leaderboard.length)}${more} ${leaderboard.length === 1 ? "account" : "accounts"}` : "be the first";
}

// One judge serves every cause, but only the Hutter file is written each time it runs: the
// time in a cause's own file is as old as that file.
function drawJudge(data, seen) {
  const pending = waiting(data), late = Boolean(seen) && judgeLate({ ...data, judge_seen_at: seen });
  $("kpi-judge").replaceChildren(seen ? when(seen) : "Unknown");
  $("kpi-judge").classList.toggle("alert", late);
  $("kpi-queue").textContent = `${late ? "Late, " : ""}${pending ? bytes(pending) : "nothing"} waiting`;
}

// The newest accepted entry of a cause that has no single record to hold: several main tasks, or no sizes in bytes.
const REACHED = {
  bundle: (h) => `${bytes(h.total_bytes)} bytes`, scheme: (h) => `${bytes(h.rank)} multiplications`, life: (h) => `${bytes(h.cells)} cells`,
  rounds: (h) => `${km(h.metres)} km`, bestknown: (h, t) => `${bytes(h.score)} ${t.unit}s`,
}[kind];
function drawLatest({ tasks, history }) {
  const box = document.getElementById("latest"), main = new Map(tasks.filter((t) => !t.warmup).map((t) => [t.id, t]));
  if (!box) return;
  const last = (history ?? []).filter((h) => main.has(h.task_id)).sort((a, b) => a.judged_at - b.judged_at).at(-1);
  if (!last) box.replaceChildren(el("p", { className: "who", textContent: "Nobody yet" }), el("p", { textContent: "No entry has beaten a starting score yet." }));
  else box.replaceChildren(el("p", { className: "who" }, account(last.handle)),
    el("p", {}, `${REACHED(last, main.get(last.task_id))} on ${last.task_id}, accepted `, when(last.judged_at), ". ",
      el("a", { href: `/entry/${last.entry_id}`, textContent: "See the record" })));
}

// Only for a cause with one main task of files: the other kinds have no history of sizes.
function drawHolder({ tasks, history }) {
  const box = document.getElementById("holder"), list = document.getElementById("new-steps");
  const main = tasks.filter((t) => !t.warmup);
  if (!box || !history || main.length !== 1) return;
  const own = history.filter((h) => h.task_id === main[0].id);
  box.parentElement.hidden = false;
  showHolder(box, main[0], own);
  if (list) showNewSteps(list, main[0], own);
}

const lab = openLab(slug, agentCard($("agent")), causeFront(slug, (w) => avatar(w, 24)));

let loaded = false;
async function refresh() {
  try {
    const [data, seen] = await Promise.all([
      getCause(slug, kind, Object.keys(LABELS)), getHutter().then((hutter) => hutter.data.judge_seen_at, () => null)]);
    const state = causeState(data.cause);
    badge($("state"), state);
    drawTotals(data);
    drawHolder(data);
    drawLatest(data);
    showSteps($("steps"), kind, data.tasks, data.history ?? []); // a copy from before this picture has no history
    showMove($("next"), state === "Live" ? causeMove(data.tasks) : "");
    const history = data.history ?? [];
    lab.update({ tasks: data.tasks, history, queue: data.queue ?? [], advice: state === "Live" ? recommendCause(history, now()) : null });
    drawJudge(data, seen);
    fill("tasks", data.tasks.map((t) => [...ROWS.task(t), ...(LABELS[t.id] ?? ["", ""])]), "No tasks yet.");
    showRivals(document.getElementById("rivals-table"), data.tasks);
    fill("board", data.leaderboard.map(ROWS.board), "Nothing has been accepted yet.");
    if (state === "Live") {
      const board = $("board").tBodies[0], seat = openSeat($("board").tHead.rows[0].cells.length);
      if (data.leaderboard.length) board.append(seat);
      else board.replaceChildren(seat);
    }
    fill("entries", data.entries.map(ROWS.entry), data.leaderboard.some((r) => r.warmups)
      ? "Only warm-ups have been accepted so far. They stay private, so they are not listed here." : "No entry has been checked yet.");
    loaded = true;
    $("freshness").replaceChildren("Updated ", when(now()), ". Refreshes every minute.");
  } catch {
    const failed = "Live numbers could not be loaded. The page tries again every minute.";
    $("freshness").textContent = failed;
    if (!loaded) {
      badge($("state"), "Offline");
      showMove($("next"), "");
      for (const id of ["tasks", "board", "entries"]) message(id, failed);
      for (const id of ["kpi-untouched", "kpi-queue"]) $(id).textContent = "Offline, trying again";
    }
  }
}

// Three causes have a figure with a script of its own.
if (document.getElementById("bits")) import("/climate/bits.js");
if (document.getElementById("ship")) import("/life/app.js");
if (document.getElementById("rounds")) import("/rounds/app.js");
everyMinute(refresh);
