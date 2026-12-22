// OpenEvo Desk API: hands out simulation tasks, collects results and marks a
// task verified once enough different handles submit the same state_hash.

const LEASE_SECONDS = 20 * 60;
const MAX_LEASES_PER_HANDLE = 3;
const MAX_BODY_BYTES = 128 * 1024;
const MAX_RESULT_CHARS = 64 * 1024;
const POINTS = { compute: 10, evidence: 15, discovery: 25 };

const PHASES = {
  "mars-038g-human": ["extinct", "bottleneck_fragile", "adapted_stable"],
  "ocean-plus4c": ["total_collapse", "trophic_shift", "coexistence_adapted"],
};
const VERDICTS = ["supported", "contradicted", "inconclusive"];

const HANDLE_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const DOI_RE = /^10\.\d{4,9}\/[^\s"<>]{1,200}$/;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(data, status = 200, headers = {}) {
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

const nowSeconds = () => Math.floor(Date.now() / 1000);

// GitHub handles are case-insensitive; folding case stops "Alice" and "alice"
// from counting as two independent contributors.
function parseHandle(raw) {
  const handle = String(raw ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    throw new HttpError(400, "bad_handle", "handle must be a valid GitHub handle");
  }
  return handle;
}

async function readJsonBody(request) {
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

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameParams(a, b) {
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

// ---------------------------------------------------------------------------
// GET /desk/next

async function deskNext(url, env) {
  const handle = parseHandle(url.searchParams.get("handle"));
  const kind = url.searchParams.get("kind") ?? "compute";
  if (kind !== "compute" && kind !== "evidence") {
    throw new HttpError(400, "bad_kind", "kind must be compute or evidence");
  }
  const now = nowSeconds();
  const leaseId = crypto.randomUUID();

  // One statement picks the task and creates the lease, so concurrent requests
  // cannot exceed the per-handle limit. A task is offered only while its best
  // agreement so far plus its live leases is short of consensus; a disputed
  // task therefore stays available until a tie-breaker arrives.
  const [, inserted] = await env.DB.batch([
    env.DB.prepare("DELETE FROM leases WHERE expires_at <= ?1").bind(now),
    env.DB.prepare(
      `INSERT INTO leases (lease_id, task_id, handle, expires_at, created_at)
       SELECT ?1, t.id, ?2, ?3, ?4
         FROM tasks t
        WHERE t.kind = ?5 AND t.status = 'open'
          AND (SELECT COUNT(*) FROM leases WHERE handle = ?2) < ?6
          AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = t.id AND s.handle = ?2)
          AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.task_id = t.id AND l.handle = ?2)
          AND (SELECT COUNT(*) FROM leases l WHERE l.task_id = t.id)
            + COALESCE((SELECT COUNT(*) FROM submissions s WHERE s.task_id = t.id
                         GROUP BY s.state_hash ORDER BY COUNT(*) DESC LIMIT 1), 0)
            < t.required_consensus
        ORDER BY (SELECT COUNT(*) FROM submissions s WHERE s.task_id = t.id) DESC,
                 t.created_at, t.id
        LIMIT 1
       RETURNING task_id`,
    ).bind(leaseId, handle, now + LEASE_SECONDS, now, kind, MAX_LEASES_PER_HANDLE),
  ]);

  const taskId = inserted.results[0]?.task_id;
  if (!taskId) {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM leases WHERE handle = ?1")
      .bind(handle).first();
    if (n >= MAX_LEASES_PER_HANDLE) {
      throw new HttpError(429, "lease_limit",
        `a handle may hold at most ${MAX_LEASES_PER_HANDLE} leases at once`);
    }
    return json({ task: null, lease: null });
  }

  const t = await env.DB.prepare(
    `SELECT id, kind, scenario_id, params_json, seed, engine_version, required_consensus
       FROM tasks WHERE id = ?1`,
  ).bind(taskId).first();
  const { params_json, ...task } = t;
  return json({
    task: { ...task, params: JSON.parse(params_json) },
    lease: { lease_id: leaseId, handle, expires_at: now + LEASE_SECONDS },
  });
}

// ---------------------------------------------------------------------------
// POST /desk/beat

async function deskBeat(url, env) {
  const leaseId = url.searchParams.get("lease") ?? "";
  const now = nowSeconds();
  const row = await env.DB.prepare(
    `UPDATE leases SET expires_at = ?1 WHERE lease_id = ?2 AND expires_at > ?3
     RETURNING lease_id, task_id, expires_at`,
  ).bind(now + LEASE_SECONDS, leaseId, now).first();
  if (!row) throw new HttpError(410, "lease_gone", "lease is unknown or has expired");
  return json({ lease: row });
}

// ---------------------------------------------------------------------------
// POST /desk/submit

function parseDois(raw, required) {
  const list = raw ?? [];
  if (!Array.isArray(list) || list.length > 10) {
    throw new HttpError(400, "bad_doi", "doi_citations must be an array of at most 10 DOIs");
  }
  const dois = [...new Set(list.map((d) => String(d).trim().toLowerCase()))];
  if (!dois.every((d) => DOI_RE.test(d))) {
    throw new HttpError(400, "bad_doi", "each citation must be a bare DOI such as 10.1000/xyz123");
  }
  if (required && dois.length === 0) {
    throw new HttpError(400, "bad_doi", "evidence submissions need at least one DOI");
  }
  return dois;
}

function checkComputeResult(result, task) {
  const matches = result.scenario_id === task.scenario_id
    && result.engine_version === task.engine_version
    && result.seed === task.seed
    && sameParams(result.params, JSON.parse(task.params_json));
  if (!matches) {
    throw new HttpError(422, "wrong_task", "result does not belong to the leased task");
  }
  if (!PHASES[task.scenario_id]?.includes(result.phase_label)) {
    throw new HttpError(422, "bad_result", "unknown phase_label");
  }
}

function checkEvidenceResult(resultText, result, task) {
  // The verdict is hashed, so its text form has to be unique.
  const canonical = JSON.stringify({ task_id: task.id, verdict: result.verdict });
  if (!VERDICTS.includes(result.verdict) || resultText !== canonical) {
    throw new HttpError(422, "bad_result",
      `evidence result_json must be exactly {"task_id":"${task.id}","verdict":"${VERDICTS.join("|")}"}`);
  }
}

// Discoveries are stable adaptation, or the narrow band next to a tipping
// point: a fragile population that survived, or a food web that shifted
// without losing a guild.
function isDiscovery(result) {
  switch (result.phase_label) {
    case "adapted_stable":
    case "coexistence_adapted":
    case "bottleneck_fragile":
      return true;
    case "trophic_shift":
      return result.tipping_gen === null;
    default:
      return false;
  }
}

function evidenceParams(task, result) {
  return JSON.stringify({
    claim: `${task.scenario_id} reaches phase ${result.phase_label}`,
    instructions: "Find peer-reviewed work that supports or contradicts this regime; "
      + "submit a verdict and the DOIs.",
    phase_label: result.phase_label,
    source_params: JSON.parse(task.params_json),
    source_task_id: task.id,
  });
}

async function deskSubmit(request, env) {
  const body = await readJsonBody(request);
  const handle = parseHandle(body.handle);
  const leaseId = String(body.lease_id ?? "");
  const stateHash = String(body.state_hash ?? "");
  const resultText = body.result_json;
  if (!HASH_RE.test(stateHash)) {
    throw new HttpError(400, "bad_hash", "state_hash must be 64 lowercase hex characters");
  }
  if (typeof resultText !== "string" || resultText.length > MAX_RESULT_CHARS) {
    throw new HttpError(400, "bad_result", "result_json must be a canonical JSON string");
  }

  const now = nowSeconds();
  const task = await env.DB.prepare(
    `SELECT t.*, l.handle AS lease_handle FROM leases l JOIN tasks t ON t.id = l.task_id
      WHERE l.lease_id = ?1 AND l.expires_at > ?2`,
  ).bind(leaseId, now).first();
  if (!task) throw new HttpError(410, "lease_gone", "lease is unknown or has expired");
  if (task.lease_handle !== handle) {
    throw new HttpError(403, "wrong_handle", "lease belongs to a different handle");
  }

  // The hash must describe the submitted bytes, so equal hashes mean equal results.
  if (await sha256Hex(resultText) !== stateHash) {
    throw new HttpError(422, "hash_mismatch", "state_hash is not the sha256 of result_json");
  }
  let result;
  try {
    result = JSON.parse(resultText);
  } catch {
    throw new HttpError(422, "bad_result", "result_json is not valid JSON");
  }
  if (!isObject(result)) throw new HttpError(422, "bad_result", "result_json must be an object");

  const isCompute = task.kind === "compute";
  if (isCompute) checkComputeResult(result, task);
  else checkEvidenceResult(resultText, result, task);
  const dois = parseDois(body.doi_citations, !isCompute);
  const discovery = isCompute && isDiscovery(result);

  // D1 runs a batch as one transaction. Every step re-checks its own
  // precondition, so races and retries cannot double-count anything.
  const statements = [
    env.DB.prepare(
      `INSERT INTO submissions (task_id, handle, state_hash, result_json, doi_citations_json, created_at)
       SELECT l.task_id, l.handle, ?1, ?2, ?3, ?4
         FROM leases l JOIN tasks t ON t.id = l.task_id
        WHERE l.lease_id = ?5 AND l.handle = ?6 AND l.expires_at > ?4 AND t.status = 'open'`,
    ).bind(stateHash, resultText, JSON.stringify(dois), now, leaseId, handle),
    env.DB.prepare("DELETE FROM leases WHERE lease_id = ?1").bind(leaseId),
    env.DB.prepare(
      `UPDATE tasks
          SET status = 'verified', verified_hash = ?2, verified_result_json = ?3, verified_at = ?4,
              discovered_by = CASE WHEN ?5 = 1 THEN
                (SELECT handle FROM submissions WHERE task_id = ?1 AND state_hash = ?2
                  ORDER BY id LIMIT 1) END
        WHERE id = ?1 AND status = 'open'
          AND (SELECT COUNT(DISTINCT handle) FROM submissions
                WHERE task_id = ?1 AND state_hash = ?2) >= required_consensus`,
    ).bind(task.id, stateHash, resultText, now, discovery ? 1 : 0),
    env.DB.prepare(
      `INSERT INTO leaderboard (handle, verified_compute_tasks, verified_evidence_tasks,
                                discoveries, points, updated_at)
       SELECT handle, c, e, d, c * ?3 + e * ?4 + d * ?5, ?6 FROM (
         SELECT s.handle AS handle, SUM(t.kind = 'compute') AS c, SUM(t.kind = 'evidence') AS e,
                SUM(COALESCE(t.discovered_by = s.handle, 0)) AS d
           FROM submissions s JOIN tasks t ON t.id = s.task_id
          WHERE t.status = 'verified' AND s.state_hash = t.verified_hash
            AND s.handle IN (SELECT s2.handle FROM submissions s2 JOIN tasks t2 ON t2.id = s2.task_id
                              WHERE s2.task_id = ?1 AND s2.state_hash = ?2
                                AND t2.status = 'verified' AND t2.verified_hash = ?2)
          GROUP BY s.handle)
        WHERE true
       ON CONFLICT (handle) DO UPDATE SET
         verified_compute_tasks = excluded.verified_compute_tasks,
         verified_evidence_tasks = excluded.verified_evidence_tasks,
         discoveries = excluded.discoveries,
         points = excluded.points,
         updated_at = excluded.updated_at`,
    ).bind(task.id, stateHash, POINTS.compute, POINTS.evidence, POINTS.discovery, now),
  ];
  if (discovery) {
    statements.push(env.DB.prepare(
      `INSERT OR IGNORE INTO tasks (id, kind, scenario_id, params_json, seed, engine_version, created_at)
       SELECT 'evidence-' || id, 'evidence', scenario_id, ?2, seed, engine_version, ?3
         FROM tasks WHERE id = ?1 AND status = 'verified' AND verified_hash = ?4`,
    ).bind(task.id, evidenceParams(task, result), now, stateHash));
  }

  let outcome;
  try {
    outcome = await env.DB.batch(statements);
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message))) {
      throw new HttpError(409, "duplicate", "this handle already submitted a result for the task");
    }
    throw err;
  }
  if (outcome[0].meta.changes !== 1) {
    throw new HttpError(409, "not_accepted", "lease or task is no longer open");
  }

  const state = await env.DB.prepare(
    `SELECT t.status, t.discovered_by, t.required_consensus,
            (SELECT COUNT(*) FROM submissions WHERE task_id = t.id) AS submissions,
            (SELECT COUNT(*) FROM submissions WHERE task_id = t.id AND state_hash = ?2) AS agreeing,
            (SELECT id FROM tasks WHERE id = 'evidence-' || t.id) AS evidence_task_id
       FROM tasks t WHERE t.id = ?1`,
  ).bind(task.id, stateHash).first();
  const consensus = state.status === "verified" ? "verified"
    : state.agreeing < state.submissions ? "disputed" : "pending";
  return json({
    accepted: true,
    task_id: task.id,
    consensus,
    agreeing: state.agreeing,
    required: state.required_consensus,
    discovered_by: state.discovered_by,
    evidence_task_id: state.evidence_task_id,
  });
}

