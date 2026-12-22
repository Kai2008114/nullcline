#!/usr/bin/env python3
"""The clock of an unattended run: call it at the start of every round.

    python cli/overnight.py ../overnight-2027-01-31 "context: previous row, same column"

The first call starts the clock. Exit code 0: go on with this round. Exit code 1: the
time or the rounds are used up, so stop and write the report. The limits belong to the
folder: they are set by the first call and later calls cannot change them. Every run
gets its own folder.
"""
import argparse
import json
import os
import sys
import time


def main(argv=None):
    ap = argparse.ArgumentParser(description="Count the rounds of an unattended run")
    ap.add_argument("folder")
    ap.add_argument("idea", help="what this round tries, in one line")
    ap.add_argument("--minutes", type=int, default=30, help="1 to 480, default 30; first call only")
    ap.add_argument("--rounds", type=int, default=5, help="1 to 50, default 5; first call only")
    a = ap.parse_args(argv)
    if not (1 <= a.minutes <= 480 and 1 <= a.rounds <= 50):
        ap.error("--minutes takes 1 to 480 and --rounds 1 to 50")
    path = os.path.join(a.folder, "overnight.json")
    now = int(time.time())
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            run = json.load(f)
    else:
        run = {"started": now, "minutes": a.minutes, "rounds": a.rounds, "tried": []}
    left = run["started"] + run["minutes"] * 60 - now
    if left <= 0 or len(run["tried"]) >= run["rounds"]:
        print("STOP: %s used up. Start nothing new and write the report."
              % ("the time is" if left <= 0 else "the rounds are"))
        return 1
    run["tried"].append({"at": now, "idea": a.idea})
    os.makedirs(a.folder, exist_ok=True)
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(run, f, indent=2)
    os.replace(path + ".new", path)
    print("Round %d of %d, %d minutes left." % (len(run["tried"]), run["rounds"], (left + 59) // 60))
    return 0


if __name__ == "__main__":
    sys.exit(main())
