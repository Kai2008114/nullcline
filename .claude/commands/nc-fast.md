---
description: One small fix, from edit to live
argument-hint: <what to fix>
disable-model-invocation: true
---
Task: $ARGUMENTS

1. `git fetch origin`, then `git worktree add ../worktrees/nullcline-<task> -b <task> origin/main`.
   Work only there. If the fix turns out to need more than about three files, say so and
   stop.
2. Use the map in `CLAUDE.md` to go straight to the target file. Read only the ranges you need and make the
   smallest clean edit that keeps the rules in "Rules that are easy to break".
3. While editing, run only the quick checks that cover the change; CI runs all suites in step 4:
   - `sim/` or `worker/seed_tasks.py`: `python tests/test_e2e.py Test1Determinism Test2Plausibility Test4Seed`
   - `cli/nullcline_worker.py`: `python tests/test_e2e.py Test5CliHardening`
   - `causes/`: `node --test "tests/test_*.mjs"`
   - pages, `join.txt`, track guides, task files: `node --test tests/test_hutter_tracks.mjs` and
     `python tests/test_hutter_desk.py Site Generator Seed`
   - `worker/src/`: nothing quick covers it. Start one server class (`Test3Desk`, `HutterDesk` or `HostedCause`)
     only to reproduce a bug. Never run a whole server suite here: CI does it in parallel.
4. Follow every step of `.claude/commands/nc-ship.md`, with a message that describes the fix.
