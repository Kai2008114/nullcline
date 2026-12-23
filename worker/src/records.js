// Public records of accepted work: /u/<github_id>, /entry/<id> and the SVG badges.
//
// Only numbers and handles that are already public appear here. Addresses use the GitHub
// id, because a login can be renamed and then registered by someone else.

import { SHARE, WITH_IDEA, ideaUrl } from "./hutter.js";
import { nowSeconds } from "./http.js";
import { speed } from "../public/life/engine.js";
import notes, { attempts } from "./notes.js";

const SITE = "https://nullcline.taiwancapex.com";
const LIVE = "https://nullcline-live.taiwancapex.com";
const BADGE_RETRY_SECONDS = 2 * 3600;
const ID_RE = /^[1-9]\d{0,15}$/;

const badgeKey = (githubId) => `badge/${githubId}.svg`;
// For the submit script and the account's page. An account with accepted work has both.
export const shareLinks = (githubId) => ({
  profile_url: `${SITE}/u/${githubId}`,
  badge_markdown: `[![Nullcline](${LIVE}/${badgeKey(githubId)})](${SITE}/u/${githubId})`,
});
const bytes = (n) => n.toLocaleString("en-US");
const plural = (n, one, many = `${one}s`) => `${bytes(n)} ${n === 1 ? one : many}`;
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------------------
// Badge. Compression work, matrix schemes, spaceships and simulation runs are different things, so
// they are never added up: a badge shows records if there are any, else ideas, else schemes, else
// spaceships, else runs, else warm-ups.

// What schemes saved: multiplications if there are any, and additions otherwise.
function savedText({ saved_multiplications: m, saved_additions: a }) {
  return m ? `${plural(m, "multiplication")} saved` : a ? `${plural(a, "addition")} saved` : "";
}

function badgeText({ records, ideas, credit_bytes, schemes, ships, saved_cells, runs, warmups, ...saved }) {
  if (records) return `${plural(records, "record")} · ${plural(credit_bytes, "byte")} saved`;
  if (ideas) return `${plural(ideas, "idea")} used · ${plural(credit_bytes, "byte")} saved`;
  if (schemes) return [plural(schemes, "matrix scheme"), savedText(saved)].filter(Boolean).join(" · ");
  if (ships) return `${plural(ships, "spaceship")} · ${plural(saved_cells, "cell")} saved`;
  if (runs) return plural(runs, "verified run");
  if (warmups) return `${plural(warmups, "warm-up")} solved`;
  return null;
}

function badgeSvg(text) {
  const label = "Nullcline";
  // textLength makes the text fit whatever font the reader has.
  const [a, b] = [label, text].map((t) => Math.round(t.length * 6.3));
  const [left, width] = [a + 16, a + b + 32];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="22" viewBox="0 0 ${width} 22" role="img" aria-label="${label}: ${text}">`
    + `<title>${label}: ${text}</title>`
    + `<rect x=".5" y=".5" width="${width - 1}" height="21" rx="3.5" fill="#fff" stroke="#1d4ed8"/>`
    + `<path d="M4 0H${left}V22H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4z" fill="#1d4ed8"/>`
    + `<g font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">`
    + `<text x="8" y="15" fill="#fff" textLength="${a}">${label}</text>`
    + `<text x="${left + 8}" y="15" fill="#0b2545" textLength="${b}">${text}</text></g></svg>`;
}

