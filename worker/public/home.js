import {
  $, bytes, compact, everyMinute, getCause, getHutter, getJson, judgeLate, mainTask, mb, savedBytes, waiting, when,
} from "/common.js";

const loaded = { hutter: false, summary: false };

let judge = null; // { late, waiting }

function badge(id, text) {
  $(id).textContent = text;
  $(id).classList.toggle("on", text === "Live");
}

// "2 of 3, be the first": tasks that nobody has solved are the best place to start.
function unsolved(tasks) {
  const open = tasks.filter((t) => !t.solvers).length;
  return `${bytes(open)} of ${bytes(tasks.length)}${open ? ", be the first" : ""}`;
}

function drawStatus() {
  if (!judge) $("tele-judge").textContent = "Offline";
  $("tele-note").textContent = judge ? `, ${judge.late ? "late, " : ""}${judge.waiting}` : ", trying again every minute";
  $("tele-judge").classList.toggle("alert", Boolean(judge?.late));
}

async function loadHutter(site) {
  try {
    const { data } = await getHutter();
    const task = mainTask(data);
    loaded.hutter = true;
    const queued = waiting(data);
    judge = { late: judgeLate(data), waiting: queued ? `${bytes(queued)} waiting` : "nothing waiting" };
    $("tele-judge").replaceChildren(data.judge_seen_at ? when(data.judge_seen_at) : "Not yet");
    $("hutter-unsolved").textContent = unsolved(data.tasks.filter((t) => t.warmup));
    if (task) {
      $("hutter-best").textContent = `${bytes(task.best_bytes)} bytes`;
      $("hutter-saved").textContent = `${bytes(savedBytes(task))} bytes`;
    }
    badge("hutter-badge", (await site)?.open ? "Live" : "Staging");
  } catch {
    if (!loaded.hutter) badge("hutter-badge", "Offline");
  }
}

function drawLab({ progress: p, ...lab }) {
  $("lab-users").textContent = bytes(lab.github_users);
  $("lab-contributors").textContent = `${bytes(lab.active_contributors)} with verified work`;
  $("lab-sessions").textContent = bytes(lab.total_sessions);
  $("lab-active").textContent = `${bytes(lab.active_sessions)} still signed in`;
  $("lab-verified").textContent = `${bytes(p.verified_entries + p.verified_sim_cells)} verified`;
  $("lab-saved").textContent = `${bytes(p.bytes_saved_total)} bytes saved, ${bytes(p.verified_24h)} verified in 24 h, `
    + `${bytes(p.waiting_queue)} waiting`;
  $("lab-tokens").textContent = lab.token_reports ? compact(lab.reported_tokens) : "–";
  $("lab-reports").textContent = lab.token_reports
    ? `self-reported, ${bytes(lab.token_reports)} ${lab.token_reports === 1 ? "entry" : "entries"}`
    : "Not reported yet, optional on submit";
  $("lab-causes").textContent = `Active causes: ${bytes(p.active_causes)}`;
}

async function loadSummary() {
  try {
    const summary = await getJson("/api/summary");
    drawLab(summary.lab);
    const grid = summary.progress.filter((p) => p.kind === "compute");
    const sum = (name) => grid.reduce((n, p) => n + p[name], 0);
    const verified = sum("verified"), total = sum("total"), waiting = sum("waiting");
    loaded.summary = true;
    $("sim-cells").textContent = `${bytes(verified)} / ${bytes(total)} cells verified`
      + (waiting ? `, ${bytes(waiting)} waiting for a match` : "");
    $("sim-fill").style.width = `${total ? (verified / total) * 100 : 0}%`;
    badge("sim-badge", "Live");
  } catch {
    if (!loaded.summary) {
      badge("sim-badge", "Offline");
      $("lab-contributors").textContent = "Offline, trying again";
    }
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

const site = getJson("/hutter/site.json").catch(() => null);
site.then(drawSite);
// Once per visit: a hosted cause changes rarely, and its own page has the live numbers.
for (const cell of document.querySelectorAll("[data-unsolved]")) {
  getCause(cell.dataset.unsolved).then(({ tasks }) => { cell.textContent = unsolved(tasks); }, () => {});
}
everyMinute(async () => {
  await Promise.all([loadHutter(site), loadSummary()]);
  drawStatus();
});
