#!/usr/bin/env python3
"""The report that ends a round: where a task stands, the numbers from outside, and one line for the next round.

    python cli/standing.py --desk https://nullcline.taiwancapex.com --cause fmm --task fmm-9x11x11-zt --mine 719
    python cli/standing.py --desk https://nullcline.taiwancapex.com --task hutter-weights-1

--mine is the best score this run verified, in the unit of the task: bytes, cells, metres, or
multiplications (with additions as 49/155). It stays on this computer. The script needs no
sign-in and sends nothing about you; it reads two public files of the Desk.
"""
import argparse
import re
import sys

import nullcline_worker as nc

MIN_GAIN = 64  # bytes, as in worker/src/hutter.js
ROUNDS_MIN_GAIN = 100  # metres, as in worker/src/rounds.js
HOW = {"published": "published", "measured": "measured by the host", "other": "other rules"}


def n(value):
    return "{:,}".format(value)


def plural(count, unit):
    return "%s %s%s" % (n(count), unit, "" if count == 1 else "s")


def kind_of(task):
    return "scheme" if "ring" in task else "life" if "step" in task else "rounds" if "max_stops" in task else "bundle"


UNIT = {"scheme": "multiplication", "life": "cell", "rounds": "metre", "bundle": "byte"}
SAVED = {"scheme": "saved_multiplications", "life": "saved_cells", "rounds": "saved_metres", "bundle": "credit_bytes"}
FIELD = {"scheme": "rank", "life": "cells", "rounds": "metres", "bundle": "bytes"}


def pair(task, prefix):
    """A score as (main number, additions or None)."""
    kind = kind_of(task)
    return (task["%s_%s" % (prefix, FIELD[kind])], task.get("%s_additions" % prefix) if kind == "scheme" else None)


def words(score, kind):
    text = plural(score[0], UNIT[kind])
    return text if score[1] is None else "%s and %s" % (text, plural(score[1], "addition"))


def gap(a, b, kind):
    """How far the score a is ahead of b, as (sign, words): 1 ahead, 0 level, -1 behind. Fewer is better."""
    if a[0] != b[0]:
        return (1 if a[0] < b[0] else -1, plural(abs(a[0] - b[0]), UNIT[kind]))
    if a[1] is None or b[1] is None or a[1] == b[1]:
        return (0, "")
    return (1 if a[1] < b[1] else -1, plural(abs(a[1] - b[1]), "addition"))


def target(task, kind):
    """What the next accepted entry of the task has to reach."""
    start, best = pair(task, "baseline"), pair(task, "best")
    if task.get("warmup"):
        return ("at most %s" % plural(start[0] - 1, "byte") if kind == "bundle"
                else "%s, which is enough for a warm-up" % words((start[0], None), kind))
    if kind == "scheme":
        if best[1] is None:
            return "at most %s" % plural(best[0] - 1, "multiplication")
        return "fewer than %s, or as many and fewer than %s" % (plural(best[0], "multiplication"), plural(best[1], "addition"))
    return "at most %s" % plural(best[0] - {"life": 1, "rounds": ROUNDS_MIN_GAIN, "bundle": MIN_GAIN}[kind], UNIT[kind])


def holder(task, summary):
    if task.get("best_by"):
        return task["best_by"]
    for e in summary.get("entries", []):
        if task.get("best_entry_id") and e.get("entry_id") == task["best_entry_id"]:
            return e.get("handle")
    return None


