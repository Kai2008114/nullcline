// Shared by every page. Text from contributors is only ever inserted as text,
// never as HTML.
const HUTTER = location.hostname === "nullcline.taiwancapex.com"
  ? "https://nullcline-live.taiwancapex.com/hutter.json" // a file in R2: costs no Worker requests
  : "/api/hutter";

export const $ = (id) => document.getElementById(id);
export const bytes = (n) => n.toLocaleString("en-US");
export const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
export const now = () => Date.now() / 1000;
export const utc = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

export function ago(seconds) {
  const minutes = Math.max(0, Math.round((now() - seconds) / 60));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
export function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function get(url) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}
export const getJson = async (url) => (await get(url)).json();

// The snapshot is written after every upload, verdict and judge run. Its age comes
// from Last-Modified; the API itself has no such header and is always current.
export async function getHutter() {
  const res = await get(HUTTER);
  const written = Date.parse(res.headers.get("last-modified") ?? "");
  return { data: await res.json(), at: Number.isNaN(written) ? now() : written / 1000 };
}

export const mainTask = (data) => data.tasks.find((t) => !t.warmup);
// Accounts with at least one warm-up. The board holds 50 rows, so a full one may hide more.
export function warmupSolvers({ leaderboard }) {
  return `${bytes(leaderboard.filter((r) => r.warmups > 0).length)}${leaderboard.length >= 50 ? "+" : ""}`;
}
export const waiting = (data) => data.tasks.reduce((n, t) => n + t.pending, 0);
// With an empty queue the judge still runs every 30 minutes, so 15 quiet minutes are a
// problem only while an entry waits.
export function judgeLate(data) {
  const quiet = now() - (data.judge_seen_at ?? 0);
  return quiet > 3600 || (waiting(data) > 0 && quiet > 15 * 60 && now() - (data.queue?.[0]?.created_at ?? 0) > 15 * 60);
}
export const savedBytes = (task) => (task.baseline_bytes - task.best_bytes) * task.copies;

// Runs `load` now and every minute, but only while the page is visible.
export function everyMinute(load) {
  let timer;
  const run = async () => {
    clearTimeout(timer);
    if (document.hidden) return;
    await load();
    clearTimeout(timer);
    timer = setTimeout(run, 60_000);
  };
  document.addEventListener("visibilitychange", run);
  run();
}

export function copyButton(button, source, note, done) {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(source.textContent);
      note.textContent = done();
    } catch {
      getSelection().selectAllChildren(source);
      note.textContent = "The browser blocked copying. The text is selected, so copy it by hand.";
    }
  });
}

// Tabs with arrow keys. Each tab names its value in data-value.
export function tabs(list, choose) {
  const all = [...list.querySelectorAll("[role=tab]")];
  const select = (tab) => {
    for (const t of all) {
      t.setAttribute("aria-selected", String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
    }
    choose(tab.dataset.value, tab);
  };
  for (const tab of all) tab.addEventListener("click", () => select(tab));
  list.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = all[(all.indexOf(document.activeElement) + step + all.length) % all.length];
    next.focus();
    select(next);
  });
  return (value) => select(all.find((t) => t.dataset.value === value) ?? all[0]);
}
