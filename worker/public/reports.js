// The reports of a cause: what others tried, and what they left open. The words are strangers',
// so they are only ever inserted as text.
import { bytes, el, getJson } from "/common.js";

const SHOWN = 5;

// In production a file in R2, which costs no Worker requests. A cause without a report has none.
export async function load(cause) {
  const api = `/api/reports?cause=${cause}`;
  if (location.hostname !== "nullcline.taiwancapex.com") return getJson(api);
  return getJson(`https://nullcline-live.taiwancapex.com/reports/${cause}.json`).catch(() => getJson(api));
}

const some = (n, one, many) => (n ? [`${bytes(n)} ${n === 1 ? one : many}`] : []);

function item(r) {
  const used = [...some(r.used_by_entries, "accepted entry", "accepted entries"), ...some(r.used_by_reports, "later report", "later reports")];
  const date = new Date(r.created_at * 1000).toISOString();
  return el("li", {},
    el("p", { className: "soft" }, el("time", { dateTime: date, textContent: date.slice(0, 10) }), ` \u00b7 Report ${r.id} \u00b7 ${r.task_id} \u00b7 ${r.stopped} \u00b7 `,
      el("a", { href: `/u/${r.github_id}`, textContent: r.handle.includes(":") ? `GitHub user ${r.github_id}` : `@${r.handle}` })),
    el("h3", {}, el("a", { href: `/report/${r.id}`, textContent: r.title })),
    el("p", { textContent: r.result }),
    el("p", {}, el("strong", { textContent: "Left open: " }), r.not_tried),
    ...(used.length ? [el("p", { className: "soft", textContent: `Built on by ${used.join(" and ")}.` })] : []));
}

// Fills `box` once. Later calls do nothing, so that an open list does not close while somebody reads it.
export async function showReports(box, cause) {
  if (box.dataset.loaded) return;
  const { reports } = await load(cause);
  box.dataset.loaded = "yes";
  if (!reports.length) return;
  const list = (some) => el("ol", { className: "timeline attempts" }, ...some.map(item));
  box.replaceChildren(
    el("h3", { textContent: `Reports from contributors: ${bytes(reports.length)}` }),
    el("p", { className: "soft", textContent: "In their own words, and checked by nobody. Pick up what one of them left open, and name its number when you send your result." }),
    list(reports.slice(0, SHOWN)),
    ...(reports.length > SHOWN ? [el("details", {}, el("summary", { textContent: `Older reports: ${bytes(reports.length - SHOWN)}` }), list(reports.slice(SHOWN)))] : []));
  box.hidden = false;
}
