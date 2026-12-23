// Bits per temperature by year, for the starting file and the best entry that was measured.
import { $, bytes, el, getJson, svg } from "/common.js";

const FIRST = 1893; // from here on a year has thousands of values, until 2008
const SERIES = [["base", "Starting file", 2], ["best", "Entry 3", 3]]; // class, name, column

const box = $("bits");
const { years } = await getJson("/climate/bits.json");
const rows = years.filter(([year]) => year >= FIRST);

$("bits-table").tBodies[0].replaceChildren(...years.map(([year, n, a, b]) => el("tr", {},
  ...[year, bytes(n), a.toFixed(2), b.toFixed(2)].map((text) => el("td", { className: "num", textContent: text })))));

let at = rows.length - 1;
function draw() {
  // One unit is one pixel, as in the chart of the Hutter page.
  const W = Math.max(box.clientWidth - 32, 240), H = 280, left = 34, right = 14, top = 12, bottom = 30, max = 12;
  const last = rows.length - 1;
  const x = (i) => left + (i / last) * (W - left - right);
  const y = (bits) => H - bottom - (bits / max) * (H - top - bottom);
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "slider", tabindex: 0,
    "aria-label": "Bits per temperature by year. Arrow keys read each year", "aria-valuemin": rows[0][0], "aria-valuemax": rows[last][0] });
  for (const bits of [0, 4, 8, 12]) {
    chart.append(svg("line", { class: "grid", x1: left, x2: W - right, y1: y(bits), y2: y(bits) }),
      svg("text", { x: left - 8, y: y(bits) + 4, "text-anchor": "end" }, bits));
  }
  rows.forEach(([year], i) => {
    if (year % (W < 480 ? 50 : 20) === 0) chart.append(svg("text", { x: x(i), y: H - 8, "text-anchor": "middle" }, year));
  });
  for (const [name, , column] of SERIES) {
    chart.append(svg("path", { class: `path ${name}`, d: rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(r[column]).toFixed(1)}`).join("") }));
  }
  const cross = svg("line", { class: "cross", y1: top, y2: H - bottom });
  const dots = SERIES.map(([name]) => svg("circle", { class: name, r: 5 }));
  chart.append(cross, ...dots);

  const readout = el("output");
  const read = (index, on = true) => {
    at = Math.min(Math.max(index, 0), last);
    const [year, n] = rows[at];
    const values = SERIES.map(([, name, column]) => `${name} ${rows[at][column].toFixed(2)}`).join(", ");
    readout.replaceChildren(el("strong", { textContent: year }), `: ${values} bits. ${bytes(n)} temperatures`);
    chart.setAttribute("aria-valuenow", year);
    chart.setAttribute("aria-valuetext", readout.textContent);
    for (const end of ["x1", "x2"]) cross.setAttribute(end, x(at));
    cross.style.display = on ? "" : "none";
    dots.forEach((dot, k) => { dot.setAttribute("cx", x(at)); dot.setAttribute("cy", y(rows[at][SERIES[k][2]])); });
  };
  const follow = (event) => {
    const area = chart.getBoundingClientRect();
    read(Math.round((((event.clientX - area.left) / area.width) * W - left) / (W - left - right) * last));
  };
  const rest = () => { if (document.activeElement !== chart) read(last, false); };
  chart.addEventListener("pointermove", follow);
  chart.addEventListener("pointerdown", follow);
  chart.addEventListener("pointerleave", rest);
  chart.addEventListener("focus", () => read(at));
  chart.addEventListener("blur", rest);
  chart.addEventListener("keydown", (event) => {
    const to = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, PageUp: at + 10, PageDown: at - 10, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    read(to);
  });
  read(at, false);
  box.replaceChildren(readout, chart);
}
draw();
let width = innerWidth;
addEventListener("resize", () => {
  if (innerWidth !== width) draw();
  width = innerWidth;
});
