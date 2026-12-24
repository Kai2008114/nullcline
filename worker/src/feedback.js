// What visitors say about a page. Nobody signs in for it, and nothing about the sender is stored: /privacy says so.
import { HttpError, clientNetwork, json, nowSeconds, rateLimit, readJsonBody } from "./http.js";

const MAX = 1000; // characters, as in worker/public/feedback.js
const PER_DAY = 200; // from everybody together, so that nobody can fill the database
const CLEAR = "Clear"; // the answer "Yes" to "Was this page clear?", which has its own 200 a day: written messages keep their room

export async function postFeedback({ request, env }) {
  // Browsers always say where a request comes from: another site must not send from its visitors' computers.
  if ((request.headers.get("sec-fetch-site") ?? "same-origin") !== "same-origin") {
    throw new HttpError(403, "wrong_site", "feedback is sent from the page itself");
  }
  await rateLimit(env.LOGIN_LIMITER, `feedback ${clientNetwork(request)}`); // its own counter
  const { page, message } = await readJsonBody(request);
  if (typeof page !== "string" || !/^\/[a-z0-9/-]{0,60}$/.test(page)) throw new HttpError(400, "bad_page", "page must be the path of a page");
  // Control characters could change the terminal in which this is read.
  const text = typeof message === "string" ? message.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ").trim() : "";
  if (!text || text.length > MAX) throw new HttpError(400, "bad_message", `message must have 1 to ${MAX} characters`);
  const { meta } = await env.DB.prepare(
    `INSERT INTO feedback (page, message, created_at) SELECT ?1, ?2, ?3
      WHERE (SELECT COUNT(*) FROM feedback WHERE created_at > ?3 - 86400 AND (message = '${CLEAR}') = (?2 = '${CLEAR}')) < ${PER_DAY}`,
  ).bind(page, text, nowSeconds()).run();
  if (!meta.changes) throw new HttpError(429, "feedback_full", "no more feedback today", { "retry-after": "3600" });
  return json({ ok: true }, 201);
}
