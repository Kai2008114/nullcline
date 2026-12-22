// Live numbers of a hosted cause. Text from contributors is only ever inserted
// as text, never as HTML.
import { $, agentCard, bytes, el, everyMinute, now, when } from "/common.js";

const { slug, kind = "bundle" } = document.querySelector("main").dataset;
const LIVE = location.hostname === "nullcline.taiwancapex.com"
  ? `https://nullcline-live.taiwancapex.com/${slug}.json` // a file in R2: costs no Worker requests
  : `/api/cause?slug=${slug}`;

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
  return el("a", { href: url, rel: "nofollow noopener", textContent: " Source" });
}

function result(entry, noGain) {
  const td = document.createDocumentFragment();
  const text = entry.status === "verified" ? "Accepted"
    : entry.status === "superseded" ? noGain : `Rejected: ${entry.reason}`;
  td.append(text, sourceLink(entry.source_url));
  return td;
}

// Multiplications, then additions where they count.
const score = (rank, additions) => (additions === null ? bytes(rank) : `${bytes(rank)} / ${bytes(additions)}`);

// The cells of each table. PARTS in worker/seed_hutter.mjs has their headings.
const ROWS = {
  bundle: {
    task: (t) => [t.id, t.baseline_bytes, t.best_bytes, t.pending],
    board: (r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.credit_bytes],
    entry: (e) => [when(e.judged_at), `@${e.handle}`, e.task_id, result(e, "Exact, but not small enough"),
      e.total_bytes ?? ""],
  },
  scheme: {
    task: (t) => [t.id, t.n.join("\u00d7"), score(t.baseline_rank, t.baseline_additions),
      t.best_entry_id ? el("a", { href: `/entry/${t.best_entry_id}` }, score(t.best_rank, t.best_additions))
        : score(t.best_rank, t.best_additions), t.pending],
    board: (r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.saved_multiplications, r.saved_additions],
    entry: (e) => [when(e.judged_at), `@${e.handle}`, e.task_id, result(e, "Exact, but no better than the best"),
      e.status === "verified" ? el("a", { href: `/entry/${e.entry_id}` }, score(e.rank, e.additions)) : ""],
  },
}[kind];

let loaded = false;
async function refresh() {
  try {
    let res = await fetch(LIVE, { credentials: "omit" }).catch(() => null);
    // A new cause has no file until its first entry.
    if (!res?.ok) res = await fetch(`/api/cause?slug=${slug}`, { credentials: "omit" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    fill("tasks", data.tasks.map(ROWS.task), "No tasks yet.");
    fill("board", data.leaderboard.map(ROWS.board),
      "Nothing has been accepted yet.");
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