// credit_bytes is what the boards show: the account's own entries without the shares of
// idea authors, plus its shares as an idea author. saved_bytes is the whole of its entries.
async function achievements(env, githubIds) {
  const { results } = await env.DB.prepare(
    `SELECT a.github_id, a.handle, COALESCE(h.records, 0) AS records, COALESCE(h.saved_bytes, 0) AS saved_bytes,
            COALESCE(h.credit_bytes, 0) + COALESCE(i.credit_bytes, 0) AS credit_bytes, COALESCE(i.ideas, 0) AS ideas,
            COALESCE(i.credit_bytes, 0) AS idea_credit_bytes,
            COALESCE(h.schemes, 0) AS schemes, COALESCE(h.saved_multiplications, 0) AS saved_multiplications,
            COALESCE(h.saved_additions, 0) AS saved_additions,
            COALESCE(h.ships, 0) AS ships, COALESCE(h.saved_cells, 0) AS saved_cells,
            COALESCE(h.warmups, 0) AS warmups, COALESCE(l.verified_compute_tasks, 0) AS runs,
            COALESCE(l.verified_evidence_tasks, 0) AS reviews
       FROM accounts a LEFT JOIN leaderboard l ON l.github_id = a.github_id
            LEFT JOIN (SELECT e.github_id, SUM(e.task_id NOT LIKE 'warmup-%' AND r.entry_id IS NULL AND s.entry_id IS NULL) AS records,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND r.entry_id IS NOT NULL) AS schemes,
                              SUM(r.saved_multiplications) AS saved_multiplications, SUM(r.saved_additions) AS saved_additions,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND s.entry_id IS NOT NULL) AS ships, SUM(s.saved_cells) AS saved_cells,
                              SUM(e.credit_bytes) AS saved_bytes, SUM(e.credit_bytes - ${SHARE}) AS credit_bytes,
                              COUNT(DISTINCT CASE WHEN e.task_id LIKE 'warmup-%' THEN e.task_id END) AS warmups
                         FROM ${WITH_IDEA} LEFT JOIN scheme_results r ON r.entry_id = e.id
                              LEFT JOIN life_results s ON s.entry_id = e.id
                        WHERE +e.status = 'verified' AND e.github_id IN (SELECT value FROM json_each(?1)) -- + keeps the github_id index
                        GROUP BY e.github_id) h ON h.github_id = a.github_id
            LEFT JOIN (SELECT u.github_id, COUNT(DISTINCT u.idea) AS ideas, SUM(${SHARE}) AS credit_bytes
                         FROM hutter_idea_uses u JOIN hutter_entries e ON e.id = u.entry_id
                        WHERE e.status = 'verified' AND u.share_percent > 0
                          AND u.github_id IN (SELECT value FROM json_each(?1))
                        GROUP BY u.github_id) i ON i.github_id = a.github_id
      WHERE a.github_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(githubIds)).all();
  return results;
}

// Badges are files in the public bucket. GitHub fetches README images from a few shared
// addresses, which would run into the Worker's limit per address.
// A failure only delays a badge: the hourly run writes recent ones again.
export async function publishBadges(env, githubIds) {
  try {
    if (!githubIds.length) return;
    for (const account of await achievements(env, githubIds)) {
      const text = badgeText(account);
      if (!text) continue;
      await env.PUBLIC.put(badgeKey(account.github_id), badgeSvg(text), {
        httpMetadata: { contentType: "image/svg+xml", cacheControl: "public, max-age=600" },
      });
    }
  } catch (err) {
    console.error(JSON.stringify({ badges: githubIds.length, error: String(err?.message ?? err) }));
  }
}

// The submitter's badge and the idea author's. Runs after the reply to the judge, so a
// failure must not reach it.
export async function publishEntryBadges(env, entryId) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT github_id FROM hutter_entries WHERE id = ?1
        UNION SELECT github_id FROM hutter_idea_uses WHERE entry_id = ?1 AND share_percent > 0`).bind(entryId).all();
    await publishBadges(env, results.map((r) => r.github_id));
  } catch (err) {
    console.error(JSON.stringify({ badges_of_entry: entryId, error: String(err?.message ?? err) }));
  }
}

export async function publishTaskBadges(env, taskId, stateHash) {
  const { results } = await env.DB.prepare(
    "SELECT github_id FROM submissions WHERE task_id = ?1 AND state_hash = ?2").bind(taskId, stateHash).all();
  await publishBadges(env, results.map((r) => r.github_id));
}

