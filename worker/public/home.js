import {
  $, ago, bytes, everyMinute, getHutter, getJson, judgeLate, mainTask, mb, now, savedBytes, utc, waiting, warmupSolvers,
} from "/common.js";

const loaded = { hutter: null, summary: null }; // last good time of each source

let judge = null; // { late, waiting }

function badge(id, text) {
  $(id).textContent = text;
  $(id).classList.toggle("on", text === "Live");
}

function drawStatus() {
  const times = Object.values(loaded).filter(Boolean);
  if (!judge) $("tele-judge").textContent = "Offline";
  $("tele-note").textContent = !judge ? "Trying again every minute"
    : judge.late ? `Late, ${judge.waiting}` : `${judge.waiting}, updated ${utc(Math.max(...times)).slice(11)} UTC`;
  $("tele-judge").classList.toggle("alert", Boolean(judge?.late));
}

async function loadHutter(site) {
  try {
    const { data, at } = await getHutter();
    const task = mainTask(data);
    loaded.hutter = at;
    const warmups = data.tasks.filter((t) => t.warmup).reduce((n, t) => n + t.solvers, 0);
    const queued = waiting(data);
    judge = { late: judgeLate(data), waiting: queued ? `${bytes(queued)} waiting` : "nothing waiting" };
    $("tele-judge").textContent = data.judge_seen_at ? ago(data.judge_seen_at) : "Not yet";
    $("tele-entries").textContent = bytes(data.history.length + warmups);
    $("tele-split").textContent = `${bytes(data.history.length)} main task, ${bytes(warmups)} warm-up`;
    $("hutter-solvers").textContent = warmupSolvers(data);
    if (task) {
      $("hutter-best").textContent = `${bytes(task.best_bytes)} bytes`;
      $("hutter-saved").textContent = `${bytes(savedBytes(task))} bytes`;
    }
    badge("hutter-badge", (await site)?.open ? "Live" : "Staging");
  } catch {
    if (!loaded.hutter) badge("hutter-badge", "Offline");
  }
}

async function loadSummary() {
  try {
    const grid = (await getJson("/api/summary")).progress.filter((p) => p.kind === "compute");
    const verified = grid.reduce((n, p) => n + p.verified, 0), total = grid.reduce((n, p) => n + p.total, 0);
    loaded.summary = now();
    $("tele-cells").textContent = `${bytes(verified)} / ${bytes(total)}`;
    $("sim-cells").textContent = `${bytes(verified)} / ${bytes(total)} cells verified`;
    $("sim-fill").style.width = `${total ? (verified / total) * 100 : 0}%`;
    badge("sim-badge", "Live");
  } catch {
    if (!loaded.summary) badge("sim-badge", "Offline");
  }
}

function drawSite(site) {
  if (!site) return;
  const sizes = site.records.map((r) => r.bytes);
  const best = Math.min(...sizes), widest = Math.max(...sizes);
  $("hutter-fill").style.width = `${(best / widest) * 100}%`;
  $("hutter-goal").style.left = `${(site.goal_bytes / widest) * 100}%`;
  $("hutter-goal").hidden = false;
  $("hutter-gap").textContent = `Smallest tested entry, by another team: ${mb(best)}, `
    + `${mb(best - site.goal_bytes)} above the 90 MB goal`;
}

$("tele-causes").textContent = document.querySelectorAll(".cards > .card").length;
const site = getJson("/hutter/site.json").catch(() => null);
site.then(drawSite);
everyMinute(async () => {
  await Promise.all([loadHutter(site), loadSummary()]);
  drawStatus();
});
