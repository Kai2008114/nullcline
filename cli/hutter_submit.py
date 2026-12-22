#!/usr/bin/env python3
"""Verify a Hutter bundle on this computer, then upload it to the Desk.

    python cli/hutter_submit.py --desk URL --task hutter-weights-1 \\
        --decoder d.wasm --blob b.bin --source-url https://github.com/you/your-decoder

Needs Node 24 or later. Verified bundles and the source link become public.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile

import nullcline_worker as nc

VERIFY = os.path.join(nc.HERE, "..", "causes", "hutter", "verify.mjs")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Submit a Hutter bundle")
    for name in ("desk", "task", "decoder", "blob", "source-url"):
        ap.add_argument("--" + name, required=True)
    a = ap.parse_args(argv)

    desk = nc.Desk(a.desk)
    try:
        tasks = {t["id"]: t for t in desk.call("GET", "/api/hutter")["tasks"]}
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
            "sha256": hashlib.sha256(bundle).hexdigest(), "source_url": a.source_url},
            raw=bundle, attempts=1)
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    print("Uploaded as entry %d; it counts once the judge has confirmed it." % reply["entry_id"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
