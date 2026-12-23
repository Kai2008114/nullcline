// Tries a design in possible futures, away from the page's own thread.
import { futures, start } from "./scout.js";

onmessage = ({ data: { state, design, ...options } }) => {
  try {
    const first = start(state, design);
    if (first.error) return postMessage({ refused: first.message });
    const all = futures(state, design, { ...options, onRun: (run) => postMessage({ run }) });
    postMessage({ done: { ...all, lines: [...first.lines, ...all.lines] } });
  } catch (err) {
    postMessage({ failed: String(err?.message ?? err) });
  }
};
