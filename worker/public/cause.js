// Live numbers of a hosted cause. Text from contributors is only ever inserted
// as text, never as HTML.
import { $, agentCard, bytes, el, everyMinute, madeWith, now, when } from "/common.js";

const slug = document.querySelector("main").dataset.slug;
const LIVE = location.hostname === "nullcline.taiwancapex.com"
  ? `https://nullcline-live.taiwancapex.com/${slug}.json` // a file in R2: costs no Worker requests
  : `/api/cause?slug=${slug}`;

const message = (id, text) => $(id).tBodies[0].replaceChildren(
  el("tr", {}, el("td", { className: "soft", colSpan: $(id).tHead.rows[0].cells.length, textContent: text })));

function fill(id, rows, empty) {
  if (!rows.length) return message(id, empty);
  $(id).tBodies[0].replaceChildren(...rows.map((cells) => el("tr", {}, ...cells.map((cell) => (
    typeof cell === "number" ? el("td", { className: "num", textContent: bytes(cell) }) : el("td", {}, cell))))));
}

function sourceLink(url) {
  if (!/^https:\/\//.test(url ?? "")) return "";
  return el("a", { href: url, rel: "nofollow noopener", textContent: " Source" });
}

function result(entry) {
  const td = document.createDocumentFragment();
  const text = entry.status === "verified" ? "Accepted"
    : entry.status === "superseded" ? "Exact, but not small enough" : `Rejected: ${entry.reason}`;
  td.append(text, sourceLink(entry.source_url));
  return td;
}

let loaded = false;
async function refresh() {
  try {
    let res = await fetch(LIVE, { credentials: "omit" }).catch(() => null);
    // A new cause has no file until its first entry.
    if (!res?.ok) res = await fetch(`/api/cause?slug=${slug}`, { credentials: "omit" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    fill("tasks", data.tasks.map((t) => [t.id, t.baseline_bytes, t.best_bytes, t.pending]), "No tasks yet.");
    fill("board", data.leaderboard.map((r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.credit_bytes]),
      "Nothing has been accepted yet.");
    fill("entries", data.entries.map((e) => [when(e.judged_at), el("span", {}, `@${e.handle}`, ...madeWith(e.agent, e.model)), e.task_id, result(e),
      e.total_bytes ?? ""]), "No entry has been checked yet.");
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