def report(summary, rivals, site, cause, task_id, mine=None):
    """The lines of the report. `summary` is the Desk's public summary of the cause, `rivals` its rivals.json."""
    task = next(t for t in summary["tasks"] if t["id"] == task_id)
    kind, slug = kind_of(task), cause or "hutter"
    start, best = pair(task, "baseline"), pair(task, "best")
    who = holder(task, summary)
    entered = bool(who or task.get("best_entry_id"))
    here = "the best entry" if entered else "the start"
    out = ["ROUND REPORT  %s  %s/%s" % (task_id, site, slug)]
    if mine:
        out.append("This round:   %s, verified on this computer only." % words(mine, kind))
    if task.get("warmup"):
        out.append("Warm-up:      %s solved it so far. Solutions stay private." % (
            plural(task.get("solvers", 0), "account") if task.get("solvers") else "nobody has"))
    elif entered:
        out.append("Best entry:   %s%s. The task started at %s." % (
            words(best, kind), ", by @%s" % who if who else "", words(start, kind)))
    else:
        out.append("Best entry:   none yet. The start stands at %s." % words(start, kind))
    if mine and not task.get("warmup"):
        sign, far = gap(mine, best, kind)
        short = {"rounds": ROUNDS_MIN_GAIN, "bundle": MIN_GAIN}.get(kind, 1) > best[0] - mine[0] > 0
        out.append("Gap:          " + (
            "level with %s, which is not enough." % here if sign == 0 else
            "%s behind %s." % (far, here) if sign < 0 else
            "%s ahead of %s, which is not enough: see the next target." % (far, here) if short else
            "%s ahead of %s. It counts once the judge has accepted it." % (far, here)))
    listed = (rivals.get(slug) or {})
    for i, r in enumerate(listed.get("tasks", {}).get(task_id, [])):
        theirs = (r["score"], r.get("additions"))
        sign, far = gap(best, theirs, kind)
        stands = ("the same number as %s" % here if sign == 0 else
                  "%s is %s away" % (here, far) if sign < 0 and r["how"] == "other" else
                  "%s is %s %s" % (here, far, "ahead" if sign > 0 else "behind"))
        out.append("%s%s: %s (%s, looked up %s); %s." % (
            "Outside:      " if i == 0 else " " * 14, r["who"], words(theirs, kind), HOW[r["how"]], r["checked"], stands))
        if r.get("note"):
            out.append(" " * 14 + r["note"])
    if not listed.get("tasks", {}).get(task_id) and not task.get("warmup"):
        out.append("Outside:      " + (listed.get("none") or "no number from outside is listed for this task."))
    board = summary.get("leaderboard", [])
    if board:
        top = ", ".join("@%s %s" % (r["handle"], n(r.get(SAVED[kind], 0))) for r in board[:3])
        out.append("Board:        %s with accepted work in this cause. %s saved: %s." % (
            plural(len(board), "account"), UNIT[kind].capitalize() + "s", top))
    else:
        out.append("Board:        nobody has accepted work in this cause yet.")
    out.append("Next target:  %s." % target(task, kind))
    beat = ("Solve the warm-up" if task.get("warmup") else "Beat %s%s" % (words(best, kind), " by @%s" % who if who else ""))
    out += ["", "NEXT ROUND. One line for your agent:",
            "Read %s/%s/attack.txt and follow it for the task %s. %s%s. Read what others tried first, and end with a new round report." % (
                site, slug, task_id, beat, "; the last round reached %s" % words(mine, kind) if mine else "")]
    return out


def show(desk, cause, task_id, mine=None, out=sys.stdout):
    """Prints the report. Never fails the caller: a report that cannot be made is left out."""
    try:
        summary = desk.call("GET", "/api/cause" if cause else "/api/hutter", {"slug": cause} if cause else None)
        if not any(t["id"] == task_id for t in summary["tasks"]):
            return False
        try:
            rivals = desk.call("GET", "/rivals.json")
        except nc.DeskError:
            rivals = {}
        print("\n" + "\n".join(report(summary, rivals, desk.base, cause, task_id, mine)), file=out, flush=True)
        return True
    except (nc.DeskError, KeyError, TypeError, ValueError):
        return False


def main(argv=None):
    ap = argparse.ArgumentParser(description="The report that ends a round")
    ap.add_argument("--desk", required=True)
    ap.add_argument("--cause", help="slug of a hosted cause; leave out for Hutter")
    ap.add_argument("--task", required=True)
    ap.add_argument("--mine", help="the best score this run verified, such as 3170000, or 49/155 for a scheme with additions")
    a = ap.parse_args(argv)
    mine = None
    if a.mine:
        if not re.fullmatch(r"[1-9]\d{0,11}(/\d{1,9})?", a.mine):
            ap.error("--mine takes a whole number, or two with a slash between them")
        parts = [int(p) for p in a.mine.split("/")]
        mine = (parts[0], parts[1] if len(parts) == 2 else None)
    if not show(nc.Desk(a.desk), a.cause, a.task, mine):
        print("No report: the Desk has no task %r%s, or did not answer." % (
            a.task, " in the cause %s" % a.cause if a.cause else ""), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
