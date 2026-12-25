// "Where others stopped" on the front page: the newest open end of a cause, for the three causes where somebody
// stopped last. A script of its own, so that a page from after a deploy never meets a home.js from before it.
import { $, el, everyMinute } from "/common.js";
import { openFront } from "/front/front.js";
import { linesOf } from "/front/rows.js";
import { load } from "/reports.js";

const SHOWN = 3;
// The cards further down the page say which causes there are, and what each is called.
const causes = ["hutter", ...[...document.querySelectorAll("[data-to-beat]")].map((d) => d.dataset.toBeat)]
  .map((slug) => ({ slug, title: document.querySelector(`#causes h2 a[href="/${slug}"]`).textContent }));

let done = false; // reports are rare, so they are loaded once per visit, and again only if that failed
everyMinute(async () => {
  if (done) return;
  const all = await Promise.allSettled(causes.map(async (c) => ({ ...c, lines: linesOf((await load(c.slug)).reports).slice(0, 1), checked: [], working: [] })));
  const ends = all.filter((a) => a.value?.lines.length).map((a) => a.value).sort((a, b) => b.lines[0].end.at - a.lines[0].end.at).slice(0, SHOWN);
  if (ends.length) {
    done = true;
    openFront($("front"), {}).show(ends);
  } else {
    $("front").replaceChildren(el("p", { className: "soft", textContent: "Open ends could not be loaded. The page tries again every minute." }));
  }
});
