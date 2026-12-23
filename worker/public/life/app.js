// Flies the best accepted spaceship on the page of its cause, or the copperhead until there is one.
import { $, bytes, el, getCause, svg } from "/common.js";
import { COPPERHEAD, box, parseRle, place, speed, step } from "./engine.js";

const SIZE = 400, picture = $("ship");
let cells, world, origin, timer;

function show() {
  const a = SIZE / world, wrap = (v) => ((v % world) + world) % world; // leaves at one edge, comes back at the other
  picture.firstChild.firstChild.setAttribute("d", [...cells].map((c) => {
    const [x, y] = place(c);
    return `M${wrap(x - origin[0]) * a} ${wrap(y - origin[1]) * a}h${a * 0.92}v${a * 0.92}h${-a * 0.92}z`;
  }).join(""));
}

// The numbers come from the judge: measuring a large ship again could stop the page for seconds.
function put(rle, ship, ...caption) {
  const first = parseRle(rle), size = box(first);
  cells = first;
  world = Math.max(36, Math.ceil(Math.max(size.width, size.height) * 1.4));
  origin = [size.left - Math.floor((world - size.width) / 2), size.top - Math.floor((world - size.height) / 2)];
  $("ship-note").replaceChildren(...caption, ` ${bytes(ship.cells)} cells${ship.period ? `, speed ${speed(ship)}` : ""}.`);
  show();
}

const button = el("button", { type: "button" });
function run(on) {
  clearInterval(timer);
  timer = on && setInterval(() => { if (!document.hidden) { cells = step(cells); show(); } }, 120);
  button.textContent = on ? "Pause" : "Play";
}
button.addEventListener("click", () => run(!timer));

const drawing = svg("svg", { viewBox: `0 0 ${SIZE} ${SIZE}` });
drawing.append(svg("path", {}));
picture.append(drawing);
picture.after(button);
put(COPPERHEAD.rle, COPPERHEAD, "This is the copperhead, a small ship that flies straight. The best accepted ship will fly here.");
run(!matchMedia("(prefers-reduced-motion: reduce)").matches);

try {
  const { tasks, entries } = await getCause("life", "life"), task = tasks.find((t) => t.best_entry_id);
  if (task) {
    const id = task.best_entry_id, res = await fetch(`/api/hutter/bundle?entry=${id}`);
    const ship = entries.find((e) => e.entry_id === id) ?? { cells: task.best_cells }; // the list has the last 50
    if (res.ok) put(await res.text(), ship, "The best accepted ship, ", el("a", { href: `/entry/${id}`, textContent: `entry ${id}` }), ".");
  }
} catch { /* the copperhead flies on */ }
