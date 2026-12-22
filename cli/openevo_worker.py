#!/usr/bin/env python3
"""OpenEvo contributor worker (standard library only).

    python cli/openevo_worker.py --desk http://127.0.0.1:8787 --handle mygithub --max-tasks 5

Leases compute tasks from a Desk, runs them with the local sim/engine.py and
submits the results. The only personal data sent is the handle you pass in.
"""
import argparse
import importlib.util
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "openevo-worker/0.1.0"
BEAT_SECONDS = 300  # leases last 20 minutes
HERE = os.path.dirname(os.path.abspath(__file__))


class DeskError(Exception):
    def __init__(self, status, code, message):
        super().__init__("%s (%s): %s" % (code, status, message))
        self.status = status
        self.code = code


class Desk:
    def __init__(self, base):
        if urllib.parse.urlsplit(base).scheme not in ("http", "https"):
            raise SystemExit("--desk must be an http(s) URL")
        self.base = base.rstrip("/")

    def call(self, method, path, query=None, body=None, attempts=4):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = None if body is None else json.dumps(body).encode("utf-8")
        if method == "POST" and data is None:
            data = b""
        req = urllib.request.Request(url, data=data, method=method, headers={
            "User-Agent": USER_AGENT, "Content-Type": "application/json"})
        for attempt in range(1, attempts + 1):
            try:
                with urllib.request.urlopen(req, timeout=30) as res:
                    return json.load(res)
            except urllib.error.HTTPError as e:
                if e.code < 500 or attempt == attempts:
                    try:
                        with e:
                            err = json.load(e)
                        raise DeskError(e.code, err["error"], err["message"]) from None
                    except (ValueError, KeyError, TypeError):
                        raise DeskError(e.code, "http_error", str(e.reason)) from None
            except OSError as e:  # includes URLError and timeouts
                if attempt == attempts:
                    raise DeskError(0, "unreachable", str(e)) from None
            time.sleep(2 ** (attempt - 1))


class Heartbeat:
    """Renews a lease in the background while the simulation runs."""

    def __init__(self, desk, lease_id, interval):
        self._desk, self._lease, self._interval = desk, lease_id, interval
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def _loop(self):
        while not self._stop.wait(self._interval):
            try:
                self._desk.call("POST", "/desk/beat", {"lease": self._lease}, attempts=1)
                print("        heartbeat: lease renewed", flush=True)
            except DeskError as e:
                print("        heartbeat failed: %s" % e, flush=True)

    def __enter__(self):
        self._thread.start()

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join(timeout=35)


def load_engine(path):
    candidates = [path] if path else [
        os.path.join(HERE, "..", "sim", "engine.py"), os.path.join(HERE, "engine.py")]
    for c in candidates:
        if os.path.isfile(c):
            spec = importlib.util.spec_from_file_location("openevo_engine", c)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise SystemExit("cannot find sim/engine.py; pass --engine PATH")


def feedback(r):
    votes = "%d/%d matching" % (r["agreeing"], r["required"])
    if r["consensus"] == "verified":
        msg = "VERIFIED, consensus reached (%s)" % votes
        if r["discovered_by"]:
            msg += "; discovery credited to @%s" % r["discovered_by"]
        if r["evidence_task_id"]:
            msg += "; opened %s" % r["evidence_task_id"]
        return msg
    if r["consensus"] == "disputed":
        return "DISPUTED, another handle submitted a different hash (%s); needs a tie-breaker" % votes
    return "PENDING, waiting for another contributor (%s)" % votes


def run_one(desk, engine, handle, label, beat_seconds):
    """Process one task. Returns False when the desk has none to offer."""
    got = desk.call("GET", "/desk/next", {"handle": handle, "kind": "compute"})
    task = got["task"]
    if task is None:
        return False
    if task["engine_version"] != engine.ENGINE_VERSION:
        raise SystemExit("task needs engine %s but the local engine is %s; update your checkout"
                         % (task["engine_version"], engine.ENGINE_VERSION))
    print("[%s] %s  %s  seed=%d" % (label, task["id"],
                                    engine.canonical_json(task["params"]), task["seed"]), flush=True)
    lease_id = got["lease"]["lease_id"]
    start = time.monotonic()
    with Heartbeat(desk, lease_id, beat_seconds):
        result = engine.run(task["scenario_id"], task["params"], task["seed"])
    digest = result.pop("state_hash")
    print("        phase=%s  %.2fs\n        sha256=%s"
          % (result["phase_label"], time.monotonic() - start, digest), flush=True)
    reply = desk.call("POST", "/desk/submit", body={
        "lease_id": lease_id, "handle": handle, "state_hash": digest,
        "result_json": engine.canonical_json(result), "doi_citations": []})
    print("        " + feedback(reply), flush=True)
    return True


def main(argv=None):
    ap = argparse.ArgumentParser(description="OpenEvo contributor worker")
    ap.add_argument("--desk", required=True, help="Desk base URL")
    ap.add_argument("--handle", required=True, help="your GitHub handle")
    ap.add_argument("--max-tasks", type=int, default=5)
    ap.add_argument("--engine", help="path to engine.py (default: ../sim/engine.py)")
    ap.add_argument("--beat-seconds", type=float, default=BEAT_SECONDS,
                    help="heartbeat interval (default: %(default)s)")
    a = ap.parse_args(argv)
    engine = load_engine(a.engine)
    desk = Desk(a.desk)
    print("OpenEvo worker: engine %s, desk %s, handle @%s"
          % (engine.ENGINE_VERSION, desk.base, a.handle.lstrip("@")), flush=True)
    done = 0
    try:
        while done < a.max_tasks:
            if not run_one(desk, engine, a.handle, "%d/%d" % (done + 1, a.max_tasks), a.beat_seconds):
                print("No task available for this handle right now.")
                break
            done += 1
    except DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Interrupted; the unfinished lease expires within 20 minutes.")
        return 130
    finally:
        print("Finished: %d task(s) submitted." % done, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
