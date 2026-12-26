// Design a species on the page: a prompt for any AI chat, a trial in this browser, and sending with a sign-in at GitHub or Google.
import { $, el, now, tabs, utc } from "/common.js";
import { person } from "./chronicle.js";
import { VERSION } from "./engine.js";
import { findDesign, prompt } from "./scout.js";

const RUNS = 40, EPOCHS = 50, SECONDS = 30;
const KEY = "nullcline-session", PENDING = "nullcline-signin", DRAFT = "nullcline-design", TRIED = "nullcline-tried", LEFT = "nullcline-left";
const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const note = (id, text) => { $(id).textContent = text; };

// A browser may refuse storage. Then a sign-in lasts as long as the page.
function store(area, key) {
  let kept = null, refused = false;
  return {
    get() { try { return refused ? kept : JSON.parse(window[area].getItem(key)); } catch { return kept; } },
    set(value) { kept = value; try { if (value === null) window[area].removeItem(key); else window[area].setItem(key, JSON.stringify(value)); } catch { refused = true; } },
  };
}
const session = store("localStorage", KEY), pending = store("sessionStorage", PENDING), draft = store("sessionStorage", DRAFT),
  tried = store("sessionStorage", TRIED), left = store("sessionStorage", LEFT);
const signedIn = () => { const s = session.get(); return s?.token && s.expires_at > now() ? s : null; };

async function desk(path, { body, token } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: body ? "POST" : "GET", credentials: "omit", cache: "no-cache", signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body),
      headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
    });
  } catch { throw Object.assign(new Error("the server could not be reached"), { status: 0 }); }
  const reply = await res.json().catch(() => null);
  if (res.ok && !reply) throw Object.assign(new Error("the reply was cut off"), { status: 0 });
  if (!res.ok) throw Object.assign(new Error(reply?.message ?? `the server answered ${res.status}`), { status: res.status });
  return reply;
}

async function copy(text, id, done, box) {
  try {
    await navigator.clipboard.writeText(text);
    note(id, done);
  } catch {
    if (box) { box.closest("details")?.setAttribute("open", ""); if (box.select) box.select(); else getSelection().selectAllChildren(box); }
    note(id, "The browser blocked copying. The text is selected, so copy it by hand.");
  }
}

// ---------------------------------------------------------------------------
// 1. The prompt

let world = null; // the last reply of /api/world/state
async function loadWorld() {
  const reply = await desk("/api/world/state");
  if (reply.state.version !== VERSION) throw new Error("the rules have changed; reload this page");
  if (reply.epoch !== world?.epoch || reply.world !== world?.world) $("prompt").value = prompt(reply.state);
  const moved = reply.epoch !== world?.epoch || reply.world !== world?.world;
  world = reply;
  if (moved) showStarters();
}
const fresh = () => world && now() < world.next_at + 60;
// Loaded before the click, because some browsers allow copying only right after one.
new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting) && !fresh()) loadWorld().catch(() => {}); }, { rootMargin: "50px" }).observe($("prompt-copy"));
new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting) && !fresh()) loadWorld().catch(() => world || noStarters()); }, { rootMargin: "400px" }).observe($("starters"));

$("prompt-copy").addEventListener("click", async () => {
  if (!fresh()) {
    note("prompt-note", "Loading the world.");
    try { await loadWorld(); } catch (err) { return note("prompt-note", `The prompt could not be made: ${err.message}.`); }
  }
  await copy($("prompt").value, "prompt-note", `Copied, with the world after epoch ${world.epoch}. Paste it into your AI chat.`, $("prompt"));
});

// ---------------------------------------------------------------------------
// 2. The trial

const choose = tabs($("ways"), (way) => { for (const w of ["chat", "agent"]) $(`way-${w}`).hidden = w !== way; });
let design = null, worker = null; // the design that was tried and can be sent
function clear() {
  worker?.terminate();
  worker = null; design = null;
  tried.set(null);
  $("result").hidden = true;
  $("try").disabled = false;
  for (const id of ["try-note", "report-note", "send-note"]) note(id, "");
  showSend();
}
$("answer").addEventListener("input", () => { draft.set($("answer").value.slice(0, 50_000)); clear(); });
$("answer").value = draft.get() ?? "";

