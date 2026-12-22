// Live page of the Hutter cause. Text from contributors is only ever inserted
// as text, never as HTML.
const LIVE = location.hostname === "nullcline.taiwancapex.com"
  ? "https://nullcline-live.taiwancapex.com/hutter.json" // a file in R2: costs no Worker requests
  : "/api/hutter";
const REFRESH_MS = 60_000;

const $ = (id) => document.getElementById(id);
const bytes = (n) => n.toLocaleString("en-US");
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
function httpsLink(url, text) {
  return /^https:\/\//.test(url) ? el("a", { href: url, rel: "nofollow noopener", textContent: text }) : text;
}

function drawRecords(site) {
  const widest = Math.max(...site.records.map((r) => r.bytes));
  const row = (label, size, className) => {
    const strip = el("span", { className: `strip ${className}` });
    strip.style.width = `${(size / widest) * 100}%`;
    return el("div", { className: "row" },
      el("div", { className: "what" }, el("span", { textContent: label }), el("span", { textContent: mb(size) })),
      el("div", { className: "track" }, strip));
  };
  $("strips").replaceChildren(
    ...site.records.map((r) => row(r.name, r.bytes, r.awarded ? "" : "open")),
    row("Our goal", site.goal_bytes, "goal"));
  $("records").replaceChildren(...site.records.map((r) => el("tr", {},
    el("td", { textContent: r.name }), el("td", { textContent: r.date }),
    el("td", { textContent: r.awarded ? "Awarded" : "Passed testing" }),
    el("td", { className: "num", textContent: bytes(r.bytes) }))));
  $("as-of").textContent = site.as_of;
  const best = Math.min(...site.records.map((r) => r.bytes));
  $("standing").textContent = "The Hutter Prize rewards programs that compress the first gigabyte of English Wikipedia "
    + `without losing a byte. The smallest entry that has passed testing is ${mb(best)}. `
    + `Another ${mb(best - site.goal_bytes)} have to go.`;
  $("dead-list").replaceChildren(...site.dead_ends.map((d) => el("article", {},
    el("h3", { textContent: d.title }),
    el("p", {}, `${d.text} `, d.source ? httpsLink(d.source, "Source") : ""))));
}

function openJoin(site) {
  if (!site.open) {
    $("join-note").textContent = "Joining opens when the source repositories are public.";
    return;
  }
  $("copy").disabled = false;
  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("prompt").textContent);
      $("join-note").textContent = "Copied. Paste it into your coding agent.";
    } catch {
      getSelection().selectAllChildren($("prompt"));
      $("join-note").textContent = "The browser blocked copying. The prompt is selected, so copy it by hand.";
    }
  });
}

const REASONS = {
  wrong_output: "did not restore the exact bytes",
  timeout: "took too long",
  memory_limit: "asked for too much memory",
  has_imports: "used forbidden imports",
};
function outcome(entry) {
  if (entry.status === "verified") return entry.credit_bytes ? `Accepted, saves ${bytes(entry.credit_bytes)}` : "Accepted";
  if (entry.status === "superseded") return "Exact, but not at least 64 bytes smaller than the best";
  return `Rejected: ${REASONS[entry.reason] ?? "the decoder did not run correctly"}`;
}

