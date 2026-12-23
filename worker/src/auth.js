// GitHub sign-in, proxied by the Desk: the OAuth device flow for scripts, and the
// web flow for the page of the open world. GitHub accepts only 50 device codes an
// hour for the whole app, so a browser uses the web flow where it can.
//
// The Desk itself exchanges the code, so a client can never present a GitHub token
// that was issued to some other app. Only the web flow needs a client secret.
// No scopes are requested. The GitHub token is used once to read the
// public id and login, then dropped; the client gets a separate Desk token, of
// which only the sha256 is stored.

import { HttpError, isObject, json, nowSeconds, readJsonBody, sha256Hex } from "./http.js";

const SESSION_SECONDS = 30 * 24 * 3600;
const USER_AGENT = "nullcline-desk";
export const LOGIN_RE = /^[a-z\d][a-z\d_-]{0,99}$/;
const DEVICE_CODE_RE = /^[\w-]{1,200}$/;
const VERIFIER_RE = /^[\w-]{43,128}$/;

function clientId(env) {
  if (!env.GITHUB_CLIENT_ID) {
    throw new HttpError(503, "login_unavailable", "GitHub sign-in is not configured on this desk");
  }
  return env.GITHUB_CLIENT_ID;
}

async function github(url, init = {}) {
  let data;
  try {
    const res = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { accept: "application/json", "user-agent": USER_AGENT, ...init.headers },
    });
    data = await res.json();
    // OAuth errors may use a 4xx status, so let callers inspect `error` first.
    if (!isObject(data) || (!res.ok && !data.error)) throw new Error(`status ${res.status}`);
  } catch (err) {
    console.error(JSON.stringify({ github: new URL(url).pathname, error: String(err) }));
    throw new HttpError(502, "github_error", "GitHub did not respond as expected; try again");
  }
  return data;
}

const githubForm = (env, path, fields) => github(env.GITHUB_WEB_URL + path, {
  method: "POST", body: new URLSearchParams(fields),
});

function unexpected(data) {
  // `error` is a fixed OAuth code (bad client id, device flow disabled, ...).
  console.error(JSON.stringify({ github_oauth_error: String(data.error ?? "malformed response") }));
  return new HttpError(502, "github_error", "GitHub rejected the sign-in request");
}

// POST /auth/device
export async function authDevice(env) {
  const d = await githubForm(env, "/login/device/code", { client_id: clientId(env) });
  if (typeof d.device_code !== "string" || typeof d.user_code !== "string") throw unexpected(d);
  return json({
    device_code: d.device_code,
    user_code: d.user_code,
    verification_uri: d.verification_uri,
    expires_in: d.expires_in,
    interval: d.interval,
  });
}

// POST /auth/token {device_code}
export async function authToken(request, env) {
  const { device_code: deviceCode } = await readJsonBody(request);
  if (typeof deviceCode !== "string" || !DEVICE_CODE_RE.test(deviceCode)) {
    throw new HttpError(400, "bad_device_code", "device_code is missing or malformed");
  }
  const d = await githubForm(env, "/login/oauth/access_token", {
    client_id: clientId(env),
    device_code: deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  });
  switch (d.error) {
    case undefined: break;
    case "authorization_pending": return json({ status: "pending" });
    case "slow_down": return json({ status: "pending", interval: d.interval });
    case "access_denied": throw new HttpError(403, "access_denied", "sign-in was cancelled on GitHub");
    case "expired_token":
    case "incorrect_device_code":
      throw new HttpError(410, "device_code_expired", "the code has expired; start again");
    default: throw unexpected(d);
  }
  return signIn(env, d);
}

// GITHUB_CALLBACK_URL is the page with the sign-in button. Both steps of the web flow must name it, and
// the OAuth app must have it as its callback URL, letter for letter.
function webApp(env) {
  if (!env.GITHUB_CLIENT_SECRET) {
    throw new HttpError(503, "web_login_unavailable", "this desk offers sign-in with a code only");
  }
  return { client_id: clientId(env), redirect_uri: env.GITHUB_CALLBACK_URL };
}

