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
3. While editing, run only the suite that covers the change: `sim/`, sign-in or scoring → `tests/test_e2e.py`;
   `causes/hutter/` → `tests/test_hutter_verify.mjs`; Hutter uploads, pages or `join.txt` → `tests/test_hutter_desk.py`.
4. Follow every step of `.claude/commands/nc-ship.md`, with a message that describes the fix.
