// Runs populations off the page's main thread. One message in, one result out.
import { simulate } from "./engine.js";

onmessage = ({ data: { settings, until, traced, tag } }) => {
  const trace = traced ? [] : null, end = simulate(settings, trace, until);
  postMessage({ tag, seed: settings.seed, end, sizes: trace?.map((t) => t.size) });
};
