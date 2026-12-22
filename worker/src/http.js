// Small HTTP helpers shared by the route handlers.

const MAX_BODY_BYTES = 128 * 1024;

export class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readJsonBody(request) {
  if (!request.body) throw new HttpError(400, "bad_json", "a JSON body is required");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    // Past the limit, keep draining without buffering: replying with the body
    // unread stalls the next request on the same connection.
    if (size <= MAX_BODY_BYTES) chunks.push(value);
    else chunks.length = 0;
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "too_large", "request body is too large");
  let body;
  try {
    body = JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new HttpError(400, "bad_json", "request body is not valid JSON");
  }
  if (!isObject(body)) throw new HttpError(400, "bad_json", "body must be a JSON object");
  return body;
}

// Counters live in Cloudflare's rate limiter, per location and approximate.
// Nothing about the key (such as an IP address) is written to the database.
export async function rateLimit(limiter, key) {
  const { success } = await limiter.limit({ key });
  if (!success) {
    throw new HttpError(429, "rate_limited", "too many requests; retry in a minute",
      { "retry-after": "60" });
  }
}

// One IPv6 subscriber usually controls a whole /64, so that is the unit.
export function clientNetwork(request) {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array(Math.max(0, zeros)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
