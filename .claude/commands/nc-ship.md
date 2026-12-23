---
description: Commit, test in CI, push to main, deploy the Desk if it changed, check it live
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
3. **Review.** If sign-in, sessions, tokens, credit or the judge changed, have a subagent review
   `git diff origin/main...HEAD` for security, and fix and commit what it finds before going on. After a
   page change, look at the page in a browser. Both come first because the next step publishes the branch, and
   run the quick checks of `nc-fast.md` for what changed: every fix after the first push costs another round of CI.
4. **Test in CI**, not on this machine: three platforms take about three minutes there.
   - `git push -u origin HEAD`, then `gh pr create --base main --fill` (a later push updates the same pull request).
   - Run `gh pr checks <number> --watch` in the background and wait for it. "No checks reported" right after a push
     means they have not started: try again after some seconds.
   - Go on only when every check passed and `gh pr view <number> --json headRefOid` is `git rev-parse HEAD`.
   - On a failure, read `gh run view <run> --log-failed`. A runner that was lost or never started gets one
     `gh run rerun <run> --failed`. Anything else is a real failure: fix it, commit, push, wait again. Never skip a check.
   - Only if GitHub Actions itself is down, run the suites here, one after the other, as listed in `CLAUDE.md`, and say so.
5. **Push.** `git push origin HEAD:main`, which also marks the pull request as merged. Put it in the same background
   command as the wait, behind the conditions of step 4: other sessions ship too, and a gap here costs another round.
   If it is rejected, somebody else shipped: back to step 2, and through CI again.
   The run on `main` skips its tests because this commit already passed; do not wait for it.
6. **Deploy** only if `worker/src/`, `worker/public/`, `worker/wrangler.jsonc`, `worker/schema.sql`
   or a `worker/seed*.sql` changed in what was just pushed. Otherwise go to step 8.
   - `git fetch origin`; `git rev-parse HEAD origin/main` must print one hash twice, and
     `git status --short worker` nothing: wrangler uploads the directory as it is, untracked files too.
   - If `schema.sql` or a seed file changed, load it first, or in the order that "Later deploys" of
     `worker/DEPLOY.md` gives for this change. `CREATE TABLE IF NOT EXISTS` never alters an existing table: if a
     column or constraint of one changed, stop and show the operator the migration it needs.
   - From `worker/`: `npx wrangler@4 deploy --message "<short hash>"`.
7. **Check it live.** `/`, `/hutter`, `/hutter/join.txt` and `/api/hutter` on
   `https://nullcline.taiwancapex.com` answer 200, and one changed page or `join.txt` has the
   new content (200 alone also comes from the old version). If it is broken, report it at
   once with the previous version id; "Stop or undo" in `worker/DEPLOY.md` has the rollback and its side effects.
8. **Report** the commit hash, the pull request and its CI result, deployed version id or "no deploy needed", and
   the live checks. Then remove this task's worktree and branch with `git worktree remove` and `git branch -d`,
   and its branch on GitHub with `git push origin --delete <branch>`.
