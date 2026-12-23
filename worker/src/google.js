// Google sign-in for the open world, by redirect: the page sends people to Google and comes back with a
// code, which the Desk exchanges. Only the scope `openid` is requested, so Google tells the Desk an
// account number and no name or e-mail address. The Desk stores the sha256 of that number.
//
// One person can own many Google accounts, so these accounts take part in the open world only
// (`player` in ROUTES) where at most 12 of them enter an epoch, after the GitHub accounts.

import { createSession } from "./auth.js";
import { HttpError, isObject, json, nowSeconds, readJsonBody, sha256Hex } from "./http.js";

// They share the column github_id with GitHub's ids, which are about 10^7 times smaller. Safe integers
// end at 9.007e15. Ids are hashed into the epochs of the world, so this number never changes.
const FIRST_ID = 8_000_000_000_000_000;
export const isGoogle = (id) => id > FIRST_ID;
export const GITHUB_ONLY = (column) => `${column} <= ${FIRST_ID}`; // SQL

const CODE_RE = /^[\w./~-]{1,512}$/;
const VERIFIER_RE = /^[\w-]{43,128}$/;

export const googleReady = (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

function app(env) {
  if (!googleReady(env)) throw new HttpError(503, "google_unavailable", "this desk offers no Google sign-in");
  return { client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.SIGN_IN_PAGE };
}

// GET /auth/google: the address at Google. The page adds `state`, `code_challenge` and a `nonce` equal to
// the challenge.
export function googleStart(env) {
  return json({ url: `${env.GOOGLE_AUTH_URL}?${new URLSearchParams({
    ...app(env), response_type: "code", scope: "openid", prompt: "select_account",
  })}` });
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
const challengeOf = async (verifier) =>
  base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

function refused(why) {
  console.error(JSON.stringify({ google_oauth_error: String(why) }));
  return new HttpError(502, "google_error", "Google did not respond as expected");
}

// The token comes from Google itself over TLS, in the reply to a request with the client secret. Google's
// OpenID Connect guide accepts that in place of checking the signature. It must never come from a client.
async function subject(env, idToken, verifier) {
  let claims;
  try {
    claims = JSON.parse(atob(idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    throw refused("unreadable id_token");
  }
  const { iss, aud, exp, sub, nonce } = isObject(claims) ? claims : {};
  if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") throw refused("iss");
  if (aud !== env.GOOGLE_CLIENT_ID) throw refused("aud");
  if (!(exp > nowSeconds())) throw refused("exp");
  if (nonce !== await challengeOf(verifier)) throw refused("nonce");
  if (typeof sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(sub)) throw refused("sub");
  return sub;
}

// POST /auth/google/token {code, verifier}
export async function googleToken(request, env) {
  const { client_id, redirect_uri } = app(env);
  const { code, verifier } = await readJsonBody(request);
  if (typeof code !== "string" || !CODE_RE.test(code) || typeof verifier !== "string" || !VERIFIER_RE.test(verifier)) {
    throw new HttpError(400, "bad_code", "code or verifier is missing or malformed");
  }
  let d;
  try {
    const res = await fetch(env.GOOGLE_TOKEN_URL, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        client_id, redirect_uri, client_secret: env.GOOGLE_CLIENT_SECRET, code, code_verifier: verifier, grant_type: "authorization_code",
      }),
    });
    d = await res.json();
    if (!isObject(d) || (!res.ok && !d.error)) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw refused(err);
  }
  if (d.error === "invalid_grant") {
    throw new HttpError(410, "code_expired", "Google no longer accepts this sign-in; start again");
  }
  if (d.error || typeof d.id_token !== "string") throw refused(d.error ?? "no id_token");

  const key = await sha256Hex(`google|${await subject(env, d.id_token, verifier)}`);
  const [, found] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO google_accounts (subject_sha256) SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM google_accounts WHERE subject_sha256 = ?1)",
    ).bind(key),
    env.DB.prepare("SELECT n FROM google_accounts WHERE subject_sha256 = ?1").bind(key),
  ]);
  const { n } = found.results[0];
  // ':' cannot occur in a GitHub login, so nobody can be mistaken for a GitHub user.
  return json({ status: "ok", ...(await createSession(env, FIRST_ID + n, `google:${n}`)) });
}