// Three designs that anybody can try at once. They are found in a worker, because that takes a phone about a second.
const IDEAS = {
  eat: (x) => `Hardly anyone eats ${x.about}. This child of ${x.parent} is made to.`,
  move: (x) => `${x.parent} does not live in region ${x.about}. This child is made for its climate, ${Math.abs(x.design.change.temperature)}°C ${x.design.change.temperature > 0 ? "warmer" : "cooler"}.`,
  part: (x) => `A child of ${x.parent} with something its parent lacks: ${x.about}.`,
};
const noStarters = () => { for (const card of $("starters").children) { card.querySelector(".idea").textContent = "This one could not be made. Reload the page to try again."; card.querySelector("button").disabled = true; } };
function showStarters() {
  const finder = new Worker("/world/trial.js", { type: "module" }), { epoch } = world;
  finder.onerror = () => { finder.terminate(); noStarters(); };
  finder.onmessage = ({ data: m }) => {
    finder.terminate();
    if (world.epoch !== epoch) return;
    if (!m.starters) return noStarters();
    [...$("starters").children].forEach((card, i) => {
      const x = m.starters.find((s) => s.kind === Object.keys(IDEAS)[i]), button = card.querySelector("button");
      card.querySelector(".idea").textContent = x ? IDEAS[x.kind](x) : "The world has no room for this one now.";
      button.disabled = !x;
      button.onclick = () => {
        choose("chat");
        $("answer").value = JSON.stringify(x.design);
        draft.set($("answer").value);
        $("answer").scrollIntoView({ block: "center" });
        $("try").click();
      };
    });
  };
  finder.postMessage({ state: world.state });
}

$("try").addEventListener("click", async () => {
  clear();
  const found = findDesign($("answer").value);
  if (found.error) return note("try-note", `Not tried: ${found.message}.`);
  $("try").disabled = true;
  note("try-note", "Loading the world.");
  const mine = worker = new Worker("/world/trial.js", { type: "module" }); // also marks this trial as the latest
  const stop = (text) => { mine.terminate(); worker = null; $("try").disabled = false; note("try-note", text); };
  try { await loadWorld(); } catch (err) { if (worker === mine) stop(`Not tried: ${err.message}.`); return; }
  if (worker !== mine) return;
  mine.onerror = () => stop("This browser could not run the futures. A recent version of Chrome, Edge, Firefox or Safari can.");
  mine.onmessage = ({ data: m }) => {
    if (m.run) return note("try-note", `Playing future ${m.run} of ${RUNS}.`);
    if (m.refused) return stop(`The rules refuse this design: ${m.refused}. Tell your AI, or correct it here.`);
    if (m.failed) return stop(`The trial failed: ${m.failed}.`);
    stop("");
    design = found.design;
    const { alive, runs, life, lines } = m.done;
    $("verdict").textContent = alive ? `Alive after ${EPOCHS} epochs in ${alive} of ${runs} futures.` : `Dies out within ${EPOCHS} epochs in all ${runs} futures. Half of them end by epoch ${life}.`;
    $("report").textContent = [JSON.stringify(design), ...lines].join("\n");
    $("result").hidden = false;
    tried.set({ design, world: world.world, at: now(), verdict: $("verdict").textContent, report: $("report").textContent });
    showSend();
  };
  mine.postMessage({ state: world.state, design: found.design, runs: RUNS, epochs: EPOCHS, seconds: SECONDS });
});

$("report-copy").addEventListener("click", () => copy(
  `The simulator tried your design:\n\n${$("verdict").textContent}\n${$("report").textContent}\n\nSuggest a better design in the same JSON form. Change what the result shows as the weakness, or take another parent.`,
  "report-note", "Copied. Paste it into the same chat, and try its next answer here.", $("report")));

// ---------------------------------------------------------------------------
// 3. Sign-in and sending

let shownAs = null; // the session that the button names
function showSend() {
  const me = signedIn(), waiting = pending.get();
  shownAs = me?.token ?? null;
  $("signin").hidden = !waiting;
  $("signout").hidden = $("me-out").hidden = !me;
  note("me", me ? `Signed in as ${person(me.handle)}` : "");
  $("send").hidden = Boolean(waiting);
  $("google").hidden = Boolean(waiting || me);
  $("send").disabled = $("google").disabled = !design;
  $("send").textContent = me ? `Send as ${person(me.handle)}` : "Sign in with GitHub";
  $("send-hint").textContent = design ? "This design is ready to send. You can send one per epoch, and a later one replaces it." : "Try a design first. You can send one per epoch, and a later one replaces it.";
  if (waiting) $("code").textContent = waiting.user_code;
}

