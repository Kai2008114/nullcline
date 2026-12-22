// Live numbers of a hosted cause. Text from contributors is only ever inserted
// as text, never as HTML.
const slug = document.querySelector("main").dataset.slug;
const LIVE = location.hostname === "nullcline.taiwancapex.com"
  ? `https://nullcline-live.taiwancapex.com/${slug}.json` // a file in R2: costs no Worker requests
  : `/api/cause?slug=${slug}`;

const bytes = (n) => n.toLocaleString("en-US");
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

function fill(id, rows, empty) {
  const body = document.getElementById(id).tBodies[0];
  const row = (cells) => {
    const tr = document.createElement("tr");
    tr.append(...cells.map((cell) => {
      const td = document.createElement("td");
      if (typeof cell === "number") td.className = "num";
      td.append(typeof cell === "number" ? bytes(cell) : cell);
      return td;
    }));
    return tr;
  };
  body.replaceChildren(...rows.map(row));
  if (!rows.length) {
    body.append(row([empty]));
    body.rows[0].cells[0].colSpan = 5;
  }
}

function sourceLink(url) {
  if (!/^https:\/\//.test(url ?? "")) return "";
  return Object.assign(document.createElement("a"), { href: url, rel: "nofollow noopener", textContent: " Source" });
}

function result(entry) {
  const td = document.createDocumentFragment();
  const text = entry.status === "verified" ? "Accepted"
    : entry.status === "superseded" ? "Exact, but not small enough" : `Rejected: ${entry.reason}`;
  td.append(text, sourceLink(entry.source_url));
  return td;
}

async function refresh() {
  const freshness = document.getElementById("freshness");
  try {
    let res = await fetch(LIVE, { credentials: "omit" }).catch(() => null);
    // A new cause has no file until its first entry.
    if (!res?.ok) res = await fetch(`/api/cause?slug=${slug}`, { credentials: "omit" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    fill("tasks", data.tasks.map((t) => [t.id, t.baseline_bytes, t.best_bytes, t.pending]), "No tasks yet.");
    fill("board", data.leaderboard.map((r) => [`@${r.handle}`, r.verified_entries + r.warmups, r.credit_bytes]),
      "Nothing has been accepted yet.");
    fill("entries", data.entries.map((e) => [day(e.judged_at), `@${e.handle}`, e.task_id, result(e),
      e.total_bytes ?? ""]), "No entry has been checked yet.");
    freshness.textContent = `Updated ${day(Date.now() / 1000)} UTC. Refreshes every minute.`;
  } catch {
    freshness.textContent = "Live numbers could not be loaded. The page tries again every minute.";
  }
}

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
