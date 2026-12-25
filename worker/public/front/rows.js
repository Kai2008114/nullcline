// The front of a cause: every report with the ones it builds on, laid out in lines of work. A line ends
// at a report that nobody has continued, and what that report left open is an open end. Fixed rules over
// public numbers and no page, so that tests can run them; front.js draws the result. It imports nothing: after
// a deploy a browser may still hold an older file for five minutes.
export const AUDITS = ["confirmed", "problem found"]; // as in brief.js: checks of a result, which say nothing about a method
const idOf = (r) => r?.id ?? r;
const byTime = (a, b) => a.at - b.at || a.id - b.id;

// [{ end, items, behind }]: the lines, newest end first. `x` of an item is its place in its line, and always
// right of every report it builds on. `behind` counts the reports that the end builds on, directly or not.
// A check of somebody's result continues no method, so it neither closes an open end nor is one.
export function linesOf(reports) {
  const items = reports.filter((r) => !AUDITS.includes(r.stopped))
    .map((r) => ({ id: r.id, kind: "report", at: r.created_at, from: (r.builds_on ?? []).map(idOf), report: r })).sort(byTime);
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const i of items) i.from = i.from.filter((id) => byId.has(id));
  const continued = new Set(items.flatMap((i) => i.from));
  // The longest line takes the reports it shares with others; those then branch off from it.
  const lines = items.filter((i) => !continued.has(i.id)).map((end) => ({ end, items: [], behind: behind(end, items).size - 1 }))
    .sort((a, b) => b.behind - a.behind || byTime(b.end, a.end));
  const claim = (item, line) => {
    if (item.line) return;
    item.line = line;
    for (const id of item.from) claim(byId.get(id), line);
  };
  for (const line of lines) claim(line.end, line);
  for (const i of items) {
    i.x = Math.max(-1, i.line.items.at(-1)?.x ?? -1, ...i.from.map((id) => byId.get(id).x)) + 1;
    i.line.items.push(i);
  }
  return lines.sort((a, b) => byTime(b.end, a.end));
}

// Everything that `item` builds on, with itself.
export function behind(item, all) {
  const byId = new Map(all.filter((i) => i.kind === "report").map((i) => [i.id, i])), seen = new Set();
  const add = (i) => { if (i && !seen.has(i)) { seen.add(i); for (const id of i.from ?? []) add(byId.get(id)); } };
  add(item);
  return seen;
}

// What the agent is told besides the guide. Only our own words, a number and the id of a task: it goes into a command line.
export function handOver(report) {
  const id = Number(report.id), task = String(report.task_id);
  if (!Number.isSafeInteger(id) || !/^[a-z0-9-]{1,60}$/.test(task)) return "";
  return `Start from what report ${id} left open on the task ${task}, and name report ${id} as one you build on.`;
}

// The checks among the reports, as marks beside the records and dead ends.
export const checksOf = (reports) => reports.filter((r) => AUDITS.includes(r.stopped)).map((r) => ({ id: r.id, kind: "check", at: r.created_at, title: r.title, report: r }));
export const inOrder = (items) => [...items].sort((a, b) => a.at - b.at);