export async function refreshRecentBadges(env) {
  const { results } = await env.DB.prepare(
    `SELECT github_id FROM hutter_entries WHERE status = 'verified' AND judged_at > ?1
      UNION SELECT u.github_id FROM hutter_idea_uses u JOIN hutter_entries e ON e.id = u.entry_id
             WHERE e.status = 'verified' AND e.judged_at > ?1 AND u.share_percent > 0
      UNION SELECT github_id FROM leaderboard WHERE updated_at > ?1 LIMIT 200`,
  ).bind(nowSeconds() - BADGE_RETRY_SECONDS).all();
  await publishBadges(env, results.map((r) => r.github_id));
}

// ---------------------------------------------------------------------------
// Pages. They are rendered here so that link previews show the result.
// Everything inserted goes through escape(), except HTML built in this file.

function page(title, description, path, body, status = 200) {
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | Nullcline</title>
<meta name="description" content="${escape(description)}">
<link rel="canonical" href="${SITE}${escape(path)}">
<link rel="icon" type="image/png" href="/brand/icon-64.png">
<meta property="og:site_name" content="Nullcline">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${SITE}${escape(path)}">
<meta property="og:image" content="${SITE}/brand/og.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="preload" href="/brand/fonts/inter-v21.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/brand/fonts/space-grotesk-v22.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/records.css">
<header>
  <a class="brand" href="/" aria-label="Nullcline home"><picture><source srcset="/brand/logo-dark-408.webp" media="(prefers-color-scheme: dark)"><img src="/brand/logo-light-408.webp" alt="Nullcline" width="136" height="36"></picture></a>
  <nav aria-label="Main">
    <a href="/#causes">Causes</a>
    <a href="/hutter">Hutter<span class="wide"> Prize</span></a>
    <a href="/fmm">Matrices</a>
    <a href="/sim"><span class="wide">Phase </span>maps</a>
    <a href="/climate">Climate</a>
    <a class="wide" href="https://taiwancapex.com/">TaiwanCapex</a>
  </nav>
</header>
<main class="record">
${body}
</main>
<footer>
  <p>Nullcline is an independent open-source project hosted by <a href="https://taiwancapex.com/">TaiwanCapex</a>. It is not affiliated with the Hutter Prize.</p>
</footer>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": status === 200 ? "public, max-age=60" : "no-store",
      "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      // As in public/_headers, which covers static files only.
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    },
  });
}

const notFound = (path, text) => page("Nothing here", text, path, `  <h1>Nothing here</h1>\n  <p>${escape(text)}</p>`, 404);

// After a rename that somebody else took over, auth.js stores 'renamed:<id>'.
const isLogin = (handle) => !handle.includes(":");
const person = (row) => (isLogin(row.handle) ? `@${row.handle}` : `GitHub user ${row.github_id}`);
const row = (label, html) => `      <tr><th scope="row">${label}</th><td>${html}</td></tr>`;
const table = (rows) => `    <table>\n      <tbody>\n${rows.filter(Boolean).join("\n")}\n      </tbody>\n    </table>`;

