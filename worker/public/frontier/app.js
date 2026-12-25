// Frontier: plays a strategy in the browser with the file that the verifier uses.
import { $, agentCard, bytes, el } from "/common.js";
import { NoStrategy, PROBLEMS, beats, evaluate } from "./engine.js";

const WORDS = { // what went wrong with a strategy, in plain words
  not_an_object: "A strategy is one JSON object.", wrong_fields: "It has a field that this problem does not know, or lacks one.",
  wrong_length: "A list in it is too short or too long.", over_budget: "It uses more than the problem allows in all.",
  not_bred_yet: "It releases animals before the programme has them.",
};
const select = $("problem"), box = $("strategy"), result = $("result"), numbers = $("numbers");
const start = (id) => Number(document.querySelector(`[data-start="${id}"]`).textContent.replaceAll(",", ""));
const label = (key) => key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()).replace("permille", "(thousandths)");

function show(id) {
  select.value = id;
  box.value = JSON.stringify(PROBLEMS[id].baseline);
  result.textContent = "The starting strategy is in the box.";
  numbers.replaceChildren();
}
function play() {
  const id = select.value;
  let played;
  try {
    played = evaluate(id, JSON.parse(box.value));
  } catch (err) {
    if (!(err instanceof NoStrategy || err instanceof SyntaxError)) throw err;
    result.textContent = err instanceof SyntaxError ? "This is not JSON." : `Not a strategy for this problem. ${WORDS[err.code] ?? `Reason: ${err.code.replaceAll("_", " ")}.`}`;
    numbers.replaceChildren();
    return;
  }
  const { outcomes, score, ...rest } = played, first = start(id);
  result.textContent = `Score ${bytes(score)} over ${outcomes.length} runs. ${beats(id, score, first) ? "Better than" : score === first ? "The same as" : "Not better than"} the start of ${bytes(first)}; ${PROBLEMS[id].better} is better.`;
  numbers.replaceChildren(...Object.entries(rest).map(([key, value]) => el("div", {}, el("dt", { textContent: label(key) }), el("dd", { textContent: bytes(value) }))));
}

for (const [id, problem] of Object.entries(PROBLEMS)) select.append(el("option", { value: id, textContent: problem.title }));
select.addEventListener("change", () => show(select.value));
$("reset").addEventListener("click", () => show(select.value));
$("play").addEventListener("click", play);
for (const button of document.querySelectorAll("[data-try]")) {
  button.addEventListener("click", () => { show(button.dataset.try); $("try").scrollIntoView(); box.focus({ preventScroll: true }); });
}
show(Object.keys(PROBLEMS)[0]);
agentCard($("agent"));
