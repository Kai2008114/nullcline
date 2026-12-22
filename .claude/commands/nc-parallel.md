---
description: Several tasks at once in separate worktrees, shipped together
argument-hint: <task 1; task 2; ...>
disable-model-invocation: true
---
Tasks, separated by semicolons: $ARGUMENTS

1. **Look for collisions.** `git worktree list`, and `git status --short` in each: other sessions may have
   unfinished edits. If a task needs the same files, tell the operator before starting it.
2. **Split** the tasks into two or three groups that share no file, for example `worker/public/`,
   `worker/src/` with its SQL, and `causes/` or `sim/`. Tasks that touch the same file go in one group. Give
   each file in `tests/` to one group. Keep `CLAUDE.md` and the READMEs for yourself. If only one group is
   left, do it yourself without subagents.
3. **Worktrees.** `git fetch origin`; one worktree to collect the work, and one per group:
   `git worktree add ../worktrees/nullcline-<name> -b <name> origin/main`.
4. **Subagents**, all started in one message: `haiku` for copy and CSS, `sonnet` for JavaScript, API or tests.
   Each brief names the absolute worktree path, the only files it may change, what done looks like,
   the rules from `CLAUDE.md` that apply, and: commit on your own branch, do not push, deploy or
   start the full suites.
5. **Collect.** For each branch, `git diff --stat origin/main...<branch>` must list only its own files.
   Merge the branches into the collecting worktree and read the combined diff.
6. Follow `.claude/commands/nc-ship.md` once, from the collecting worktree. Afterwards remove the group worktrees
   and branches with `git worktree remove` and `git branch -d`. If either refuses, look why; do not force it.
