#!/usr/bin/env python3
"""Sends a design for the next epoch of the open world, or lists yours (standard library only).

    python cli/world_submit.py design.json      one design per account and epoch; a later one replaces it
    python cli/world_submit.py --mine           what became of your designs

design.json: {"parent": 42, "change": {"size": 0.5, "add": "eyes"}, "region": 7}
Try it first with: node cli/world.mjs try design.json
"""
import argparse
import json
import time

import nullcline_worker as nc


def main(argv=None):
    ap = argparse.ArgumentParser(description="Send a design to the open world.")
    ap.add_argument("design", nargs="?", help="JSON file with parent, change and, if you like, region")
    ap.add_argument("--mine", action="store_true", help="list your latest designs")
    ap.add_argument("--desk", default="https://nullcline.taiwancapex.com")
    args = ap.parse_args(argv)
    if bool(args.design) == args.mine:
        ap.error("give a design file, or --mine")
    if args.design:
        with open(args.design, encoding="utf-8") as f:
            design = json.load(f)
    desk = nc.Desk(args.desk)
    nc.sign_in(desk)
    try:
        if args.design:
            r = desk.call("POST", "/desk/world/design", body=design)
            print("Accepted for epoch %d, which closes at %s." % (
                r["accepted_for_epoch"], time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(r["closes_at"]))))
            if r["lost_parts"]:
                print("The new way of life costs these parts: " + ", ".join(r["lost_parts"]))
            return 0
        mine = desk.call("GET", "/desk/world/designs")
        if mine["epoch"] is not None:
            print("The world is at epoch %d, with %d living species." % (mine["epoch"], mine["living"]))
        for d in mine["designs"]:
            if d["species"] is None:
                fate = d["status"] + (": " + d["reason"] if d["reason"] else "")
            else:
                fate = "%s (species %d), " % (d["name"], d["species"])
                if d["now"]:
                    fate += "alive for %d epochs, number %d by biomass (%.2f), in %d of 40 regions" % (
                        mine["epoch"] - d["epoch"], d["now"]["rank"], d["now"]["biomass"], d["now"]["regions"])
                elif d["died"] is not None:
                    fate += "died in epoch %d after %d epochs%s" % (
                        d["died"], d["died"] - d["epoch"], ", during: " + d["died_during"] if d["died_during"] else "")
                else:
                    fate += "alive when its world ended"
                if d["children"]:
                    fate += "; direct descendant species: %d" % d["children"]
            print("%s, epoch %d: %s" % (d["world"], d["epoch"], fate))
        return 0
    except nc.DeskError as e:
        print("refused: %s" % e)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
