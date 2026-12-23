#!/usr/bin/env python3
"""Verify a Hutter bundle on this computer, then upload it to the Desk.

    python cli/hutter_submit.py --desk URL --task hutter-weights-1 \\
        --decoder d.wasm --blob b.bin --source-url https://github.com/you/your-decoder
    python cli/hutter_submit.py --desk URL --status 12

Needs Node 22.13 or later. Verified bundles and the source link become public, except
for warm-up tasks, which need no source link.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

import nullcline_worker as nc

VERIFY = os.path.join(nc.HERE, "..", "causes", "hutter", "verify.mjs")

TOOL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._:+/()-]{0,39}")  # as in worker/src/hutter.js
MAX_TOKENS = 10 ** 10  # as in worker/src/hutter.js


def main(argv=None):
    ap = argparse.ArgumentParser(description="Submit a Hutter bundle")
    ap.add_argument("--desk", required=True)
    for name in ("task", "decoder", "blob", "source-url"):
        ap.add_argument("--" + name)
    ap.add_argument("--idea", type=int, metavar="ISSUE",
                    help="number of the idea you built on; its author gets 25%% of the credit")
    for name in ("agent", "model"):
        ap.add_argument("--" + name, help="the %s that made this entry, optional; shown publicly as "
                        "self-reported" % name)
    ap.add_argument("--tokens", type=int, help="tokens spent on this entry alone, optional; added to a public "
                    "total that is marked self-reported. Leave it out if you do not know the number")
    ap.add_argument("--cause", help="slug of a hosted cause; leave out for Hutter")
    ap.add_argument("--status", type=int, metavar="ENTRY", help="show one of your entries and stop")
    a = ap.parse_args(argv)
    desk = nc.Desk(a.desk)
    if a.status is not None:
        try:
            nc.sign_in(desk)
            e = desk.call("GET", "/desk/hutter/entry", {"id": a.status})
        except nc.DeskError as err:
            print("Desk error: %s" % err, file=sys.stderr)
            return 1
        print("Entry %d, %s: %s%s, %d bytes" % (e["entry_id"], e["task_id"], e["status"],
              " (%s)" % e["reason"] if e["reason"] else "", e["total_bytes"]))
        if e["credit_bytes"]:
            print("Credit: %d bytes%s" % (e["credit_bytes"] - e["idea_credit_bytes"],
                  ", and %d for the author of idea #%d" % (e["idea_credit_bytes"], e["idea"])
                  if e["idea_credit_bytes"] else ""))
        if e.get("profile_url"):
            print("\nYour public page: %s\nBadge for a GitHub README:\n%s" % (e["profile_url"], e["badge_markdown"]))
        return 0
    if not (a.task and a.decoder and a.blob):
        ap.error("--task, --decoder and --blob are required")
    if not a.source_url and not a.task.startswith("warmup-"):
        ap.error("--source-url is required, except for warm-ups")
    for name in ("agent", "model"):
        if getattr(a, name) and not TOOL.fullmatch(getattr(a, name)):
            ap.error("--%s takes up to 40 letters, digits, spaces and . _ : + / ( ) -" % name)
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
    with tempfile.TemporaryDirectory() as tmp:
        task_file = os.path.join(tmp, "task.json")
        with open(task_file, "w", encoding="utf-8") as f:
            json.dump(tasks[a.task], f)
        check = subprocess.run(["node", VERIFY, "--task", task_file, "--decoder", a.decoder,
                                "--blob", a.blob], stdout=subprocess.PIPE)
    if check.returncode == 2 or not check.stdout:
        return 1
    local = json.loads(check.stdout)
    if check.returncode:
        print("Not submitted: %s %s" % (local["verdict"], local.get("reason", "")), file=sys.stderr)
        return 1
    print("Verified here: %d bytes in total" % local["result"]["total_bytes"], flush=True)

    with open(a.decoder, "rb") as f:
        decoder = f.read()
    with open(a.blob, "rb") as f:
        bundle = decoder + f.read()
    try:
        nc.sign_in(desk)
        reply = desk.call("POST", "/desk/hutter/submit", {
            "task": a.task, "decoder_bytes": len(decoder),
            "sha256": hashlib.sha256(bundle).hexdigest(), "source_url": a.source_url or "",
            **{k: getattr(a, k) for k in ("idea", "agent", "model") if getattr(a, k)},
            **({} if a.tokens is None else {"tokens": a.tokens})},
            raw=bundle, attempts=1)
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    print("Uploaded as entry %d. It counts once the judge has confirmed it. To check, run this with "
          "--desk %s --status %d" % (reply["entry_id"], desk.base, reply["entry_id"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
