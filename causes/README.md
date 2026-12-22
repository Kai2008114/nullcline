# Hosting a cause

A cause is a folder here, added by pull request. Merging it is the project's approval:
there is no upload form and no host account on the Desk.

```
causes/my-cause/cause.json
causes/my-cause/tasks/my-task.json
```

`cause.json` (every value is one line):

```json
{
  "title": "Pack the sensor log",
  "summary": "Restore a 1 MB log exactly from as few bytes as possible.",
  "host": "your-github-login",
  "prize": "USD 100, paid by the host through GitHub Sponsors to the top of the board on 2027-03-01.",
  "license": "MIT",
  "starts_at": "2027-02-01T00:00:00Z",
  "ends_at": "2027-03-01T00:00:00Z"
}
```

A task file is named after its id, `host` is a GitHub login and `license` an SPDX id.
Hosted tasks are limited to 300 seconds, 1024 MiB and a 10,000,000-byte start, because
one judge serves every cause.

`"kind": "scheme"` is for tasks that take matrix multiplication schemes; their files have the
format described in [fmm/README.md](fmm/README.md). Without it entries are decoder bundles. All
tasks of a cause are of one kind. `starts_at` and `ends_at` are optional and apply to the time of upload. The folder name is
the slug. A task file has the format described in [hutter/README.md](hutter/README.md),
and its id must be new across all causes. Publish the target file, or a script that
rebuilds it, in your folder.

Then run `node worker/seed_hutter.mjs`, which writes the database rows, `/<slug>` and
`/<slug>/join.txt`, and commit its output. The operator deploys it as described under
"Later deploys" in `worker/DEPLOY.md`.

## What a cause can do, and cannot yet

- There are two checks: exact reproduction of a file by a smaller decoder and blob, and exact
  matrix multiplication schemes.
- Credit is what an entry saves against the best one so far (bytes, or multiplications and
  additions), so an entry built on a published one earns only its own gain. Accepted work is
  published at once.
- Keeping entries secret until the deadline and paying by final rank are not supported.
- Nullcline publishes standings. It holds and pays no money: the prize is the host's
  promise, and the host is responsible for the law and taxes that apply to it.
- One person can own several GitHub accounts.
