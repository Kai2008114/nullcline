#!/usr/bin/env python3
"""Shows on the page of a cause that somebody works on it (standard library only).

    python cli/checkin.py --task fmm-5x5x5-zt --track attack --step reading --sign-in
    python cli/checkin.py --task fmm-5x5x5-zt --track attack --step measuring --round 2 --rounds 5
    python cli/checkin.py --task fmm-5x5x5-zt --stop

Public are the GitHub login and picture, the task, the track, the step, the round and the time,
until two hours after the last call or until --stop. Nothing else is sent. Without --sign-in it
never waits for a person, so an unattended run can call it. Exit code 1 means that it did not
work: go on without it.
"""
import argparse
import sys

import nullcline_worker as nc

DESK = "https://nullcline.taiwancapex.com"
# The same lists are in worker/src/working.js.
TRACKS = ("join", "attack", "research", "audit", "overnight")
STEPS = ("reading", "measuring", "building", "verifying", "writing")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Show or end a sign that you work on a task")
    ap.add_argument("--task", required=True, help="the task id")
    ap.add_argument("--track", choices=TRACKS)
    ap.add_argument("--step", choices=STEPS)
    ap.add_argument("--round", type=int, help="which round of the run this is")
    ap.add_argument("--rounds", type=int, help="how many rounds the run may have")
    ap.add_argument("--stop", action="store_true", help="the run is over: take the sign away")
    ap.add_argument("--sign-in", action="store_true", help="sign in with GitHub first if needed; waits for a person")
    ap.add_argument("--desk", default=DESK)
    a = ap.parse_args(argv)
    if not a.stop and not (a.track and a.step):
        ap.error("give --track and --step, or --stop")
    desk = nc.Desk(a.desk)
    try:
        if a.sign_in:
            nc.sign_in(desk)
        else:
            token = nc.read_credentials().get(desk.base)
            if not isinstance(token, str):
                print("Not signed in, so nothing was sent. Go on without it, or add --sign-in while your person is here.")
                return 1
            desk.token = token
        if a.stop:
            desk.call("POST", "/desk/working/stop", {"task": a.task}, attempts=2)
            print("This run is over. The page drops it within about ten minutes, mostly at once.")
            return 0
        body = {"task": a.task, "track": a.track, "step": a.step}
        if a.round is not None or a.rounds is not None:
            body.update(round=a.round, rounds=a.rounds)
        done = desk.call("POST", "/desk/working", body=body, attempts=2)
        print("Shown on %s/%s for two hours, or until --stop." % (desk.base, done["cause"]))
        return 0
    except nc.DeskError as e:
        print("Desk error: %s. Go on without it." % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
