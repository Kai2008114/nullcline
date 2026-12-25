// The trail: the fronts of all causes under one line, and the history that pushed it there.
// Notes come from trail.json, which worker/seed_hutter.mjs writes. Reports are strangers' words: inserted as text only.
import { $, agentCard, badge, bytes, el, everyMinute, getCause, getHutter, getJson, when } from "/common.js";
import { openFront, tally } from "/front/front.js";
import { checksOf, inOrder, linesOf } from "/front/rows.js";
import { avatar, loadWorking } from "/lab.js";
import { person } from "/person.js";
import { inWords } from "/rate.js";
import { load as loadReports } from "/reports.js";

const count = (n, one, many = `${one}s`) => `${bytes(n)} ${n === 1 ? one : many}`;
const seconds = (date) => Date.parse(date) / 1000;
const NAMES = { record: "Accepted", dead: "Dead end", tried: "Tried, no gain", report: "Report", check: "Check" };

const dial = $("dial"), said = $("dial-at"), again = $("again");
const front = openFront($("front"), {
  face: (w) => avatar(w, 24), seconds: 6, whole: true, // a first visitor sees everything, and the button runs the history
  onSeek(shown, items) {
    dial.max = items.length; // before the value, which it limits
    if (document.activeElement !== dial || !dial.matches(":active")) dial.value = shown;
    const at = items[Math.max(0, shown - 1)]?.at;
    said.textContent = at ? `${new Date(at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}: ${bytes(shown)} of ${bytes(items.length)}` : "";
  },
});
dial.addEventListener("input", () => front.seek(Number(dial.value)));
again.addEventListener("click", () => front.play());

function groupOf(c, live, working) {
  const reports = live[c.slug]?.reports ?? [], anchor = (kind) => `/${c.slug}#${kind}`;
  // trail.json has only the entries that somebody has described in plain words. The cause itself knows all of them.
  const told = new Map(c.records.map((r) => [r.entry, r]));
  const entries = entered[c.slug]?.map((h) => ({ kind: "record", at: h.judged_at, title: told.get(h.entry_id)?.title ?? `Entry ${h.entry_id}`, href: `/entry/${h.entry_id}`, by: h.handle }))
    ?? c.records.map((r) => ({ kind: "record", at: seconds(r.date), title: r.title, href: `/entry/${r.entry}`, by: r.by }));
  const checked = inOrder([...entries,
    ...c.dead_ends.map((d) => ({ kind: "dead", at: seconds(d.date), title: d.title, text: d.text, href: anchor("dead-ends"), by: d.by })),
    ...c.tried.map((d) => ({ kind: "tried", at: seconds(d.date), title: d.title, text: d.text, href: anchor("tried"), by: d.by })), ...checksOf(reports)]);
  return { slug: c.slug, title: c.title, lines: linesOf(reports), checked, working: working.filter((w) => w.cause === c.slug), rates: live[c.slug]?.rates };
}
const author = (i) => { const handle = i.report?.handle ?? i.by; return handle ? person(handle) : null; };
const link = (i) => el("a", { href: i.report ? `/report/${i.report.id}` : i.href, textContent: i.report?.title ?? i.title });

function listAll(groups, ofGroup) {
  const open = new Set([...document.querySelectorAll("#all details[open]")].map((d) => d.dataset.slug));
  $("all").replaceChildren(...groups.map((g) => {
    const items = ofGroup(g).toReversed();
    const box = el("details", { open: open.has(g.slug) }, el("summary", {}, el("b", { textContent: g.title }), el("span", { className: "soft", textContent: items.length ? tally(items) : "nothing yet" })),
      ...(g.rates ? [el("p", { className: "soft", textContent: inWords(g.rates.all) })] : []),
      el("ul", {}, ...items.map((i) => el("li", {}, el("span", { className: "soft", textContent: NAMES[i.kind] }), el("div", {}, link(i), author(i) ? ` by ${author(i)}` : "")))));
    box.dataset.slug = g.slug;
    return box;
  }));
}

