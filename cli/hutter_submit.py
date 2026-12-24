#!/usr/bin/env python3
"""Verify a Hutter bundle, a matrix scheme, a spaceship or a plan of rounds on this computer, then upload it to the Desk.

    python cli/hutter_submit.py --desk URL --task hutter-weights-1 \\
        --decoder d.wasm --blob b.bin --source-url https://github.com/you/your-decoder
    python cli/hutter_submit.py --desk URL --cause fmm --task fmm-4x4x4-zt --scheme s.json
    python cli/hutter_submit.py --desk URL --cause life --task life-slope-3 --pattern ship.rle
    python cli/hutter_submit.py --desk URL --cause rounds --task rounds-taiwan --plan plan.json
    python cli/hutter_submit.py --desk URL --status 12

Needs Node 22.13 or later. Verified bundles and the source link become public, except
for warm-up tasks. Warm-ups, schemes, spaceships and plans need no source link.
"""
import argparse
import contextlib
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time

import nullcline_worker as nc

CAUSES = os.path.join(nc.HERE, "..", "causes")
SCHEME_TASK = ("id", "n", "ring", "baseline_rank", "baseline_additions", "source")  # the fields of its file
LIFE_TASK = ("id", "step", "baseline_cells", "source")
ROUNDS_TASK = ("id", "sites", "sites_sha256", "bases", "max_stops", "baseline_metres")
ROUNDS_MIN_GAIN = 100  # metres, as in worker/src/rounds.js
BOUNDED_TASK = ("id", "rows", "cols", "target_bytes", "reference_sha256", "moments_sha256", "max_error",
                "baseline_bytes", "copies", "max_memory_mib", "max_seconds")  # a bundle within an error bound


def score(rank, additions):
    return "%d multiplications%s" % (rank, "" if additions is None else ", %d additions" % additions)

TOOL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._:+/()-]{0,39}")  # as in worker/src/hutter.js
MAX_TOKENS = 10 ** 10  # as in worker/src/hutter.js


PASS_ON = ("What you tried can still help the next one: https://nullcline.taiwancapex.com/tried.txt says how to pass it on "
           "with cli/report.py.")


with open(os.path.join(nc.HERE, "..", "worker", "src", "reasons.json"), encoding="utf-8") as f:
    REASONS = json.load(f)  # what each code means and what to do next; /u/<github_id> shows the same words

# Measured on 2026-12-24 over all 16 entries: 14 were judged within 47 seconds. The other two took 518 and 528: they came
# just after a judge had ended, and waited for the Desk's ten-minute check. The Desk now starts another judge at once, but
# that check still covers a start that failed.
POLL_SECONDS = 5
WAKE_SECONDS = 60        # as in worker/src/hutter.js: a judge that was asked for so shortly before takes this entry too
CHECK_SECONDS = 360      # a judge that has not asked for work for this long has stopped: no task allows more than 300
SOON_SECONDS = 100       # after this, ask less often, and go on only if the judge still works
MAX_WAIT_SECONDS = 900   # the site calls the judge late after the same time
QUIET_SECONDS = 2 * 3600  # with an empty queue the judge still shows up about every 40 minutes


def explain(reason):
    """Prints what a reason means. A newer Desk may send a code that this copy does not know."""
    if reason in REASONS:
        print("What happened: %s\nNext: %s" % tuple(REASONS[reason]))


def running(w):
    """Whether a judge is at work. It has to be recent, because one that dies sends nothing."""
    seen, called = w["judge_seen_at"] or 0, w["judge_called_at"] or 0
    # The Desk forgets the call once that judge has found the queue empty, so a call before `seen` means that it still works.
    # In the same second it is a new call, just after a judge ended: no machine starts that fast.
    return w["now"] - seen <= CHECK_SECONDS and bool(w["taken"] or (w["ahead"] and seen >= w["created_at"]) or 0 < called < seen)