// ---------------------------------------------------------------------------
// Public read API. Hashes and results of open tasks are never exposed here:
// anyone could copy one and "agree" with it without running the simulation.

async function apiSummary(env) {
  const [progress, submissions, contributors, feed, leaderboard] = await env.DB.batch([
    env.DB.prepare(
      `SELECT scenario_id, kind, COUNT(*) AS total, SUM(status = 'verified') AS verified,
              SUM(discovered_by IS NOT NULL) AS discoveries
         FROM tasks GROUP BY scenario_id, kind ORDER BY scenario_id, kind`),
    env.DB.prepare("SELECT COUNT(*) AS n FROM submissions"),
    env.DB.prepare("SELECT COUNT(DISTINCT handle) AS n FROM submissions"),
    env.DB.prepare(
      `SELECT s.id, s.handle, s.task_id, t.kind, t.scenario_id, s.created_at,
              t.status AS task_status,
              CASE WHEN t.status = 'verified' THEN s.state_hash = t.verified_hash END AS matched,
              CASE WHEN t.kind = 'compute'
                   THEN json_extract(t.verified_result_json, '$.phase_label') END AS phase_label
         FROM submissions s JOIN tasks t ON t.id = s.task_id ORDER BY s.id DESC LIMIT 30`),
    env.DB.prepare(
      `SELECT handle, verified_compute_tasks, verified_evidence_tasks, discoveries, points, updated_at
         FROM leaderboard ORDER BY points DESC, updated_at, handle LIMIT 50`),
  ]);
  const totals = { tasks: 0, verified: 0, discoveries: 0 };
  for (const r of progress.results) {
    totals.tasks += r.total;
    totals.verified += r.verified;
    totals.discoveries += r.discoveries;
  }
  return json({
    totals: {
      ...totals,
      submissions: submissions.results[0].n,
      contributors: contributors.results[0].n,
    },
    progress: progress.results,
    live_feed: feed.results.map((r) => ({
      ...r, matched: r.matched === null ? null : Boolean(r.matched),
    })),
    leaderboard: leaderboard.results,
  });
}

