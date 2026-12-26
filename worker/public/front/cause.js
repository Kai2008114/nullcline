// The front on the page of one cause. lab.js calls the result whenever its numbers change.
import { openFront } from "/front/front.js";
import { checksOf, inOrder, linesOf } from "/front/rows.js";

// `face(account)` gives a picture. Nothing on a page from before the last deploy, which has no box for it.
export function causeFront(slug, face) {
  const box = document.getElementById("front"), front = box && openFront(box, { face });
  return front && (({ history, written, reports, working }) => {
    const checked = inOrder([...history.map((h) => ({ kind: "record", at: h.judged_at, title: `Entry ${h.entry_id}`, href: `/entry/${h.entry_id}` })),
      ...written.map(({ kind, at, text, says }) => ({ kind, at, title: text, text: says })), ...checksOf(reports)]);
    front.show([{ slug, title: null, lines: linesOf(reports), checked, working }], { limit: 6 });
  });
}
