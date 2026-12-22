---
description: Test, commit, push to main, deploy the Desk if it changed, check it live
argument-hint: [commit message]
disable-model-invocation: true
---
Commit message (may be empty): $ARGUMENTS

For the operator; it needs push and Cloudflare access. Stop at the first failure and report
the exact output. Never use `--force` or `--no-verify`.

1. **Scope.** Work in a worktree, not in a `main` checkout holding someone else's edits. Read
   `git status --short` and `git diff`. Ship only files of this task. Stop on a secret (token,
   key, `.dev.vars`, `.env`), a personal path, or code from a GPL-3.0 Hutter entry or `nullcline-hutter`.
2. **Commit.** `git add` the files by name, commit, `git fetch origin`, `git merge origin/main`.
   On a conflict you cannot settle from both sides' intent, stop.
3. **Test the merged commit.** Run the three suites:
   - `node --test tests/test_hutter_verify.mjs`
   - `python tests/test_e2e.py`
   - `python tests/test_hutter_desk.py`

   They can run in parallel. When other sessions already run wrangler or memory is short, run
   the two Python suites one after the other: a timeout in `setUpClass` means wrangler was
   starved, so run that suite again alone, once. It must still pass. `test_hutter_desk.py`
   also checks that `site.json` (`open`) and `join.txt` (`STATUS: NOT OPEN YET`) agree.
   After a page change, also look at the page in a browser.
4. **Review.** If sign-in, sessions, tokens, credit or the judge changed, have a subagent review
   `git diff origin/main...HEAD` for security, and fix what it finds before going on. Then
   test again.
5. **Push.** `git push origin HEAD:main`. If it is rejected, somebody else shipped: back to step 2.
6. **Deploy** only if `worker/src/`, `worker/public/`, `worker/wrangler.jsonc`, `worker/schema.sql`
   or a `worker/seed*.sql` changed in what was just pushed. Otherwise go to step 8.
   - `git fetch origin`; `git rev-parse HEAD origin/main` must print one hash twice, and
     `git status --short worker` nothing: wrangler uploads the directory as it is, untracked files too.
   - If `schema.sql` or a seed file changed, load it first as in "Later deploys" of
     `worker/DEPLOY.md`. `CREATE TABLE IF NOT EXISTS` never alters an existing table: if a
     column or constraint of one changed, stop and show the operator the migration it needs.
   - From `worker/`: `npx wrangler@4 deploy --message "<short hash>"`.
7. **Check it live.** `/`, `/hutter`, `/hutter/join.txt` and `/api/hutter` on
   `https://nullcline.taiwancapex.com` answer 200, and one changed page or `join.txt` has the
   new content (200 alone also comes from the old version). If it is broken, report it at
   once with the previous version id; "Stop or undo" in `worker/DEPLOY.md` has the rollback and its side effects.
8. **Report** the commit hash, results per suite, deployed version id or "no deploy needed", and
   the live checks. Then remove this task's worktree and branch with `git worktree remove` and `git branch -d`.
