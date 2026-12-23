// The picture on the front page: prey and predators as a flow, with the two nullclines that give
// the site its name. The curves, the dots and the populations a visitor starts all follow `flow`.
import { calm } from "/common.js";

// Rosenzweig and MacArthur's model with illustrative constants. The curves cross left of the
// hump, so the crossing repels and every population ends up on the same loop.
const ROOM = 4, EAT = 0.5, DIE = 0.25, WIDE = 4.3, HIGH = 2.7;
const flow = (x, y) => [x * (1 - x / ROOM) - (x * y) / (1 + x), y * ((EAT * x) / (1 + x) - DIE)];
const preyStill = (x) => (1 - x / ROOM) * (1 + x);
const PREDATORS_STILL = DIE / (EAT - DIE);

const DOTS = 150, TRAIL = 22, LONG = 1200, PACE = 1.6, STEP = 1 / 60; // PACE: model time per second
const canvas = document.getElementById("flow"), ctx = canvas.getContext("2d");
const play = document.getElementById("flow-play"), add = document.getElementById("flow-add");
let W, H, ink, soft, strip, line, frame, last = 0, owed = 0, dots = [], started = [];
let on = !calm(), seen = true;

const px = (x) => (x / WIDE) * W, py = (y) => H - (y / HIGH) * H;
const fresh = () => ({ x: Math.random() * WIDE, y: Math.random() * HIGH, left: 60 + Math.random() * 300, trail: [] });

function move(p, keep) {
  // Midpoint rule: the plain Euler step would spiral outwards.
  const dt = STEP * PACE, [a, b] = flow(p.x, p.y), [c, d] = flow(p.x + (a * dt) / 2, p.y + (b * dt) / 2);
  p.x += c * dt;
  p.y += d * dt;
  p.trail.push(p.x, p.y);
  if (p.trail.length > 2 * keep) p.trail.splice(0, 2);
}

function advance() {
  dots = dots.map((p) => (p.left-- > 0 ? p : fresh()));
  for (const p of dots) move(p, TRAIL);
  for (const p of started) move(p, LONG);
}

function stroke(points, colour, width, from = 0, to = points.length) {
  ctx.beginPath();
  for (let i = from; i < to; i += 2) ctx.lineTo(px(points[i]), py(points[i + 1]));
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.stroke();
}

// A trail that fades towards its old end
function trail(points, colour, width, alpha, parts) {
  const count = points.length / 2;
  for (let k = 0; k < parts; k++) {
    const from = Math.floor((k * (count - 1)) / parts), to = Math.floor(((k + 1) * (count - 1)) / parts);
    if (to <= from) continue;
    ctx.globalAlpha = (alpha * (k + 1)) / parts;
    stroke(points, colour, width, 2 * from, 2 * to + 2);
  }
  ctx.globalAlpha = 1;
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  ctx.lineCap = "butt"; // round ends would show where the parts of a trail meet
  ctx.lineJoin = "round";
  for (const p of dots) {
    const alpha = 0.8 * Math.min(1, p.left / 30, p.trail.length / 20);
    if (alpha > 0) trail(p.trail, soft, 1.4, alpha, 4);
  }
  const curve = [];
  for (let x = 0; x <= ROOM; x += 0.05) curve.push(x, preyStill(x));
  stroke(curve, strip, 3);
  stroke([PREDATORS_STILL, 0, PREDATORS_STILL, HIGH], ink, 3);
  for (const p of started) {
    trail(p.trail, line, 2.2, 0.9, 16);
    ctx.beginPath();
    ctx.arc(px(p.x), py(p.y), 5, 0, 7);
    ctx.fillStyle = line;
    ctx.fill();
  }
}

function tick(time) {
  owed = Math.min(owed + (time - last) / 1000, 0.1); // after a pause, do not catch up
  last = time;
  for (; owed >= STEP; owed -= STEP) advance();
  draw();
  frame = requestAnimationFrame(tick);
}

function run() {
  cancelAnimationFrame(frame);
  play.textContent = on ? "Pause" : "Play";
  if (on && seen) { last = performance.now(); frame = requestAnimationFrame(tick); }
}

function start(x, y) {
  const p = { x, y, trail: [x, y] };
  started = [...started.slice(-2), p];
  if (!on) for (let i = 0; i < LONG; i++) move(p, LONG); // paused: show the whole path at once
  draw();
}

function fit() {
  const scale = Math.min(devicePixelRatio || 1, 2), css = getComputedStyle(canvas);
  [W, H] = [canvas.clientWidth, canvas.clientHeight];
  [canvas.width, canvas.height] = [W * scale, H * scale];
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  [ink, soft, strip, line] = ["--ink", "--soft", "--strip", "--goal"].map((name) => css.getPropertyValue(name).trim());
  draw();
}

dots = Array.from({ length: DOTS }, fresh);
for (let i = 0; i < 40; i++) advance(); // so that the first picture, and a still one, shows the flow
const first = { x: 1.5, y: 1.2, trail: [] }; // one population is already on its loop
for (let i = 0; i < 2 * LONG; i++) move(first, LONG);
started = [first];
new ResizeObserver(fit).observe(canvas);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", fit);
new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; run(); }).observe(canvas);
play.addEventListener("click", () => { on = !on; run(); });
add.addEventListener("click", () => start(0.3 + Math.random() * 3.5, 0.2 + Math.random() * 2.2));
canvas.addEventListener("click", (event) => {
  const box = canvas.getBoundingClientRect();
  start(((event.clientX - box.left) / box.width) * WIDE, (1 - (event.clientY - box.top) / box.height) * HIGH);
});
run();
