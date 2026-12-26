// The one line at the top of a page that says what would help most now. Fixed rules over the
// public numbers, as in hutter/tracks.js: no request of its own and no model. A line states
// what is open and never says how hard it is, because nobody knows.
import { TRACKS } from "./hutter/tracks.js";

const bytes = (n) => n.toLocaleString("en-US");
const MIN_GAIN = 64; // as in worker/src/hutter.js

// `advice` is what recommend() in hutter/tracks.js returns.
export const hutterMove = (advice, open) => (advice && open ? `${TRACKS[advice[0]][0]}. ${advice[1]}` : "");

export function simMove(progress) {
  const maps = progress.filter((p) => p.kind === "compute");
  const waiting = maps.reduce((n, p) => n + p.waiting, 0);
  const left = maps.reduce((n, p) => n + p.total - p.verified, 0);
  if (waiting) {
    return `${bytes(waiting)} ${waiting === 1 ? "cell has one result and waits" : "cells have one result and wait"} for a second account. If yours gets the same result, ${waiting === 1 ? "the" : "a"} cell is verified. The worker hands these out first.`;
  }
  return left ? `${bytes(left)} cells have no result yet.` : "";
}

export function causeMove(tasks) {
  const main = tasks.filter((t) => !t.warmup), warmups = tasks.filter((t) => t.warmup && !t.solvers).length;
  const untouched = main.filter((t) => !t.solvers).length;
  const first = warmups ? ` Start with a warm-up: ${bytes(warmups)} ${warmups === 1 ? "is" : "are"} unsolved.` : "";
  if (untouched && untouched === main.length) {
    return `${main.length === 1 ? "Nobody has beaten the starting score yet." : `Nobody has beaten any of the ${bytes(main.length)} starting scores yet.`}${first}`;
  }
  if (untouched) return `${bytes(untouched)} of ${bytes(main.length)} tasks have no accepted entry yet.${first}`;
  if (main.length === 1) {
    const by = main[0].solvers === 1 ? "Only one account has an accepted entry. " : "";
    if (main[0].best_bytes) return `${by}The next one needs at most ${bytes(main[0].best_bytes - MIN_GAIN)} bytes.${first}`;
    if (main[0].best_cells) return `${by}The next one needs at most ${bytes(main[0].best_cells - 1)} cells.${first}`;
  }
  const single = main.filter((t) => t.solvers === 1).length;
  if (!main.length) return "";
  return `Every main task has an accepted entry${single ? `, ${single === main.length ? "each" : `${bytes(single)} of ${bytes(main.length)}`} from one account only` : ""}. The next one has to beat the best score in the table.${first}`;
}

// An empty text hides the line. Its element names the place to start in data-link, and can name
// the link itself in data-action, which makes it a button.
export function showMove(node, text) {
  node.hidden = !text;
  if (!text || node.dataset.text === text) return; // redrawing would drop the keyboard focus
  node.dataset.text = text;
  const name = document.createElement("strong"), link = document.createElement("a");
  name.textContent = node.dataset.name ?? "Most useful now";
  link.textContent = node.dataset.action ?? "Start";
  link.href = node.dataset.link;
  if (node.dataset.action) {
    node.classList.add("lead-move");
    link.className = "button";
  } else if (node.dataset.name) link.setAttribute("aria-label", `Start: ${node.dataset.name}`);
  const words = document.createElement("span");
  words.textContent = text;
  node.replaceChildren(name, words, link);
}
