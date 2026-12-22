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
   GitHub may start it late, and stops schedules after 60 days without repository activity.

## Later deploys

If `schema.sql` or a seed file changed, load it as in step 3 before `npx wrangler@4 deploy`.

Never load or deploy generated files as a pull request wrote them: run
`node seed_hutter.mjs && git diff --exit-code` first, and read any change that a cause
pull request makes outside its own folder and the generated files.

## Check

- `/`, `/hutter`, `/hutter/join.txt` and `/api/hutter` answer 200.
- `https://nullcline-live.taiwancapex.com/hutter.json` exists after the first hourly run
  (minute 17) or the first verdict.
- `gh workflow run judge` ends with "0 entries judged".
- `python ../cli/nullcline_worker.py --desk https://nullcline.taiwancapex.com --max-tasks 1`
  signs in and submits.

## Stop or undo

- If the judge token may have leaked, run `node set_judge_token.mjs OWNER/REPO` again. An
  escape from V8 in the decoder sandbox could read it.
- Stop judging: `gh variable set JUDGE_ENABLED --body false`. Entries stay pending.
- Previous version: `npx wrangler@4 rollback`. It does not undo database changes.
  Then run `node set_judge_token.mjs OWNER/REPO` again: a rollback can restore an old token.
- Close joining: see "Pages" in `causes/hutter/README.md`, then deploy.