def progress(w):
    """What the Desk knows about an entry that waits, in one line."""
    ahead, seen, called = w["ahead"], w["judge_seen_at"] or 0, w["judge_called_at"] or 0
    place = "yours is next" if not ahead else "1 entry is ahead of yours" if ahead == 1 else "%d entries are ahead of yours" % ahead
    if running(w):
        return "The judge has taken your entry and is checking it." if w["taken"] else "The judge is running; %s." % place
    if called >= seen and called >= w["created_at"] - WAKE_SECONDS:
        return "In the queue; %s. The judge has been asked to start, which usually takes less than a minute." % place
    if w["taken"] or 0 < called < seen:
        return "In the queue; %s. The judge stopped before it was done. It starts again by itself, which can take ten minutes." % place
    return "In the queue; %s. The judge has not been asked to start yet. That can take ten minutes." % place


def show(e):
    """Prints what the Desk says about one of your entries."""
    print("Entry %d, %s: %s%s, %d bytes" % (e["entry_id"], e["task_id"], e["status"],
          " (%s)" % e["reason"] if e["reason"] else "", e["total_bytes"]))
    explain(e["reason"])
    if e.get("waiting"):
        print(progress(e["waiting"]))
    if e["status"] == "superseded":
        print("Your entry is correct, but an earlier one left too little to gain, so it earns no credit.")
        if not e["task_id"].startswith("warmup-"):
            print(PASS_ON)
    if e["credit_bytes"]:
        print("Credit: %d bytes%s" % (e["credit_bytes"] - e["idea_credit_bytes"],
              ", and %d for the author of idea #%d" % (e["idea_credit_bytes"], e["idea"])
              if e["idea_credit_bytes"] else ""))
    if e.get("rank") is not None:
        print("Measured: " + score(e["rank"], e["additions"]))
        print("Credit: %d multiplications and %d additions saved" % (
            e["saved_multiplications"], e["saved_additions"]) if e["status"] == "verified" else "No credit")
    if e.get("cells") is not None:
        print("Measured: %d cells, moves (%d, %d) in %d generations" % (e["cells"], e["dx"], e["dy"], e["period"]))
        print("Credit: %d cells saved" % e["saved_cells"] if e["status"] == "verified" else "No credit")
    if e.get("metres") is not None:
        print("Measured: %d metres in %d rounds" % (e["metres"], e["rounds"]))
        print("Credit: %d metres saved" % e["saved_metres"] if e["status"] == "verified" else "No credit")
    if e.get("warmup_place"):
        print("\nWARM-UP SOLVED: %s. Your solution stays private; your place is on your public page." % e["warmup_place"])
    if e.get("entry_url"):
        print("\n%s for %s on Nullcline: %s. %s." % (
            "NEW RECORD" if e["first_place"] else "ACCEPTED, and improved on since,", e["task_id"], e["gain"], e["overtook"]))
        print("Share your record: " + e["entry_url"])
        print("Next: another accepted entry needs %s." % e["next"])
    if e.get("profile_url"):
        print("\nYour public page: %s\nBadge for a GitHub README:\n%s" % (e["profile_url"], e["badge_markdown"]))


def wait_for_verdict(desk, entry_id, seconds):
    """The entry once it is judged, or as it was when the time ran out. Prints a line whenever its state changes."""
    start, said = time.monotonic(), None
    while True:
        waited = time.monotonic() - start
        time.sleep(max(0, min(POLL_SECONDS if waited < SOON_SECONDS else 3 * POLL_SECONDS, seconds - waited)))
        e = desk.call("GET", "/desk/hutter/entry", {"id": entry_id})
        if e["status"] not in ("uploading", "pending"):
            return e
        w = e.get("waiting")  # an older Desk does not send it
        if w and progress(w) != said:
            said = progress(w)
            print(said, flush=True)
        waited = time.monotonic() - start
        quiet = w and w["now"] - (w["judge_seen_at"] or 0) > QUIET_SECONDS
        if waited >= seconds or (quiet and waited >= SOON_SECONDS):
            return e


