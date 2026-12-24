// The feedback form at the end of every page. common.js loads it when somebody asks for it.
import { el } from "/common.js";

const MAX = 1000; // characters, as in worker/src/feedback.js
const CLEAR = "Clear"; // as in worker/src/feedback.js
const PROBLEMS = {
  rate_limited: "Too many messages from your network. Try again in a minute.",
  feedback_full: "The box is full for today. Try again tomorrow, or open an issue on GitHub.",
};

// Returns what went wrong, or nothing.
async function send(message) {
  try {
    const res = await fetch("/desk/feedback", { method: "POST", credentials: "omit",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ page: location.pathname, message }) });
    return res.ok ? undefined : (await res.json().catch(() => ({}))).error ?? "unknown";
  } catch {
    return "offline";
  }
}

function thank(box, words, sent) {
  const thanks = el("p", { tabIndex: -1, textContent: words });
  box.replaceChildren(thanks);
  thanks.focus();
  sent?.();
}

// The answer "Yes" to "Was this page clear?". The Desk counts these apart from written messages.
export async function sayClear(box, sent) {
  const problem = await send(CLEAR);
  if (problem) throw new Error(problem); // common.js offers the button again
  thank(box, "Thank you. Good to know.", sent);
}

export function openFeedback(box, sent) {
  const text = el("textarea", { id: "feedback-text", maxLength: MAX, required: true, autofocus: true }); // a dialog starts there
  const button = el("button", { type: "submit", textContent: "Send" });
  const note = el("p");
  note.setAttribute("role", "status");
  const issue = `https://github.com/taiwancapex/nullcline/issues/new?title=${encodeURIComponent(`Feedback on ${location.pathname}`)}`;
  const form = el("form", {},
    el("label", { htmlFor: text.id, textContent: "What is wrong, missing or unclear on this page?" }), text,
    el("p", {}, "We store your text, the address of this page and the time, not who you are, so we cannot reply. For an answer, ",
      el("a", { href: issue, textContent: "open an issue on GitHub" }), "."),
    el("div", { className: "feedback-row" }, button, note));
  text.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) form.requestSubmit();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!text.value.trim()) {
      note.textContent = "Write something first.";
      return text.focus();
    }
    button.disabled = true;
    note.textContent = "Sending\u2026";
    const problem = await send(text.value);
    if (!problem) return thank(box, "Sent. Thank you, it helps us fix this page.", sent);
    button.disabled = false;
    note.textContent = PROBLEMS[problem] ?? "It could not be sent. Your text is still here, so try again.";
  });
  box.replaceChildren(form);
  text.focus();
}
