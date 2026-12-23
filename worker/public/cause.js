// Live numbers of a hosted cause. Text from contributors is only ever inserted
// as text, never as HTML.
import { $, agentCard, bytes, el, everyMinute, getCause, madeWith, now, when } from "/common.js";

const { slug, kind = "bundle", labels = "{}" } = document.querySelector("main").dataset;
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
  return el("a", { href: url, rel: "nofollow noopener", textContent: "Source" });
}

function result(entry, noGain) {
  const td = document.createDocumentFragment();
  const text = entry.status === "verified" ? "Accepted"
    : entry.status === "superseded" ? noGain : `Rejected: ${entry.reason}`;
  const source = sourceLink(entry.source_url);
  td.append(text, ...(source ? [" \u00b7 ", source] : []));
  return td;
}

const who = (entry) => el("span", {}, `@${entry.handle}`, ...madeWith(entry.agent, entry.model));

// Multiplications, then additions where they count.
const score = (rank, additions) => (additions === null ? bytes(rank) : `${bytes(rank)} / ${bytes(additions)}`);

// The cells of each table. PARTS in worker/seed_hutter.mjs has their headings.
const ROWS = {
  bundle: {
    task: (t) => [t.id, t.baseline_bytes, t.best_bytes, t.pending],
    board: (r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.credit_bytes],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "Exact, but not small enough"),
      e.total_bytes ?? ""],
  },
  scheme: {
    task: (t) => [t.id, score(t.baseline_rank, t.baseline_additions),
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, score(t.best_rank, t.best_additions))
        : score(t.best_rank, t.best_additions), t.pending],
    board: (r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.saved_multiplications, r.saved_additions],
    entry: (e) => [when(e.judged_at), who(e), e.task_id, result(e, "Exact, but no better than the best"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, score(e.rank, e.additions)) : ""],
  },
}[kind];

let loaded = false;
async function refresh() {
  try {
    const data = await getCause(slug);
    fill("tasks", data.tasks.map((t) => [...ROWS.task(t), ...(LABELS[t.id] ?? ["", ""])]), "No tasks yet.");
    fill("board", data.leaderboard.map(ROWS.board),
      "Nothing has been accepted yet. The first accepted entry opens this board.");
    fill("entries", data.entries.map(ROWS.entry), "No entry has been checked yet.");
    loaded = true;
    $("freshness").replaceChildren("Updated ", when(now()), ". Refreshes every minute.");
  } catch {
    const failed = "Live numbers could not be loaded. The page tries again every minute.";
    $("freshness").textContent = failed;
    if (!loaded) for (const id of ["tasks", "board", "entries"]) message(id, failed);
  }
}

agentCard($("agent"));
everyMinute(refresh);
