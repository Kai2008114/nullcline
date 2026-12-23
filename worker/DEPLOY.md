# Deploying the Desk

For the operator of `nullcline.taiwancapex.com`. Run everything from `worker/`.

## First deploy

1. Register a GitHub OAuth app with **Enable Device Flow** ticked and put its client id
   in `GITHUB_CLIENT_ID` in `wrangler.jsonc`. No client secret is needed.
2. Create the storage, then put the printed database id in `wrangler.jsonc`:

   ```sh
   npx wrangler@4 d1 create nullcline
   npx wrangler@4 r2 bucket create nullcline
   npx wrangler@4 r2 bucket create nullcline-public
   ```
3. Load the tables and tasks. All three files are safe to run again:

   ```sh
   npx wrangler@4 d1 execute nullcline --remote --file schema.sql
   npx wrangler@4 d1 execute nullcline --remote --file seed.sql
   npx wrangler@4 d1 execute nullcline --remote --file seed_hutter.sql
   ```
4. Open the snapshot bucket to the page. Never do this for the bucket `nullcline`:
   it holds pending entries.

   ```sh
   npx wrangler@4 r2 bucket domain add nullcline-public --domain nullcline-live.taiwancapex.com --zone-id ZONE_ID --min-tls 1.2
   npx wrangler@4 r2 bucket cors set nullcline-public --file r2-cors.json
   ```

   Cloudflare does not cache `.json` by default. Add a cache rule for the hostname
   `nullcline-live.taiwancapex.com` in the dashboard; without it every view is an R2 read.
5. `npx wrangler@4 deploy`. This also creates the DNS record and the certificate.
6. `node set_judge_token.mjs OWNER/REPO` stores one new token in the Worker and in GitHub.
7. Start the judge: `gh variable set JUDGE_ENABLED --body true --repo OWNER/REPO`.
   GitHub may start its schedule late or not at all, and stops it after 60 days without
   repository activity, so the Desk also starts the judge itself. That needs step 8.
8. On GitHub, create a fine-grained personal access token: **Only select repositories** with
   the one repository that runs the judge, and under repository permissions **Actions: Read
   and write**, nothing else. Then store it; the command asks for it and does not show it:

   ```sh
   npx wrangler@4 secret put GITHUB_ACTIONS_TOKEN
   ```

   Replace it before it expires. Without a valid token the Worker logs `judge_wake` errors
   and only GitHub's schedule is left.

## Later deploys

Deploy from a clean checkout of the commit you tested, for example a new `git worktree`:
`wrangler deploy` publishes every file in `public/`, committed or not.

If `schema.sql` or a seed file changed, load it as in step 3 before `npx wrangler@4 deploy`.
That never adds a column to a table that exists. An older database needs each of these
once, before the deploy; "duplicate column name" means it already has it:

```sh
# from before 2026-12-22
npx wrangler@4 d1 execute nullcline --remote --command "ALTER TABLE hutter_entries ADD COLUMN judge_attempts INTEGER NOT NULL DEFAULT 0"
# from before 2026-12-23
npx wrangler@4 d1 execute nullcline --remote --command "ALTER TABLE hutter_entry_tools ADD COLUMN tokens_used INTEGER CHECK (tokens_used IS NULL OR (tokens_used >= 0 AND tokens_used <= 10000000000))"
```

Deploy right after the second one. A Worker from before 2026-12-23 cannot write to the wider table: until the
deploy, and after a rollback to such a version, uploads that name an agent or a model fail and must be sent again.

Never load or deploy generated files as a pull request wrote them: run
`node seed_hutter.mjs && git diff --exit-code` first, and read any change that a cause
pull request makes outside its own folder and the generated files.

## Check

- `/`, `/hutter`, `/hutter/join.txt` and `/api/hutter` answer 200.
- `https://nullcline-live.taiwancapex.com/hutter.json` exists after the first hourly run
  (minute 17) or the first verdict.
- `gh workflow run judge.yml` ends with "0 entries judged".
- `python ../cli/nullcline_worker.py --desk https://nullcline.taiwancapex.com --max-tasks 1`
  signs in and submits.

## Stop or undo

- An entry that the judge took three times without a verdict becomes `failed` with the reason `judge_error`, and the
  Worker logs `judge_error`. If the judge was at fault, for example during an outage, fix that first. Then put the
  entry back in its old place; its bundle is kept for seven days after the upload:

  ```sh
  npx wrangler@4 d1 execute nullcline --remote --command "UPDATE hutter_entries SET status = 'pending', reason = NULL, judge_attempts = 0 WHERE id = ENTRY AND reason = 'judge_error'"
  ```
- If the judge token may have leaked, run `node set_judge_token.mjs OWNER/REPO` again. An
  escape from V8 in the decoder sandbox could read it.
- If `GITHUB_ACTIONS_TOKEN` may have leaked, revoke it on GitHub and store a new one. It can
  start, cancel and delete workflow runs, disable workflows and approve runs from forks, but
  not read secrets or change code. Check that the judge still works afterwards:
  `gh workflow enable judge.yml --repo OWNER/REPO`, then `gh workflow run judge.yml --repo OWNER/REPO`.
- Stop judging: `gh variable set JUDGE_ENABLED --body false`. Entries stay pending.
- Previous version: `npx wrangler@4 rollback`. It does not undo database changes.
  Then run `node set_judge_token.mjs OWNER/REPO` again: a rollback can restore an old token.
  For the same reason, store `GITHUB_ACTIONS_TOKEN` again if it was replaced.
- Close joining: see "Pages" in `causes/hutter/README.md`, then deploy.