// Whose marks to light. Only worth a choice once there are two people.
const TOP = 12, NOBODY = "nobody", OTHERS = "others"; // no login shown here lacks its @ or its space
let only = null, listed = "";
function people(items) {
  const each = new Map();
  for (const i of items) if (author(i)) each.set(author(i), (each.get(author(i)) ?? 0) + 1);
  const nobody = items.filter((i) => !author(i)).length; // found by people without an account here
  const key = JSON.stringify([...each, nobody, items.length]);
  if (key === listed) return;
  listed = key;
  const button = (name, text, n, hide = (i) => author(i) !== name) => {
    const b = el("button", { type: "button", ariaPressed: String(only === name), onclick: () => {
      only = name;
      for (const x of $("people").children) x.ariaPressed = String(x === b);
      front.dim(only && hide);
    } }, text, " ", el("b", { textContent: bytes(n) }));
    return b;
  };
  const ranked = [...each].sort((a, b) => b[1] - a[1]), rest = ranked.slice(TOP).reduce((n, [, k]) => n + k, 0), top = new Set(ranked.slice(0, TOP).map(([name]) => name));
  $("people").replaceChildren(...(each.size > 1 ? [button(null, "Everyone", items.length), ...ranked.slice(0, TOP).map(([name, n]) => button(name, name, n)),
    // Together the choices add up to "Everyone".
    ...(rest ? [button(OTHERS, "Everyone else", rest, (i) => !author(i) || top.has(author(i)))] : []),
    ...(nobody ? [button(NOBODY, "Unattributed", nobody, (i) => author(i))] : [])] : []));
}

let trail = null, live = {}, entered = {}, loaded = 0;
async function refresh() {
  try {
    // Reports change a few times an hour, and asking for them means two files for each cause. Who is here is one small file.
    if (Date.now() - loaded > 3 * 60_000) {
      trail = await getJson("/trail.json");
      await Promise.all(trail.causes.flatMap(({ slug }) => [
        loadReports(slug).then((r) => { live[slug] = r; }).catch(() => {}),
        (slug === "hutter" ? getHutter().then(({ data }) => data) : getCause(slug)).then((d) => { entered[slug] = d.history; }).catch(() => {}),
      ]));
      loaded = Date.now();
    }
    const working = await loadWorking().catch(() => []);
    const groups = trail.causes.map((c) => groupOf(c, live, working));
    const ofGroup = (g) => inOrder([...g.checked, ...g.lines.flatMap((l) => l.items)]), newest = (g) => ofGroup(g).at(-1)?.at ?? 0;
    groups.sort((a, b) => newest(b) - newest(a) || a.title.localeCompare(b.title));
    front.show(groups, { limit: 4 });
    const items = inOrder(groups.flatMap((g) => ofGroup(g).map((i) => Object.assign(i, { cause: g })))), open = groups.reduce((n, g) => n + g.lines.length, 0), empty = groups.filter((g) => !ofGroup(g).length).length;
    const n = new Set(items.map(author).filter(Boolean)).size;
    people(front.items);
    badge($("state"), "Live");
    $("count").textContent = `${count(open, "open end")} to pick up. Behind them: ${tally(items)}, by ${count(n, "person", "people")}.${empty ? ` ${count(empty, "cause")} still untouched.` : ""}${items.length > front.items.length ? ` The front draws ${bytes(front.items.length)} of these ${bytes(items.length)}; the lists at the end have all.` : ""}`;
    $("news").replaceChildren(...working.map((w) => el("li", {}, el("strong", { textContent: `${person(w.handle)} is at work now` }), " in ", el("a", { href: `/${w.cause}`, textContent: groups.find((g) => g.slug === w.cause)?.title ?? w.cause }), ", ", when(w.seen_at))));
    listAll(groups, ofGroup);
  } catch {
    if (!trail) { badge($("state"), "Offline"); $("count").textContent = "The front could not be loaded. The page tries again every minute."; }
  }
}

agentCard($("agent"));
everyMinute(refresh);