async function apiPhaseMap(url, env) {
  const scenario = url.searchParams.get("scenario") ?? "";
  if (!Object.hasOwn(PHASES, scenario)) {
    throw new HttpError(400, "bad_scenario",
      `scenario must be one of: ${Object.keys(PHASES).join(", ")}`);
  }
  const { results } = await env.DB.prepare(
    `SELECT id, params_json, seed, engine_version, verified_hash, discovered_by, verified_at,
            json_extract(verified_result_json, '$.phase_label') AS phase_label
       FROM tasks WHERE kind = 'compute' AND status = 'verified' AND scenario_id = ?1 ORDER BY id`,
  ).bind(scenario).all();
  return json({
    scenario_id: scenario,
    phases: PHASES[scenario],
    points: results.map(({ id, params_json, verified_hash, ...r }) => ({
      task_id: id, params: JSON.parse(params_json), state_hash: verified_hash, ...r,
    })),
  });
}

// ---------------------------------------------------------------------------

const ROUTES = {
  "/desk/next": ["GET", (req, url, env) => deskNext(url, env)],
  "/desk/beat": ["POST", (req, url, env) => deskBeat(url, env)],
  "/desk/submit": ["POST", (req, url, env) => deskSubmit(req, env)],
  "/api/summary": ["GET", (req, url, env) => apiSummary(env)],
  "/api/phase-map": ["GET", (req, url, env) => apiPhaseMap(url, env)],
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // The read API is public and may be called from any origin.
    const cors = url.pathname.startsWith("/api/") ? { "access-control-allow-origin": "*" } : {};
    try {
      const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
      if (!route) throw new HttpError(404, "not_found", "no such endpoint");
      const [method, handler] = route;
      if (request.method !== method) {
        return json({ error: "method_not_allowed", message: `use ${method}` }, 405,
          { allow: method, ...cors });
      }
      const response = await handler(request, url, env);
      for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
      return response;
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.code, message: err.message }, err.status, cors);
      }
      console.error(JSON.stringify({ path: url.pathname, error: String(err?.stack ?? err) }));
      return json({ error: "internal", message: "internal error" }, 500, cors);
    }
  },
};
