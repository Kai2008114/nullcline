// The reports of a cause: what others tried, and what they left open. The words are strangers',
// so they are only ever inserted as text. lab.js shows them as cards, and trail/app.js as a map.
import { getJson } from "/common.js";

// In production a file in R2, which costs no Worker requests. A cause without a report has none.
export async function load(cause) {
  const api = `/api/reports?cause=${cause}`;
  if (location.hostname !== "nullcline.taiwancapex.com") return getJson(api);
  return getJson(`https://nullcline-live.taiwancapex.com/reports/${cause}.json`).catch(() => getJson(api));
}