// GET /auth/web: the address at GitHub. The page adds `state` and `code_challenge`, whose
// secrets never leave the browser until it comes back.
export function authWebStart(env) {
  return json({ url: `${env.GITHUB_WEB_URL}/login/oauth/authorize?${new URLSearchParams({
    ...webApp(env), prompt: "select_account", // or GitHub sends the next person at a shared computer straight back
  })}` });
}

// POST /auth/web/token {code, verifier}
export async function authWebToken(request, env) {
  const app = webApp(env);
  const { code, verifier } = await readJsonBody(request);
  if (typeof code !== "string" || !DEVICE_CODE_RE.test(code) || typeof verifier !== "string" || !VERIFIER_RE.test(verifier)) {
    throw new HttpError(400, "bad_code", "code or verifier is missing or malformed");
  }
  const d = await githubForm(env, "/login/oauth/access_token", {
    ...app, client_secret: env.GITHUB_CLIENT_SECRET, code, code_verifier: verifier,
  });
  if (d.error === "bad_verification_code") {
    throw new HttpError(410, "code_expired", "GitHub no longer accepts this sign-in; start again");
  }
  return signIn(env, d);
}

// Turns GitHub's reply to either flow into a session of the Desk.
async function signIn(env, d) {
  if (d.error || typeof d.access_token !== "string") throw unexpected(d);

  const user = await github(`${env.GITHUB_API_URL}/user`, {
    headers: { authorization: `Bearer ${d.access_token}`, accept: "application/vnd.github+json" },
  });
  const handle = String(user.login ?? "").toLowerCase();
  if (!Number.isSafeInteger(user.id) || user.id <= 0 || !LOGIN_RE.test(handle)) throw unexpected(user);
  return json({ status: "ok", ...(await createSession(env, user.id, handle)) });
}

// The numeric GitHub id is the identity. The login is display data that can be
// renamed and then registered by someone else, so whoever held it before gets a
// placeholder (':' cannot occur in a login) until their own next sign-in.
export const saveAccount = (env, githubId, handle, now) => [
  env.DB.prepare(
    "UPDATE accounts SET handle = 'renamed:' || github_id WHERE handle = ?1 AND github_id <> ?2",
  ).bind(handle, githubId),
  env.DB.prepare(
    `INSERT INTO accounts (github_id, handle, created_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (github_id) DO UPDATE SET handle = excluded.handle`,
  ).bind(githubId, handle, now),
];

async function createSession(env, githubId, handle) {
  const now = nowSeconds();
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const expiresAt = now + SESSION_SECONDS;
  await env.DB.batch([
    ...saveAccount(env, githubId, handle, now),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?1").bind(now),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, github_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(await sha256Hex(token), githubId, expiresAt, now),
    env.DB.prepare(
      `INSERT INTO lab_counters (key, value) VALUES ('total_sessions', 1)
       ON CONFLICT (key) DO UPDATE SET value = value + 1`),
  ]);
  return { token, handle, expires_at: expiresAt };
}

// Resolves the Authorization header to {github_id, handle, expires_at} or throws 401.
export async function requireSession(request, env) {
  const match = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("authorization") ?? "");
  const session = match && await env.DB.prepare(
    `SELECT a.github_id, a.handle, s.expires_at
       FROM sessions s JOIN accounts a ON a.github_id = s.github_id
      WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
  ).bind(await sha256Hex(match[1]), nowSeconds()).first();
  if (!session) {
    throw new HttpError(401, "login_required", "sign in with GitHub first",
      { "www-authenticate": "Bearer" });
  }
  return session;
}

// GET /auth/me
export function authMe(session) {
  return json({ handle: session.handle, expires_at: session.expires_at });
}

// POST /auth/logout. Ends every session of the account, so a user can also cut
// off a session they do not hold.
export async function authLogout(session, env) {
  await env.DB.prepare("DELETE FROM sessions WHERE github_id = ?1").bind(session.github_id).run();
  return json({ ok: true });
}
