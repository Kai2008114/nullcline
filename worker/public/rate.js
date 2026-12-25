// The words around the counts of worker/src/replay.js, the same on every page. No imports: the Desk uses it too.
export const NOTE = "This is an association seen in past entries, not proof that reading reports causes better ones.";

// "3 of 12 (25%)". Below ten a percentage would say more than is known, and without any there is nothing to divide.
export const kOfN = (k, n) => (n ? `${k.toLocaleString("en-US")} of ${n.toLocaleString("en-US")}${n >= 10 ? ` (${Math.round(k / n * 100)}%)` : ""}` : null);

export const passed = (c) => kOfN(c.passed, c.entries) ?? "no entries yet";
export const newBest = (c) => kOfN(c.new_best, c.passed) ?? (c.entries ? "none passed" : "no entries yet");

export const inWords = (c) => (c.entries
  ? `${passed(c)} checked ${c.entries === 1 ? "entry" : "entries"} passed.${c.passed ? ` ${newBest(c)} that passed set a new best.` : ""}`
  : "No checked entries yet.");
