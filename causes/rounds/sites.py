#!/usr/bin/env python3
"""Rebuild the site files of this cause from two open datasets. Standard library only.

    python causes/rounds/sites.py REGISTER.csv SOURCES.json OUTPUT_FOLDER

REGISTER.csv   factories in operation, Ministry of Economic Affairs, data.gov.tw
SOURCES.json   dataset 118447 of data.gov.tw (EMS_S_01), Ministry of Environment: a JSON list

Both change every day, so a later download gives other sites. The files in
worker/public/rounds/ are the frozen ones that the tasks name by sha256. They hold positions
only: no names, addresses or numbers of any register.
"""
import csv
import json
import os
import re
import sys

HSINCHU = (249300, 2741400)  # Hsinchu Science Park; the warm-up has every site within 6 km
ELECTRONICS = {"26", "27", "28"}  # electronic parts; computers and optics; electrical equipment


def metre(value):
    try:
        return round(float(value))
    except (TypeError, ValueError):
        return 0


def main(register, sources, out):
    industry = {}
    with open(register, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            if row["工廠登記狀態"].strip() == "生產中":
                industry[row["工廠登記編號"].strip()] = set(re.findall(r"(?<!\d)(\d\d)(?!\d)", row["產業類別"]))
    with open(sources, encoding="utf-8") as f:
        listed = json.load(f)
    place = {}
    for row in listed:
        number = (row["facno"] or "").strip()
        x, y = metre(row["twd97tm2x"]), metre(row["twd97tm2y"])
        # Main island. Without a position the dataset has zeros.
        if number in industry and 140000 < x < 360000 and 2420000 < y < 2800000:
            place.setdefault(number, (x, y))
    electronics = {p for number, p in place.items() if industry[number] & ELECTRONICS}
    taiwan = set(place.values())
    hsinchu = {p for p in taiwan if (p[0] - HSINCHU[0]) ** 2 + (p[1] - HSINCHU[1]) ** 2 <= 6000 ** 2}
    for name, points in (("taiwan", taiwan), ("electronics", electronics), ("hsinchu", hsinchu)):
        # Sorted by position, so a line number says nothing about the registers.
        with open(os.path.join(out, name + ".txt"), "w", encoding="ascii", newline="\n") as f:
            f.writelines("%d %d\n" % p for p in sorted(points))
        print(name, len(points), "sites")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