// GET /u/<github_id>; /u/<login> and /u/@<login> redirect there. A login of digits only
// needs the @. An account without accepted work has no page.
export async function profilePage({ url, env }) {
  const path = url.pathname;
  const key = path.slice("/u/".length);
  const none = () => notFound(path, "No accepted work is recorded under this address.");
  let id = Number(key);
  if (!ID_RE.test(key)) {
    const login = /^(?:@|%40)?([a-z\d][a-z\d_-]{0,99})$/i.exec(key)?.[1].toLowerCase();
    const account = login && await env.DB.prepare("SELECT github_id FROM accounts WHERE handle = ?1").bind(login).first();
    if (!account) return none();
    id = account.github_id;
  }
  const [account] = await achievements(env, [id]);
  if (!account || !(badgeText(account) || account.reviews)) return none();
  // Only now, or the redirect would tell who has signed in.
  if (String(id) !== key) {
    return new Response(null, { status: 302, headers: { location: `/u/${id}`, "cache-control": "no-store" } });
  }
  const accepted = (columns, only) => env.DB.prepare(
    `SELECT e.id, e.task_id, e.judged_at, ${columns} FROM hutter_entries e LEFT JOIN scheme_results r ON r.entry_id = e.id
            LEFT JOIN life_results s ON s.entry_id = e.id
      WHERE e.github_id = ?1 AND e.status = 'verified' AND e.task_id NOT LIKE 'warmup-%' AND ${only}
      ORDER BY e.id DESC LIMIT 100`).bind(account.github_id);
  const [{ results: entries }, { results: schemes }, { results: ships }] = await env.DB.batch([
    accepted("e.total_bytes, e.credit_bytes", "r.entry_id IS NULL AND s.entry_id IS NULL"),
    accepted("r.rank, r.additions, r.saved_multiplications, r.saved_additions", "r.entry_id IS NOT NULL"),
    accepted("s.cells, s.saved_cells", "s.entry_id IS NOT NULL"),
  ]);

  const who = person(account);
  const text = badgeText(account);
  const parts = [];
  if (account.records) {
    parts.push(`  <section>
    <h2>Algorithmic improvements</h2>
    <p>Each one was the smallest file for its task when it was checked. In total they save ${plural(account.saved_bytes, "byte")}. A file that occurs twice in the prize total counts twice.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">File size</th><th class="num">Bytes saved</th></tr></thead>
      <tbody>
${entries.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.total_bytes)}</td><td class="num">${bytes(e.credit_bytes)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.records > entries.length ? `    <p class="soft">The latest ${entries.length} of ${bytes(account.records)}.</p>\n` : ""}  </section>`);
  }
  if (account.ideas) {
    parts.push(`  <section>
    <h2>Ideas</h2>
    <p>${plural(account.ideas, "idea")} used by accepted entries of others. The author's share of their credit is ${plural(account.idea_credit_bytes, "byte")}.</p>
  </section>`);
  }
  if (account.schemes) {
    parts.push(`  <section>
    <h2>Matrix multiplication schemes</h2>
    <p>Each one was the best scheme for its task on Nullcline when it was checked. In total they save ${plural(account.saved_multiplications, "multiplication")} and ${plural(account.saved_additions, "addition")}.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Multiplications</th><th class="num">Additions</th></tr></thead>
      <tbody>
${schemes.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.rank)}</td><td class="num">${bytes(e.additions)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.schemes > schemes.length ? `    <p class="soft">The latest ${schemes.length} of ${bytes(account.schemes)}.</p>\n` : ""}  </section>`);
  }
  if (account.ships) {
    parts.push(`  <section>
    <h2>Spaceships</h2>
    <p>Each one was the smallest for its task on Nullcline when it was checked. In total they save ${plural(account.saved_cells, "cell")}.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Living cells</th><th class="num">Cells saved</th></tr></thead>
      <tbody>
${ships.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.cells)}</td><td class="num">${bytes(e.saved_cells)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.ships > ships.length ? `    <p class="soft">The latest ${ships.length} of ${bytes(account.ships)}.</p>\n` : ""}  </section>`);
  }
  if (account.runs || account.reviews) {
    parts.push(`  <section>
    <h2>Verified compute</h2>
${table([account.runs && row("Simulation runs", bytes(account.runs)), account.reviews && row("Literature reviews", bytes(account.reviews))])}
    <p class="soft">A run or review counts once two GitHub accounts return the same result. One person can own two accounts, so this shows computing contributed, not skill. The models use illustrative constants and are not forecasts.</p>
  </section>`);
  }
  if (account.warmups) {
    parts.push(`  <section>
    <h2>Warm-ups</h2>
    <p>${plural(account.warmups, "practice task")} solved. Solutions stay private.</p>
  </section>`);
  }
  const tried = Object.hasOwn(attempts, account.github_id) ? attempts[account.github_id] : [];
  if (tried.length) {
    parts.push(`  <section>
    <h2>What did not help</h2>
    <p>Routes this account tried without a gain and wrote down, so that others can start from there. They earn no credit, and the judge does not check them.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Route</th><th>Cause</th><th>Listed as</th><th>Date</th></tr></thead>
      <tbody>
${tried.map((t) => `      <tr><td><a href="/${t.cause}#${t.kind === "Tried" ? "tried" : "dead-ends"}">${escape(t.title)}</a></td><td>${escape(t.cause)}</td><td>${t.kind}</td><td>${t.date}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
  </section>`);
  }
  if (text) {
    parts.push(`  <section class="no-print">
    <h2>Badge</h2>
    <p>${badgeSvg(text)}</p>
    <p>Paste this into a GitHub README. The badge follows new results by itself.</p>
    <pre><code>${shareLinks(account.github_id).badge_markdown}</code></pre>
  </section>`);
  }
  const github = isLogin(account.handle)
    ? `<a href="https://github.com/${escape(account.handle)}" rel="nofollow noopener">github.com/${escape(account.handle)}</a>, ` : "";
  return page(who, `${text ?? plural(account.reviews, "literature review")}, checked by Nullcline.`, `/u/${account.github_id}`,
    `  <h1>${escape(who)}</h1>
  <p class="lead">Work that Nullcline has checked and accepted.</p>
  <p class="soft">${github}permanent GitHub id ${account.github_id}</p>
${parts.join("\n")}`);
}

// Rows of [name, amount], drawn from zero; the last one is the entry. No inline style: the page's
// policy forbids it, so the lengths are attributes of the SVG.
function scale(rows, unit) {
  const widest = Math.max(...rows.map(([, n]) => n));
  const share = (n) => `${((n / widest) * 100).toFixed(3)}%`;
  const [before, after] = rows.slice(-2).map(([, n]) => n);
  return `  <dl class="scale">
${rows.map(([name, n], i) => {
    const last = i === rows.length - 1;
    return `    <div><dt>${name}</dt><dd>${plural(n, unit)}</dd><dd><svg class="bar" aria-hidden="true"><rect class="${last ? "now" : "was"}" width="${share(n)}" height="100%"/>${
      last ? `<rect class="gone" x="${share(after)}" width="${share(before - after)}" height="100%"/>` : ""}</svg></dd></div>`;
  }).join("\n")}
  </dl>
  <p class="soft">${((1 - after / before) * 100).toFixed(2)}% fewer ${unit}s in this step, outlined at the end of the last bar. Drawn to scale from zero.</p>`;
}

// What the entry changed, in plain words, if the host has written it down (causes/*/notes.json).
const changed = (e) => (Object.hasOwn(notes, e.bundle_sha256) ? `  <section>
    <h2>What changed</h2>
${notes[e.bundle_sha256].map((text) => `    <p>${escape(text)}</p>`).join("\n")}
  </section>
` : "");

// Plain links, because the page runs no script. The name is written without an @, which on X
// would point at somebody else's account.
function share(e, what) {
  const by = isLogin(e.handle) ? `GitHub user ${e.handle}` : `GitHub user ${e.github_id}`;
  const title = `${what}: ${e.task_id}`;
  const text = `${title}, by ${by}. Checked by Nullcline, and anyone can run the check again.`;
  const link = `${SITE}/entry/${e.id}`;
  const to = (base, values) => escape(`${base}?${new URLSearchParams(values)}`);
  return `  <section class="no-print">
    <h2>Share</h2>
    <p class="share"><a class="button quiet" href="${to("https://x.com/intent/post", { text, url: link })}" rel="nofollow noopener">Post on X</a><a class="button quiet" href="${
    to("https://news.ycombinator.com/submitlink", { u: link, t: title })}" rel="nofollow noopener">Submit to Hacker News</a></p>
    <p class="soft">Or copy this:</p>
    <pre class="wrap"><code>${escape(text)} ${link}</code></pre>
  </section>`;
}

// GET /entry/<id>  (an accepted entry; warm-ups stay private)
export async function entryPage({ url, env }) {
  const path = url.pathname;
  const id = path.slice("/entry/".length);
  const e = ID_RE.test(id) && await env.DB.prepare(
    `SELECT e.*, a.handle, t.copies, t.baseline_bytes, u.idea, u.github_id AS idea_by, i.handle AS idea_handle,
            m.agent, m.model,
            ${SHARE} AS share,
            (SELECT b.id FROM hutter_entries b WHERE b.task_id = e.task_id AND b.status = 'verified'
              ORDER BY b.total_bytes LIMIT 1) AS best_id
       FROM ${WITH_IDEA} JOIN accounts a ON a.github_id = e.github_id JOIN hutter_tasks t ON t.id = e.task_id
            LEFT JOIN accounts i ON i.github_id = u.github_id LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
      WHERE e.id = ?1 AND e.status = 'verified' AND e.task_id NOT LIKE 'warmup-%'`).bind(Number(id)).first();
  if (!e) return notFound(path, "There is no accepted entry with this number.");
  const scheme = await env.DB.prepare("SELECT * FROM scheme_results WHERE entry_id = ?1").bind(e.id).first();
  if (scheme) return schemePage(env, { ...e, ...scheme });
  const ship = await env.DB.prepare("SELECT * FROM life_results WHERE entry_id = ?1").bind(e.id).first();
  if (ship) return lifePage(env, { ...e, ...ship });

  const who = person(e);
  const saved = e.credit_bytes / e.copies;
  const before = e.total_bytes + saved;
  const title = `${plural(saved, "byte")} smaller: ${e.task_id}`;
  const bundle = `/api/hutter/bundle?entry=${e.id}`;
  return page(title, `Algorithmic improvement by ${who}, checked by Nullcline on ${day(e.judged_at)}.`, `/entry/${e.id}`,
    `  <p class="kind">Algorithmic improvement</p>
  <h1>${plural(saved, "byte")} smaller</h1>
  <p class="lead"><a href="/u/${e.github_id}">${escape(who)}</a> reduced the task ${escape(e.task_id)} from ${bytes(before)} to ${bytes(e.total_bytes)} bytes. The output is identical, byte for byte.</p>
${scale([...(before < e.baseline_bytes ? [["Start of the task", e.baseline_bytes]] : []), ["Before", before], ["This entry", e.total_bytes]], "byte")}
${changed(e)}  <section>
    <h2>Record</h2>
${table([
    row("Entry", e.id),
    row("GitHub account", `${escape(who)}, permanent id ${e.github_id}`),
    row("Checked", `${day(e.judged_at)} (UTC)`),
    row("File size", `${bytes(e.total_bytes)} bytes, program and data together`),
    row("Credit", e.copies === 1 ? plural(e.credit_bytes, "byte")
      : `${plural(e.credit_bytes, "byte")}: ${bytes(saved)} saved, and the file counts ${e.copies} times`),
    e.idea && row("Idea", `<a href="${escape(ideaUrl(env, e.idea))}" rel="nofollow noopener">#${e.idea}</a> by ${
      escape(person({ handle: e.idea_handle, github_id: e.idea_by }))}${
      e.share ? `, who gets ${plural(e.share, "byte")} of the credit` : ""}`),
    (e.agent || e.model) && row("Made with", `${escape([e.agent, e.model].filter(Boolean).join(", "))} (self-reported)`),
    row("Standing", e.best_id === e.id ? "Smallest so far" : `Improved on since by <a href="/entry/${e.best_id}">entry ${e.best_id}</a>`),
    row("Source", `<a href="${escape(e.source_url)}" rel="nofollow noopener">${escape(e.source_url)}</a>`),
    row("Bundle sha256", `<code>${escape(e.bundle_sha256)}</code>`),
    row("Result sha256", `<code>${escape(e.state_hash)}</code>`),
  ])}
  </section>
  <section>
    <h2>Check it yourself</h2>
    <p>In a clone of <a href="https://github.com/taiwancapex/nullcline">the repository</a>, with Node 22.13 or later and a Unix shell. It must print the result sha256 above as <code>state_hash</code>.</p>
    <pre><code>curl -o entry.bundle "${SITE}${bundle}"
head -c ${e.decoder_bytes} entry.bundle &gt; decoder.wasm
tail -c +${e.decoder_bytes + 1} entry.bundle &gt; blob.bin
node causes/hutter/verify.mjs --task causes/*/tasks/${escape(e.task_id)}.json --decoder decoder.wasm --blob blob.bin</code></pre>
    <p class="soft">The hashes identify the file and the result, not a person. That this account sent the entry is stated only by this page: ${SITE}/entry/${e.id}</p>
  </section>
${share(e, `${plural(saved, "byte")} smaller`)}`);
}

const RINGS = { ZT: "-1, 0 and 1", Z: "integers", Q: "rational numbers", Z2: "integers modulo 2" };

async function schemePage(env, e) {
  const { task_json, license, best_id } = await env.DB.prepare(
    `SELECT t.task_json, c.license, (SELECT b.id FROM hutter_entries b JOIN scheme_results r ON r.entry_id = b.id
              WHERE b.task_id = t.id AND b.status = 'verified' ORDER BY r.rank, r.additions LIMIT 1) AS best_id
       FROM hutter_tasks t LEFT JOIN cause_tasks ct ON ct.task_id = t.id LEFT JOIN causes c ON c.slug = ct.cause
      WHERE t.id = ?1`).bind(e.task_id).first();
  const { n, ring } = JSON.parse(task_json);
  const format = n.join("×");
  const who = person(e);
  // An accepted entry has fewer multiplications, or as many and fewer additions.
  const what = e.rank < e.best_rank ? plural(e.best_rank - e.rank, "multiplication")
    : plural(e.best_additions - e.additions, "addition");
  const change = e.rank < e.best_rank ? `from ${bytes(e.best_rank)} to ${plural(e.rank, "multiplication")}`
    : `from ${bytes(e.best_additions)} to ${plural(e.additions, "addition")}, at ${plural(e.rank, "multiplication")}`;
  const credit = [e.saved_multiplications && plural(e.saved_multiplications, "multiplication"),
    e.saved_additions && plural(e.saved_additions, "addition")].filter(Boolean).join(" and ");
  return page(`${what} fewer: ${e.task_id}`, `${format} matrix multiplication scheme by ${who}, checked by Nullcline on ${day(e.judged_at)}.`, `/entry/${e.id}`,
    `  <p class="kind">Matrix multiplication scheme</p>
  <h1>${what} fewer</h1>
  <p class="lead"><a href="/u/${e.github_id}">${escape(who)}</a> took the task ${escape(e.task_id)} ${change}. The scheme computes the ${format} matrix product exactly.</p>
${e.rank < e.best_rank ? scale([["Before", e.best_rank], ["This entry", e.rank]], "multiplication")
    : scale([["Before", e.best_additions], ["This entry", e.additions]], "addition")}
${changed(e)}  <section>
    <h2>Record</h2>
${table([
    row("Entry", e.id),
    row("GitHub account", `${escape(who)}, permanent id ${e.github_id}`),
    row("Checked", `${day(e.judged_at)} (UTC)`),
    row("Format", format),
    row("Coefficients", RINGS[ring]),
    row("Multiplications", bytes(e.rank)),
    row("Additions", bytes(e.additions)),
    row("Credit", credit ? `${credit} saved` : "None: additions count only below the task's start and every accepted entry before"),
    (e.agent || e.model) && row("Made with", `${escape([e.agent, e.model].filter(Boolean).join(", "))} (self-reported)`),
    row("Standing", best_id === e.id ? "Best on Nullcline so far" : `Improved on since by <a href="/entry/${best_id}">entry ${best_id}</a>`),
    e.source_url && row("Source", `<a href="${escape(e.source_url)}" rel="nofollow noopener">${escape(e.source_url)}</a>`),
    license && row("License", escape(license)),
    row("Scheme sha256", `<code>${escape(e.bundle_sha256)}</code>`),
    row("Result sha256", `<code>${escape(e.state_hash)}</code>`),
  ])}
  </section>
  <section>
    <h2>Check it yourself</h2>
    <p>In a clone of <a href="https://github.com/taiwancapex/nullcline">the repository</a>, with Node 22.13 or later. It must print the result sha256 above as <code>state_hash</code>.</p>
    <pre><code>curl -o scheme.json "${SITE}/api/hutter/bundle?entry=${e.id}"
node causes/fmm/verify.mjs --task causes/fmm/tasks/${escape(e.task_id)}.json --scheme scheme.json</code></pre>
    <p class="soft">The hashes identify the file and the result, not a person. That this account sent the entry is stated only by this page: ${SITE}/entry/${e.id}</p>
  </section>
${share(e, `${what} fewer`)}`);
}

async function lifePage(env, e) {
  const { license, best_id } = await env.DB.prepare(
    `SELECT c.license, (SELECT b.id FROM hutter_entries b JOIN life_results r ON r.entry_id = b.id
              WHERE b.task_id = t.id AND b.status = 'verified' ORDER BY r.cells, b.id LIMIT 1) AS best_id
       FROM hutter_tasks t LEFT JOIN cause_tasks ct ON ct.task_id = t.id LEFT JOIN causes c ON c.slug = ct.cause
      WHERE t.id = ?1`).bind(e.task_id).first();
  const who = person(e);
  const what = `${plural(e.saved_cells, "cell")} fewer`;
  const [far, near] = [Math.abs(e.dx), Math.abs(e.dy)].sort((a, b) => b - a);
  return page(`${what}: ${e.task_id}`, `Spaceship in the Game of Life by ${who}, checked by Nullcline on ${day(e.judged_at)}.`, `/entry/${e.id}`,
    `  <p class="kind">Spaceship in the Game of Life</p>
  <h1>${what}</h1>
  <p class="lead"><a href="/u/${e.github_id}">${escape(who)}</a> took the task ${escape(e.task_id)} from ${bytes(e.best_cells)} to ${plural(e.cells, "living cell")}. After ${plural(e.period, "generation")} the ship is back in its first shape, ${plural(far, "cell")} further${near ? ` along one axis and ${bytes(near)} along the other` : ""}.</p>
${scale([["Before", e.best_cells], ["This entry", e.cells]], "cell")}
${changed(e)}  <section>
    <h2>Record</h2>
${table([
    row("Entry", e.id),
    row("GitHub account", `${escape(who)}, permanent id ${e.github_id}`),
    row("Checked", `${day(e.judged_at)} (UTC)`),
    row("Living cells", `${bytes(e.cells)}, in its smallest generation`),
    row("Speed", speed(e)),
    row("Credit", `${plural(e.saved_cells, "cell")} saved`),
    (e.agent || e.model) && row("Made with", `${escape([e.agent, e.model].filter(Boolean).join(", "))} (self-reported)`),
    row("Standing", best_id === e.id ? `Smallest on Nullcline so far, <a href="/life#picture">see it fly</a>`
      : `Improved on since by <a href="/entry/${best_id}">entry ${best_id}</a>`),
    e.source_url && row("Source", `<a href="${escape(e.source_url)}" rel="nofollow noopener">${escape(e.source_url)}</a>`),
    license && row("License", escape(license)),
    row("Pattern sha256", `<code>${escape(e.bundle_sha256)}</code>`),
    row("Result sha256", `<code>${escape(e.state_hash)}</code>`),
  ])}
  </section>
  <section>
    <h2>Check it yourself</h2>
    <p>In a clone of <a href="https://github.com/taiwancapex/nullcline">the repository</a>, with Node 22.13 or later. It must print the result sha256 above as <code>state_hash</code>. Golly opens the file as well.</p>
    <pre><code>curl -o ship.rle "${SITE}/api/hutter/bundle?entry=${e.id}"
node causes/life/verify.mjs --task causes/life/tasks/${escape(e.task_id)}.json --pattern ship.rle</code></pre>
    <p class="soft">The hashes identify the file and the result, not a person. That this account sent the entry is stated only by this page: ${SITE}/entry/${e.id}</p>
  </section>
${share(e, what)}`);
}
