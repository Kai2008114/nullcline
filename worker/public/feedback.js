// The feedback form at the end of every page. common.js loads it when somebody asks for it.
import { el } from "/common.js";

const MAX = 1000; // characters, as in worker/src/feedback.js
const PROBLEMS = {
  rate_limited: "Too many messages from your network. Try again in a minute.",
  feedback_full: "The box is full for today. Try again tomorrow, or open an issue on GitHub.",
};

export function openFeedback(box) {
  const page = location.pathname;
  const text = el("textarea", { id: "feedback-text", maxLength: MAX, required: true });
  const send = el("button", { type: "submit", textContent: "Send" });
  const note = el("p");
  note.setAttribute("role", "status");
  const issue = `https://github.com/taiwancapex/nullcline/issues/new?title=${encodeURIComponent(`Feedback on ${page}`)}`;
  const form = el("form", {},
    el("label", { htmlFor: text.id, textContent: "What is wrong, missing or unclear on this page?" }), text,
    el("p", {}, "We store your text, the address of this page and the time, not who you are, so we cannot reply. For an answer, ",
      el("a", { href: issue, textContent: "open an issue on GitHub" }), "."),
    el("div", { className: "feedback-row" }, send, note));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!text.value.trim()) {
      note.textContent = "Write something first.";
      return text.focus();
    }
    send.disabled = true;
    note.textContent = "Sending\u2026";
    let problem;
    try {
      const res = await fetch("/desk/feedback", { method: "POST", credentials: "omit",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ page, message: text.value }) });
      if (!res.ok) problem = (await res.json().catch(() => ({}))).error ?? "unknown";
    } catch {
      problem = "offline";
    }
    if (!problem) {
      const thanks = el("p", { tabIndex: -1, textContent: "Sent. Thank you, it helps us fix this page." });
      box.replaceChildren(thanks);
      return thanks.focus();
    }
    send.disabled = false;
    note.textContent = PROBLEMS[problem] ?? "It could not be sent. Your text is still here, so try again.";
  });
  box.replaceChildren(form);
  text.focus();
}