def still_waiting(e, command):
    """Prints where an entry stands that has no verdict yet, and what to do."""
    w = e.get("waiting")
    print("\nNo result yet. " + (progress(w) if w else "Your entry is in the queue."))
    if w and not running(w) and w["now"] - w["created_at"] >= MAX_WAIT_SECONDS:
        print("The judge is late, which is not your fault. If this lasts more than an hour, tell us: "
              "https://github.com/taiwancapex/nullcline/issues")
    print("Your entry is stored and keeps its place, so do not send it again. To see the result later, run\n  " + command)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Submit a Hutter bundle")
    ap.add_argument("--desk", required=True)
    for name in ("task", "decoder", "blob", "source-url"):
        ap.add_argument("--" + name)
    ap.add_argument("--scheme", help="file of a matrix scheme, instead of --decoder and --blob")
    ap.add_argument("--pattern", help="RLE file of a spaceship, instead of --decoder and --blob")
    ap.add_argument("--plan", help="JSON file of service rounds, instead of --decoder and --blob")
    ap.add_argument("--idea", type=int, metavar="ISSUE",
                    help="number of the idea you built on; its author gets 25%% of the credit")
    ap.add_argument("--builds-on", metavar="REPORTS", help="numbers of the reports you built on, such as 12,15; "
                    "their authors see that their work was used")
    for name in ("agent", "model"):
        ap.add_argument("--" + name, help="the %s that made this entry, optional; shown publicly as "
                        "self-reported" % name)
    ap.add_argument("--tokens", type=int, help="tokens spent on this entry alone, optional; added to a public "
                    "total that is marked self-reported. Leave it out if you do not know the number")
    ap.add_argument("--cause", help="slug of a hosted cause; leave out for Hutter")
    ap.add_argument("--status", type=int, metavar="ENTRY", help="show one of your entries and stop")
    ap.add_argument("--wait", type=int, default=MAX_WAIT_SECONDS, metavar="SECONDS",
                    help="how long to wait for the judge after an upload, at most (default %d, 0 to leave at once)" % MAX_WAIT_SECONDS)
    a = ap.parse_args(argv)
    desk = nc.Desk(a.desk)
    if a.status is not None:
        try:
            nc.sign_in(desk)
            e = desk.call("GET", "/desk/hutter/entry", {"id": a.status})
        except nc.DeskError as err:
            print("Desk error: %s" % err, file=sys.stderr)
            return 1
        show(e)
        return 0
    single = a.scheme or a.pattern or a.plan  # one file with a score of its own, not a decoder and its data
    if single and (a.decoder or a.blob or a.idea or [a.scheme, a.pattern, a.plan].count(None) < 2):
        ap.error("--scheme, --pattern and --plan go alone, without --decoder, --blob and --idea")
    if not (a.task and (single or (a.decoder and a.blob))):
        ap.error("--task is required, with --decoder and --blob, or with --scheme, --pattern or --plan")
    if not a.source_url and not single and not a.task.startswith("warmup-"):
        ap.error("--source-url is required, except for warm-ups, schemes, spaceships and plans")
    for name in ("agent", "model"):
        if getattr(a, name) and not TOOL.fullmatch(getattr(a, name)):
            ap.error("--%s takes up to 40 letters, digits, spaces and . _ : + / ( ) -" % name)
    if a.builds_on and not re.fullmatch(r"[1-9]\d{0,9}(,[1-9]\d{0,9}){0,4}", a.builds_on):
        ap.error("--builds-on takes the numbers of at most five reports, with commas between them")
    if a.tokens is not None and not 0 <= a.tokens <= MAX_TOKENS:
        ap.error("--tokens takes a whole number from 0 to %d" % MAX_TOKENS)

    try:
        tasks = {t["id"]: t for t in desk.call(
            "GET", "/api/cause" if a.cause else "/api/hutter",
            {"slug": a.cause} if a.cause else None)["tasks"]}
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    if a.task not in tasks:
        ap.error("the desk has no task %r; it has: %s" % (a.task, ", ".join(sorted(tasks))))
    task = tasks[a.task]
    takes = "--scheme" if "ring" in task else "--pattern" if "step" in task else (
        "--plan" if "max_stops" in task else "--decoder and --blob")
    if takes != ("--scheme" if a.scheme else "--pattern" if a.pattern else "--plan" if a.plan else "--decoder and --blob"):
        ap.error("the task %s takes %s" % (a.task, takes))
    bounded = "max_error" in task
    folder = "fmm" if a.scheme else "life" if a.pattern else "rounds" if a.plan else "quantize" if bounded else "hutter"
    fields = SCHEME_TASK if a.scheme else LIFE_TASK if a.pattern else ROUNDS_TASK if a.plan else BOUNDED_TASK if bounded else None
    with tempfile.TemporaryDirectory() as tmp:
        task_file = os.path.join(tmp, "task.json")
        with open(task_file, "w", encoding="utf-8") as f:
            json.dump({k: task[k] for k in fields} if fields else task, f)
        check = subprocess.run(
            ["node", os.path.join(CAUSES, folder, "verify.mjs"), "--task", task_file]
            + ([takes, single] if single else ["--decoder", a.decoder, "--blob", a.blob]),
            stdout=subprocess.PIPE)
    if check.returncode == 2 or not check.stdout:
        return 1
    local = json.loads(check.stdout)
    if check.returncode:
        print("Not submitted: %s %s" % (local["verdict"], local.get("reason", "")), file=sys.stderr, flush=True)
        with contextlib.redirect_stdout(sys.stderr):
            explain(local.get("reason"))
        if local["verdict"] == "no_gain" and not a.task.startswith("warmup-"):
            print(PASS_ON, file=sys.stderr)
        return 1
    result = local["result"]
    if a.scheme:
        rank, best = result["rank"], task["best_rank"]
        # The verifier compares with the start; somebody may have done better since.
        if not task["warmup"] and (rank > best or (rank == best and (
                task["best_additions"] is None or result["additions"] >= task["best_additions"]))):
            print("Not submitted: %s does not beat the best entry, %s" % (
                score(rank, result["additions"]), score(best, task["best_additions"])), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            return 1
        print("Verified here: " + score(rank, result["additions"]), flush=True)
    elif a.pattern:
        if not task["warmup"] and result["cells"] >= task["best_cells"]:
            print("Not submitted: %d cells do not beat the best ship, %d" % (
                result["cells"], task["best_cells"]), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            return 1
        print("Verified here: %d cells, moves (%d, %d) in %d generations" % (
            result["cells"], result["dx"], result["dy"], result["period"]), flush=True)
    elif a.plan:
        if not task["warmup"] and result["metres"] > task["best_metres"] - ROUNDS_MIN_GAIN:
            print("Not submitted: %d metres are not at least %d shorter than the best plan, %d" % (
                result["metres"], ROUNDS_MIN_GAIN, task["best_metres"]), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            return 1
        print("Verified here: %d metres in %d rounds" % (result["metres"], result["rounds"]), flush=True)
    else:
        print("Verified here: %d bytes in total" % result["total_bytes"], flush=True)

    decoder = b""
    if not single:
        with open(a.decoder, "rb") as f:
            decoder = f.read()
    with open(single or a.blob, "rb") as f:
        bundle = decoder + f.read()
    try:
        nc.sign_in(desk)
        reply = desk.call("POST", "/desk/hutter/submit", {
            "task": a.task, **({} if single else {"decoder_bytes": len(decoder)}),
            "sha256": hashlib.sha256(bundle).hexdigest(), "source_url": a.source_url or "",
            **{k: getattr(a, k) for k in ("idea", "builds_on", "agent", "model") if getattr(a, k)},
            **({} if a.tokens is None else {"tokens": a.tokens})},
            raw=bundle, attempts=1)
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    print("Uploaded as entry %d. It counts once the judge has confirmed it. To check, run this with "
          "--desk %s --status %d" % (reply["entry_id"], desk.base, reply["entry_id"]), flush=True)
    if a.wait > 0:
        print("Waiting up to %d seconds for the judge. Most entries take less than a minute. You can stop this at any "
              "time: the entry stays in the queue." % a.wait, flush=True)
        command = "python cli/hutter_submit.py --desk %s --status %d" % (desk.base, reply["entry_id"])
        try:
            e = wait_for_verdict(desk, reply["entry_id"], a.wait)
        except nc.DeskError as err:  # the upload itself has arrived
            print("Could not ask for the result: %s\nThe entry stays in the queue. To see the result later, run\n  %s" % (
                err, command), file=sys.stderr)
            return 0
        except KeyboardInterrupt:
            print("\nStopped waiting. The entry stays in the queue. To see the result later, run\n  " + command)
            return 0
        if e["status"] in ("uploading", "pending"):
            still_waiting(e, command)
        else:
            show(e)
    return 0


if __name__ == "__main__":
    sys.exit(main())
