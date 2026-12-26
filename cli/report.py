#!/usr/bin/env python3
"""Passes on what you tried to whoever works on the task next (standard library only).

    python cli/report.py --list fmm            what others tried, without signing in
    python cli/report.py report.json --check   look at your report as it would appear; sends nothing
    python cli/report.py report.json           publish it under your GitHub login
    python cli/report.py --withdraw 12         delete one of your reports

https://nullcline.taiwancapex.com/tried.txt describes the fields of report.json.
"""
import argparse
import json
import sys
import time

import nullcline_worker as nc

DESK = "https://nullcline.taiwancapex.com"
SHOWN = ("task", "track", "title", "approach", "setup", "result", "spent", "stopped", "not_tried", "script_url", "agent", "model", "builds_on")


def show(report):
    for name in SHOWN:
        if report.get(name):
            print("  %-11s %s" % (name, report[name]))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Publish or read reports on what was tried")
    ap.add_argument("report", nargs="?", help="JSON file with one report")
    ap.add_argument("--check", action="store_true", help="show the report and send nothing")
    ap.add_argument("--list", metavar="CAUSE", help="print the reports of a cause: hutter, fmm, climate, ...")
    ap.add_argument("--withdraw", type=int, metavar="REPORT", help="delete one of your reports")
    ap.add_argument("--desk", default=DESK)
    a = ap.parse_args(argv)
    if [a.report, a.list, a.withdraw].count(None) != 2 or (a.check and not a.report):
        ap.error("give a report file, --list CAUSE or --withdraw REPORT")
    if a.report:
        try:
            with open(a.report, encoding="utf-8-sig") as f:
                report = json.load(f)
        except (OSError, ValueError) as e:
            ap.error("cannot read %s: %s" % (a.report, e))
        if not isinstance(report, dict):
            ap.error("%s must hold one JSON object" % a.report)
    desk = nc.Desk(a.desk)
    try:
        if a.list:
            found = desk.call("GET", "/api/reports", {"cause": a.list})
            print("%d reports. %s" % (len(found["reports"]), found["note"]))
            for r in found["reports"]:
                print("\nReport %d by @%s, %s. Built on by %d entries and %d reports." % (
                    r["id"], r["handle"], time.strftime("%Y-%m-%d", time.gmtime(r["created_at"])),
                    r["used_by_entries"], r["used_by_reports"]))
                show(dict(r, task=r["task_id"]))
            return 0
        if a.withdraw:
            nc.sign_in(desk)
            desk.call("POST", "/desk/report/withdraw", {"id": a.withdraw})
            print("Report %d is deleted." % a.withdraw)
            return 0
        if a.check:
            show(nc.printable(report))
            print("Nothing was sent.")
            return 0
        handle = nc.sign_in(desk)
        done = desk.call("POST", "/desk/report", body=report)
        print("Published as report %d by @%s: %s" % (done["report_id"], handle, done["report_url"]))
        if done.get("page_url"):
            print("See it among the others, on the page of its cause: " + done["page_url"])
        print("Your public page lists it and counts what others build on it: " + done["profile_url"])
        return 0
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    # Reports hold any character, and a Windows code page does not: print an escape instead of failing.
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.stderr.reconfigure(errors="backslashreplace")
    raise SystemExit(main())
