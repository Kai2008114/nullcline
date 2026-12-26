// Tries a design in possible futures, or without a design finds three to start from, away from the page's own thread.
import { futures, start, starters } from "./scout.js";

onmessage = ({ data: { state, design, ...options } }) => {
  try {
    if (!design) return postMessage({ starters: starters(state) });
    const first = start(state, design);
    if (first.error) return postMessage({ refused: first.message });
    const all = futures(state, design, { ...options, onRun: (run) => postMessage({ run }) });
    postMessage({ done: { ...all, lines: [...first.lines, ...all.lines] } });
  } catch (err) {
    postMessage({ failed: String(err?.message ?? err) });
  }
};