// The best size over time as steps, starting from the baseline.
function drawHistory(task, history) {
  const box = $("chart");
  box.hidden = history.length === 0;
  if (box.hidden) return;
  // One unit is one pixel, so the text stays readable on a phone.
  const W = Math.max(box.clientWidth - 32, 240), H = 260, left = 82, right = 14, top = 14, bottom = 30;
  const last = history[history.length - 1];
  const t0 = history[0].judged_at, t1 = Math.max(last.judged_at, t0 + 3600);
  const start = t0 - (t1 - t0) * 0.08;
  const low = last.total_bytes, span = Math.max(task.baseline_bytes - low, 1);
  const x = (t) => left + ((t - start) / (t1 - start)) * (W - left - right);
  const y = (b) => top + ((task.baseline_bytes - b) / span) * (H - top - bottom);
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": `Best size over time, from ${bytes(task.baseline_bytes)} to ${bytes(low)} bytes` });
  for (const share of [0, 0.5, 1]) {
    const value = Math.round(task.baseline_bytes - span * share);
    chart.append(svg("line", { class: "grid", x1: left, x2: W - right, y1: y(value), y2: y(value) }),
      svg("text", { x: left - 10, y: y(value) + 4, "text-anchor": "end" }, bytes(value)));
  }
  chart.append(svg("text", { x: x(t0), y: H - 8 }, day(t0).slice(0, 10)));
  if (day(t0).slice(0, 10) !== day(t1).slice(0, 10)) {
    chart.append(svg("text", { x: W - right, y: H - 8, "text-anchor": "end" }, day(t1).slice(0, 10)));
  }
  let path = `M${left} ${y(task.baseline_bytes)}`;
  for (const h of history) path += `H${x(h.judged_at)}V${y(h.total_bytes)}`;
  chart.append(svg("path", { class: "path", d: `${path}H${W - right}` }));
  const readout = el("output", { textContent: `Now ${bytes(low)} bytes` });
  for (const h of history) {
    const at = { cx: x(h.judged_at), cy: y(h.total_bytes) };
    const text = `${day(h.judged_at)} UTC: entry ${h.entry_id}, ${bytes(h.total_bytes)} bytes`;
    const hit = svg("circle", { class: "hit", ...at, r: 14, tabindex: 0, role: "img", "aria-label": text });
    for (const type of ["pointerenter", "focus"]) hit.addEventListener(type, () => { readout.textContent = text; });
    chart.append(svg("circle", { ...at, r: 5 }), hit);
  }
  box.replaceChildren(readout, chart);
}

function drawLive(data) {
  const task = data.tasks[0];
  if (!task) return;
  const history = data.history.filter((h) => h.task_id === task.id);
  const saved = (task.baseline_bytes - task.best_bytes) * task.copies;
  $("baseline").textContent = `${bytes(task.baseline_bytes)} bytes`;
  $("best").textContent = `${bytes(task.best_bytes)} bytes`;
  $("saved").textContent = `${bytes(saved)} bytes`;
  $("pending").textContent = String(task.pending);
  $("summary").textContent = history.length
    ? `${history.length} accepted ${history.length === 1 ? "entry has" : "entries have"} cut the file by `
      + `${((1 - task.best_bytes / task.baseline_bytes) * 100).toFixed(2)}%. `
      + `The next one needs at most ${bytes(task.best_bytes - 64)} bytes.`
    : `No entry has beaten the starting size yet. The first one needs at most ${bytes(task.best_bytes - 64)} bytes.`;
  // Leave the chart alone while someone is reading it.
  if (!$("chart").contains(document.activeElement)) drawHistory(task, history);

  $("entry-table").hidden = data.entries.length === 0;
  $("entry-empty").hidden = data.entries.length > 0;
  $("entry-empty").textContent = "No entry has been checked yet.";
  $("entry-table").tBodies[0].replaceChildren(...data.entries.map((e) => el("tr", {},
    el("td", { textContent: day(e.judged_at) }), el("td", { textContent: `@${e.handle}` }),
    el("td", {}, outcome(e), ...(e.source_url ? [" ", httpsLink(e.source_url, "Source")] : [])),
    el("td", { className: "num", textContent: e.total_bytes ? bytes(e.total_bytes) : "" }))));

  const credited = data.leaderboard.filter((r) => r.credit_bytes > 0);
  $("credit-table").hidden = credited.length === 0;
  $("credit-empty").hidden = credited.length > 0;
  $("credit-table").tBodies[0].replaceChildren(...credited.map((r) => el("tr", {},
    el("td", { textContent: `@${r.handle}` }), el("td", { className: "num", textContent: bytes(r.credit_bytes) }))));
}

async function getJson(url) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

let timer, latest;
async function refresh() {
  clearTimeout(timer);
  if (document.hidden) return; // resumes on visibilitychange
  try {
    latest = await getJson(LIVE);
    drawLive(latest);
    $("freshness").textContent = `Updated ${day(Date.now() / 1000)} UTC. Refreshes every minute.`;
  } catch {
    $("freshness").textContent = "Live numbers could not be loaded. The page tries again every minute.";
    if ($("entry-empty").textContent === "Loading entries.") {
      $("entry-empty").textContent = "Entries could not be loaded. The page tries again every minute.";
    }
  }
  timer = setTimeout(refresh, REFRESH_MS);
}

document.addEventListener("visibilitychange", refresh);
let width = innerWidth;
addEventListener("resize", () => {
  if (latest && innerWidth !== width) drawLive(latest);
  width = innerWidth;
});
refresh();
getJson("/hutter/site.json").then((site) => {
  drawRecords(site);
  openJoin(site);
});