// Asks only while the page is visible: the person is at GitHub in between.
let timer, asking = false; // two questions at once could spend the same code twice
function poll(delay) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const p = pending.get();
    if (!p || document.hidden) return; // visibilitychange starts it again
    if (asking) return poll(1000);
    const end = (text) => { pending.set(null); showSend(); note("send-note", text); };
    if (now() > p.expires_at) return end("The code has expired. Sign in again for a new one.");
    asking = true;
    try {
      const reply = await desk("/auth/token", { body: { device_code: p.device_code } }).finally(() => { asking = false; });
      // Cancelled in the meantime. A token is dropped, not signed out: that would end the sessions of the person's agents too.
      if (pending.get()?.device_code !== p.device_code) return;
      if (reply.status !== "ok") {
        pending.set({ ...p, interval: Math.max(p.interval, reply.interval ?? 0) });
        return poll(1000 * pending.get().interval);
      }
      pending.set(null);
      welcome(reply);
    } catch (err) {
      if (pending.get()?.device_code !== p.device_code) return;
      if (err.status === 0 || err.status === 429 || err.status >= 500) { // the code stays valid
        note("send-note", `Still waiting: ${err.message}.`);
        return poll(1000 * Math.max(15, p.interval));
      }
      end(`Not signed in: ${err.message}.`);
    }
  }, delay);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && pending.get()) poll(1500); });

// The web flow: this tab goes to GitHub or Google and comes back with ?code= and ?state=. `state` shows that this
// tab asked, and `verifier` that the code was issued to it.
let useCode = false; // set when this desk or browser cannot do the web flow. GitHub allows few codes, so a passing error does not set it
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

const SITES = { github: { name: "GitHub", path: "/auth/web" }, google: { name: "Google", path: "/auth/google" } };

async function goTo(site) {
  const { url } = await desk(SITES[site].path);
  const state = random(), verifier = random();
  left.set({ state, verifier, site });
  if (!sessionStorage.getItem(LEFT)) throw new Error("the browser keeps no data for this page");
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const to = new URL(url);
  for (const [k, v] of Object.entries({ state, code_challenge: challenge, code_challenge_method: "S256", ...(site === "google" && { nonce: challenge }) })) to.searchParams.set(k, v);
  location.assign(to);
  setTimeout(showSend, 15_000); // still here: the page did not open
}

async function comeBack() {
  const back = new URLSearchParams(location.search), code = back.get("code"), state = back.get("state");
  const asked = left.get();
  left.set(null); // works once
  if (!state || (!code && !back.has("error"))) return;
  history.replaceState(null, "", location.pathname);
  $("send").scrollIntoView({ block: "center" });
  const site = SITES[asked?.site] ?? SITES.github;
  const failed = (why) => { if (site !== SITES.github) return `${why}. Try again.`; useCode = true; return `${why}. Press "Sign in with GitHub" to use a code instead.`; };
  if (state !== asked?.state) return note("send-note", failed("This tab did not start that sign-in"));
  if (!code) return note("send-note", back.get("error") === "access_denied" ? `The sign-in was cancelled at ${site.name}.` : failed(`${site.name} did not complete the sign-in`));
  $("send").disabled = $("google").disabled = true;
  note("send-note", "Signing in.");
  try {
    welcome(await desk(`${site.path}/token`, { body: { code, verifier: asked.verifier } }));
  } catch (err) {
    const why = `Not signed in: ${err.message}`; // 502: the site refused the desk, and would again
    note("send-note", err.status === 502 ? failed(why) : `${why}.${err.status === 410 ? "" : " Try again."}`);
    showSend();
  }
}

function welcome(reply) {
  session.set({ token: reply.token, handle: reply.handle, expires_at: reply.expires_at });
  showSend();
  note("send-note", `Signed in as ${person(reply.handle)}.${design ? " Nothing is sent until you press the button." : ""} On a shared computer, sign out here and at ${reply.handle.startsWith("google:") ? "Google" : "GitHub"} when you are done.`);
  showMine();
}

async function signInWithGoogle() {
  $("send").disabled = $("google").disabled = true;
  note("send-note", "Opening Google.");
  try { await goTo("google"); } catch (err) {
    left.set(null);
    showSend();
    note("send-note", `The sign-in did not start: ${err.message}.`);
  }
}

async function signIn() {
  $("send").disabled = $("google").disabled = true;
  if (!useCode) {
    note("send-note", "Opening GitHub.");
    try { return await goTo("github"); } catch (err) {
      left.set(null);
      if (err.status !== undefined && err.status !== 503 && err.status !== 404) { // 503: no client secret
        showSend();
        return note("send-note", `The sign-in did not start: ${err.message}. Try again.`);
      }
      useCode = true;
    }
  }
  note("send-note", "Asking GitHub for a code.");
  try {
    const d = await desk("/auth/device", { body: {} });
    pending.set({ device_code: d.device_code, user_code: d.user_code, interval: Math.max(5, Number(d.interval) || 5), expires_at: now() + Number(d.expires_in) });
    note("send-note", "Waiting for GitHub.");
    poll(1000 * pending.get().interval);
  } catch (err) {
    useCode = false;
    note("send-note", `The sign-in did not start: ${err.message}. Try again.`);
  }
  showSend();
}

// Forgets a session that the server no longer accepts.
const ended = (err, me) => { if (err.status !== 401) return false; if (session.get()?.token === me.token) session.set(null); $("mine").hidden = true; showSend(); return true; };

$("send").addEventListener("click", async () => {
  const me = signedIn();
  if ((me?.token ?? null) !== shownAs) { // signed in or out in another tab: nobody has agreed to what the button would do now
    showSend();
    return note("send-note", "Your sign-in has changed. Check the button, then press it again.");
  }
  if (!me) return signIn();
  const sent = design;
  $("send").disabled = true;
  note("send-note", "Sending.");
  try {
    const r = await desk("/desk/world/design", { body: sent, token: me.token });
    note("send-note", `Received for epoch ${r.accepted_for_epoch}, which closes at ${utc(r.closes_at).slice(11)} UTC. Whether it enters is decided then, because its parent may have died out.`);
    showMine();
  } catch (err) {
    note("send-note", ended(err, me) ? "Your sign-in has ended. Sign in again, then send." : `Not sent: ${err.message}.`);
  }
  $("send").disabled = !design;
});
$("google").addEventListener("click", () => {
  if (!signedIn()) return signInWithGoogle();
  showSend(); // signed in by another tab
  note("send-note", "Your sign-in has changed. Check the button, then press it again.");
});
$("signin-stop").addEventListener("click", () => { clearTimeout(timer); pending.set(null); showSend(); note("send-note", ""); });
$("code-copy").addEventListener("click", () => copy($("code").textContent, "send-note", "Copied. Enter it at GitHub.", $("code")));
// `id` is the line next to the button that was pressed.
async function signOut(id) {
  const me = signedIn();
  let everywhere = Boolean(me);
  try {
    if (me) await desk("/auth/logout", { body: {}, token: me.token });
  } catch (err) {
    if (err.status !== 401) return note(id, `Not signed out: ${err.message}. Try again.`);
    everywhere = false;
  }
  session.set(null);
  $("mine").hidden = true;
  showSend();
  note("send-note", "");
  note(id, everywhere ? "Signed out here and everywhere else." : "Signed out here.");
}
$("signout").addEventListener("click", () => signOut("send-note"));
$("me-out").addEventListener("click", () => signOut("me"));

const REFUSED = { not_drawn: "too many designs waited, and the draw left it out", parent_extinct: "its parent had died out" };
function fate(d, epoch) {
  if (d.species === null) return d.status === "pending" ? "waits for its epoch to close" : `did not enter: ${REFUSED[d.reason] ?? d.reason ?? d.status}`;
  if (d.now) return `${d.name}, alive for ${count(epoch - d.epoch, "epoch")}, number ${d.now.rank} by biomass, in ${count(d.now.regions, "region")}`;
  return d.died === null ? `${d.name}, alive when its world ended` : `${d.name}, died out after ${count(d.died - d.epoch, "epoch")}${d.died_during ? `, during: ${d.died_during}` : ""}`;
}
async function showMine() {
  const me = signedIn();
  if (!me) return;
  try {
    const { designs, epoch } = await desk("/desk/world/designs", { token: me.token });
    if (session.get()?.token !== me.token) return; // signed out in the meantime
    $("mine").querySelector("ul").replaceChildren(...designs.slice(0, 10).map((d) => el("li", { textContent: `Epoch ${d.epoch}, child of species ${d.design.parent}: ${fate(d, epoch)}.` })));
    $("mine").hidden = !designs.length;
  } catch (err) { ended(err, me); }
}

// ---------------------------------------------------------------------------

choose("chat");
if (tried.get()?.at > now() - 3600) { // the trial from before the way to GitHub
  design = tried.get().design;
  $("verdict").textContent = tried.get().verdict;
  $("report").textContent = tried.get().report;
  $("result").hidden = false;
}
showSend();
showMine();
comeBack();
addEventListener("pageshow", ({ persisted }) => { if (persisted) { left.set(null); note("send-note", ""); $("mine").hidden = true; showSend(); showMine(); } }); // "back" from GitHub or Google
addEventListener("storage", ({ key }) => { // another tab signed in or out
  if (key !== KEY && key !== null) return;
  $("mine").hidden = true;
  showSend();
  showMine();
});
if (pending.get()) { note("send-note", "Waiting for GitHub."); poll(1000); }
