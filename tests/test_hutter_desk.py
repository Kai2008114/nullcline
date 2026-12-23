#!/usr/bin/env python3
"""Hutter uploads, judging and credit against a real local Worker:
python tests/test_hutter_desk.py   (about 2 minutes; needs Node 24 and wrangler 4)
"""
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from xml.etree import ElementTree

import test_e2e as e2e

JUDGE_TOKEN = "judge-token-for-tests-0123456789abcdef"
JUDGE = os.path.join(e2e.ROOT, "causes", "hutter", "judge.mjs")
SUBMIT = os.path.join(e2e.ROOT, "cli", "hutter_submit.py")
SOURCE = "https://example.com/source"
TASK = {"id": "fixture-fill", "target_sha256": hashlib.sha256(b"A" * 100000).hexdigest(),
        "target_bytes": 100000, "baseline_bytes": 1000,
        "copies": 2, "max_memory_mib": 1, "max_seconds": 2}
TASKS = [(t, json.dumps(t, sort_keys=True, separators=(",", ":")))
         for t in (TASK, dict(TASK, id="warmup-fixture", copies=1))]

SLOW = dict(TASK, max_seconds=30)
SLOW_TEXT = json.dumps(SLOW, sort_keys=True, separators=(",", ":"))


def make_decoder(options="{}"):
    code = "import {decoder} from './tests/wasm_fixture.mjs'; process.stdout.write(decoder(%s))" % options
    return subprocess.run(["node", "--input-type=module", "-e", code], cwd=e2e.ROOT,
                          stdout=subprocess.PIPE, check=True).stdout


def padded(decoder, extra):
    """The same decoder, `extra` bytes longer (a custom section with an empty name)."""
    size = extra - 3
    return decoder + bytes([0, size & 127 | 128, size >> 7, 0]) + b"\7" * (size - 1)


class HutterBase(e2e.DeskHarness):
    extra_sql = "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, %d);\n" % (
        t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["copies"]) for t, text in TASKS)
    extra_vars = ("JUDGE_TOKEN:" + JUDGE_TOKEN, "GITHUB_ACTIONS_TOKEN:test-actions-token", "JUDGE_REPO:owner/repo")

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.decoder = make_decoder()

    def upload(self, handle, decoder, blob, sha=None, source=SOURCE, task="fixture-fill", size=None, idea=None, **tools):
        body = decoder + blob
        query = urllib.parse.urlencode({
            "task": task, "decoder_bytes": len(decoder) if size is None else size,
            "sha256": sha or hashlib.sha256(body).hexdigest(), "source_url": source,
            **({} if idea is None else {"idea": idea}), **tools})
        return self.raw("POST", "/desk/hutter/submit?" + query, body, e2e.token_for(handle))

    def raw(self, method, path, body=None, token=None):
        headers = {"authorization": "Bearer " + token} if token else {}
        req = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
                return r.status, json.loads(data) if "json" in r.headers["content-type"] else data
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.load(e)

    def accept(self, *args, **kw):
        status, r = self.upload(*args, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def judge(self):
        r = subprocess.run(["node", JUDGE, "--desk", self.base], stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=100,
                           env=dict(os.environ, NULLCLINE_JUDGE_TOKEN=JUDGE_TOKEN))
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))

    def entry(self, handle, entry_id):
        status, r = self.call("GET", "/desk/hutter/entry?id=%d" % entry_id, token=e2e.token_for(handle))
        self.assertEqual(status, 200, r)
        return r

    def check_security_headers(self, headers):
        self.assertIn("default-src 'none'", headers["content-security-policy"])
        self.assertNotIn("google", headers["content-security-policy"])
        self.assertEqual(headers["strict-transport-security"], "max-age=31536000; includeSubDomains")
        self.assertEqual(headers["permissions-policy"], "camera=(), microphone=(), geolocation=()")

    def sql(self, text):
        r = subprocess.run(
            self.wrangler + ["d1", "execute", "nullcline", "--local", "--yes", "--persist-to", self.tmp,
                             "--command", text], cwd=e2e.WORKER, env=self.env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))

    def page(self, path):
        """Status, address after redirects, and text of an HTML page."""
        try:
            with urllib.request.urlopen(self.base + path, timeout=30) as r:
                self.check_security_headers(r.headers)
                return r.status, urllib.parse.urlsplit(r.url).path, r.read().decode()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, path, e.read().decode()


class HutterDesk(HutterBase, unittest.TestCase):
    def test_a_queue_judging_and_credit(self):
        big = padded(self.decoder, 50)
        first = self.accept("alice", big, b"A" * 500, agent="Claude Code", model=" org/model-1:32b ",
                            tokens=1200000)
        worse = self.accept("bob", self.decoder, b"A" * 600, agent="Hidden agent", tokens=777)
        wrong = self.accept("mallory", self.decoder, b"B" * 100)

        # Three uploads at once start the judge once.
        self.wait_for_dispatches(1)
        self.assertEqual(e2e.FakeGitHub.dispatches, [
            ("/repos/owner/repo/actions/workflows/judge.yml/dispatches", "Bearer test-actions-token", {"ref": "main"})])

        # Before judging: who, which task and when are public, but nothing that helps a copy.
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["tasks"][0]["pending"], public["entries"]), (3, []))
        self.assertEqual([q["handle"] for q in public["queue"]], ["alice", "bob", "mallory"])
        self.assertEqual(set(public["queue"][0]), {"handle", "task_id", "created_at"})
        self.assertIsNone(public["judge_seen_at"])
        self.assertEqual(public["tasks"][0]["best_bytes"], 1000)
        lab = self.lab()
        self.assertEqual((lab["reported_tokens"], lab["token_reports"], lab["progress"]["waiting_queue"]), (None, 0, 3))
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.call("GET", "/desk/hutter/entry?id=%d" % first,
                                   token=e2e.token_for("bob"))[0], 404)
        self.assertEqual(self.upload("zoe", big, b"A" * 500)[1]["error"], "duplicate")

        # The judge routes need the judge's own token.
        for token in (None, "wrong", e2e.token_for("alice")):
            for path in ("next", "bundle?entry=%d" % first):
                self.assertEqual(self.raw("GET", "/judge/hutter/" + path, token=token)[0], 401)
            self.assertEqual(self.call("POST", "/judge/hutter/verdict", {}, token=token)[0], 401)

        # Verdicts must describe the entry and follow the queue.
        def verdict(**body):
            status, r = self.call("POST", "/judge/hutter/verdict", body, token=JUDGE_TOKEN)
            return status, r.get("error")
        forged = json.dumps({"task_id": "fixture-fill"})
        self.assertEqual(verdict(entry_id=first, verdict="exact", result_json=forged,
                                 state_hash=hashlib.sha256(forged.encode()).hexdigest()),
                         (422, "bad_result"))
        self.assertEqual(verdict(entry_id=worse, verdict="rejected", reason="timeout"), (409, "not_next"))
        self.assertEqual(verdict(entry_id=first, verdict="maybe"), (400, "bad_request"))

        self.judge()
        total = len(big) + 500
        got = self.entry("alice", first)
        credit = 2 * (1000 - total)
        self.assertEqual((got["status"], got["credit_bytes"]), ("verified", credit))
        self.assertEqual(self.entry("bob", worse)["status"], "superseded")
        self.assertEqual((self.entry("mallory", wrong)["status"], self.entry("mallory", wrong)["reason"]),
                         ("rejected", "wrong_output"))

        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first), (200, big + b"A" * 500))
        for hidden in (worse, wrong):
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % hidden)[0], 404)
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["tasks"][0]["best_bytes"], public["tasks"][0]["best_entry_id"]), (total, first))
        self.assertEqual(public["leaderboard"],
                         [{"handle": "alice", "credit_bytes": credit, "verified_entries": 1, "warmups": 0,
                           "ideas": 0}])
        self.assertEqual(public["queue"], [])
        self.assertGreater(public["judge_seen_at"], 0)
        self.assertIsNone(next(e for e in public["entries"] if e["entry_id"] == wrong)["source_url"])

        # What made an entry is shown once it is accepted, and only then.
        tools = {e["entry_id"]: (e["agent"], e["model"]) for e in public["entries"]}
        self.assertEqual(tools, {first: ("Claude Code", "org/model-1:32b"), worse: (None, None), wrong: (None, None)})
        self.assertNotIn("Hidden agent", json.dumps(public))
        best = public["tasks"][0]
        self.assertEqual((best["best_by"], best["best_agent"], best["best_model"]),
                         ("alice", "Claude Code", "org/model-1:32b"))
        self.assertIn("Claude Code, org/model-1:32b (self-reported)", self.page("/entry/%d" % first)[2])

        self.check_records(first, (worse, wrong), total)

        # Moving blob bytes into the decoder must neither earn credit by itself nor
        # take credit away from the next honest entry.
        stuffed = padded(self.decoder, total - 64 - len(self.decoder) - 1)
        self.accept("carol", stuffed, b"A")
        self.judge()
        self.accept("dan", self.decoder, b"A" * 400)
        self.judge()
        board = {r["handle"]: r["credit_bytes"] for r in self.call("GET", "/api/hutter")[1]["leaderboard"]}
        self.assertEqual(board, {"alice": credit, "carol": 128,
                                 "dan": 2 * (total - 64 - len(self.decoder) - 400)})
        # The front page counts tokens of accepted entries only, so not bob's 777.
        lab = self.lab()
        self.assertEqual((lab["reported_tokens"], lab["token_reports"], lab["active_contributors"]), (1200000, 1, 3))
        self.assertEqual(lab["progress"], {
            "active_causes": 2, "verified_entries": 3, "verified_sim_cells": 0, "total_sim_cells": 201,
            "bytes_saved_total": sum(board.values()), "verified_24h": 3, "waiting_queue": 0})

    def lab(self):
        return self.call("GET", "/api/summary")[1]["lab"]

    def badge(self, github_id):
        time.sleep(1)  # written after the reply to the judge; reading a missing object can hang wrangler
        path = os.path.join(self.tmp, "badge.svg")
        r = subprocess.run(
            self.wrangler + ["r2", "object", "get", "nullcline-public/badge/%d.svg" % github_id, "--local",
                             "--persist-to", self.tmp, "--file", path], cwd=e2e.WORKER, env=self.env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        with open(path, encoding="utf-8") as f:
            return ElementTree.fromstring(f.read()).get("aria-label")

    def check_records(self, first, hidden, total):
        saved = 1000 - total
        status, _, html = self.page("/entry/%d" % first)
        self.assertEqual(status, 200)
        got = self.entry("alice", first)
        for text in ("%d bytes smaller" % saved, "from 1,000 to %d bytes" % total, got["state_hash"], SOURCE,
                     "%d bytes: %d saved, and the file counts 2 times" % (2 * saved, saved), "Smallest so far",
                     "head -c %d " % got["decoder_bytes"], "permanent id 1<"):
            self.assertIn(text, html)
        for path in ["/entry/%d" % n for n in hidden] + ["/entry/0", "/entry/x", "/entry/", "/entry/9999"]:
            self.assertEqual(self.page(path)[0], 404, path)
        for path in ("/u/1", "/u/alice", "/u/Alice", "/u/@alice"):
            status, final, html = self.page(path)
            self.assertEqual((status, final), (200, "/u/1"), path)
        self.assertIn('href="/entry/%d"' % first, html)
        self.assertIn("/badge/1.svg)](https://nullcline.taiwancapex.com/u/1)", html)
        # No accepted work, no page and no hint that the account exists.
        for path in ("/u/2", "/u/bob", "/u/@bob", "/u/999", "/u/nobody", "/u/", "/u/a%3Cb"):
            self.assertEqual(self.page(path)[:2], (404, path))
            conn = http.client.HTTPConnection("127.0.0.1", int(self.base.rsplit(":", 1)[1]), timeout=30)
            conn.request("GET", path)
            self.assertEqual(conn.getresponse().status, 404, path)  # not a redirect first
            conn.close()
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % (2 * saved))

    def wait_for_dispatches(self, n):
        deadline = time.time() + 15
        while len(e2e.FakeGitHub.dispatches) < n and time.time() < deadline:
            time.sleep(0.1)
        self.assertEqual(len(e2e.FakeGitHub.dispatches), n)

    def test_i_judge_is_started(self):
        github = e2e.FakeGitHub

        def cron(sql):
            self.sql(sql)
            del github.dispatches[:]
            url = self.base + "/__scheduled?cron=" + urllib.parse.quote("*/10 * * * *")
            with urllib.request.urlopen(url, timeout=30) as res:
                self.assertEqual(res.status, 200)
        self.judge()  # empty queue, judge just seen
        cron("UPDATE hutter_wake SET last_sent_at = 0")
        time.sleep(1)
        self.assertEqual(github.dispatches, [])
        # A judge that has been quiet for long is started although nothing waits. GitHub
        # refusing is not an error for anyone but the log, which never shows the token.
        github.dispatch_status = 403
        self.addCleanup(setattr, github, "dispatch_status", 204)
        cron("UPDATE hutter_judge SET last_seen_at = 0")
        self.wait_for_dispatches(1)
        with open(self.log, encoding="utf-8", errors="replace") as f:
            log = f.read()
        self.assertIn("judge_wake", log)
        self.assertNotIn("test-actions-token", log)
        github.dispatch_status = 204
        cron("UPDATE hutter_wake SET last_sent_at = 0")
        self.wait_for_dispatches(1)
        # An upload within the minute does not ask again; the ten-minute check does later.
        self.accept("carol", self.decoder, b"AB", task="warmup-fixture")
        time.sleep(1)
        self.assertEqual(len(github.dispatches), 1)
        cron("UPDATE hutter_judge SET last_seen_at = 4102444800; UPDATE hutter_wake SET last_sent_at = 0")
        self.wait_for_dispatches(1)

    def test_b_bad_uploads(self):
        d, blob = self.decoder, b"A" * 300
        for want, kw in (
                ((422, "no_gain"), dict(blob=b"A" * 900)),
                ((422, "no_gain"), dict(blob=b"A" * 390)),  # smaller, but by less than 64 bytes
                ((404, "no_task"), dict(task="nope")),
                ((400, "bad_hash"), dict(sha="XYZ")),
                ((422, "upload_failed"), dict(sha="0" * 64)),
                ((400, "bad_request"), dict(size=0)),
                ((400, "bad_request"), dict(size=len(d) + 300)),
                *(((400, "bad_tokens"), dict(tokens=n)) for n in ("-1", "10000000001", "1.5", "1e3", "many")),
                ((400, "bad_source_url"), dict(source="http://example.com/")),
                ((400, "bad_source_url"), dict(source="javascript:alert(1)")),
                ((400, "bad_source_url"), dict(source="https://user:pw@example.com/"))):
            status, r = self.upload("erin", **dict(dict(decoder=d, blob=blob), **kw))
            self.assertEqual((status, r["error"]), want, kw)
        self.assertEqual(self.raw("POST", "/desk/hutter/submit", b"x")[0], 401)
        # A decoder has its own limit, whatever the task allows in total.
        for size, want in ((2 ** 20, "no_gain"), (2 ** 20 + 1, "decoder_too_large")):
            self.assertEqual(self.upload("erin", b"\0" * size, b"A")[1]["error"], want)
        # A failed upload does not block the correct one.
        self.accept("erin", d, blob)
        # A refused upload leaves the connection usable.
        conn = http.client.HTTPConnection("127.0.0.1", int(self.base.rsplit(":", 1)[1]), timeout=30)
        head = {"authorization": "Bearer " + e2e.token_for("erin")}
        for _ in range(2):
            conn.request("POST", "/desk/hutter/submit?task=x", b"A" * 300000, head)
            res = conn.getresponse()
            self.assertEqual((res.status, len(res.read()) > 0), (400, True))
        conn.close()

    def test_e_open_entry_limit(self):
        for n in (2, 3, 4):
            self.accept("frank", self.decoder, b"A" * n)
        status, r = self.upload("frank", self.decoder, b"A" * 5)
        self.assertEqual((status, r["error"]), (429, "entry_limit"))
        self.judge()  # leave an empty queue

    def test_c_timeouts_are_limited(self):
        def loop(n):
            return padded(make_decoder("{code: [3, 0x40, 0x0c, 0, 0x0b, 0x41, 0]}"), n)
        first = loop(5)
        for handle in ("zoe", "zoe"):  # the same bundle may be retried after a timeout
            entry_id = self.accept(handle, first, b"A")
            self.judge()
            self.assertEqual(self.entry(handle, entry_id)["reason"], "timeout")
        self.assertEqual(self.upload("zoe", loop(6), b"A")[1]["error"], "entry_limit")

    def test_f_cleanup_removes_only_orphans(self):
        best = self.call("GET", "/api/hutter")[1]["tasks"][0]["best_entry_id"]

        def r2(action, entry_id, *args):
            return subprocess.run(
                self.wrangler + ["r2", "object", action, "nullcline/hutter/%d" % entry_id, "--local",
                                 "--persist-to", self.tmp, *args], cwd=e2e.WORKER, env=self.env,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        orphan = os.path.join(self.tmp, "orphan")
        with open(orphan, "wb") as f:
            f.write(b"left behind")
        self.assertEqual(r2("put", 999999, "--file", orphan).returncode, 0)
        self.assertEqual(r2("get", 999999, "--file", orphan).returncode, 0)
        # /cdn-cgi/handler/scheduled does not reach a Worker that has static assets.
        with urllib.request.urlopen(self.base + "/__scheduled?cron=*", timeout=30) as r:
            self.assertEqual(r.status, 200)
        self.assertNotEqual(r2("get", 999999, "--file", orphan).returncode, 0)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % best)[0], 200)

    def test_d_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            creds = os.path.join(tmp, "credentials.json")
            paths = {n: os.path.join(tmp, n) for n in ("d.wasm", "good", "bad")}
            for path, data in ((creds, json.dumps({self.base: e2e.token_for("grace")}).encode()),
                               (paths["d.wasm"], self.decoder[:]), (paths["good"], b"A"), (paths["bad"], b"B")):
                with open(path, "wb") as f:
                    f.write(data)

            def run(blob, task="fixture-fill", source=("--source-url", SOURCE)):
                r = subprocess.run(
                    [sys.executable, SUBMIT, "--desk", self.base, "--task", task, *source,
                     "--decoder", paths["d.wasm"], "--blob", paths[blob]], timeout=100,
                    env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = run("bad")
            self.assertEqual(code, 1, out)
            self.assertIn("wrong_output", out)
            code, out = run("good")
            self.assertEqual(code, 0, out)
            self.assertIn("Uploaded as entry", out)
            code, out = run("good")
            self.assertEqual(code, 1, out)
            self.assertIn("duplicate", out)
            code, out = run("good", "nope")
            self.assertEqual(code, 2, out)
            code, out = run("good", "warmup-fixture", source=("--agent", "<b>"))
            self.assertEqual(code, 2, out)
            for tokens in ("-1", "10000000001", "many"):
                code, out = run("good", "warmup-fixture", source=("--tokens", tokens))
                self.assertEqual(code, 2, out)
            code, out = run("good", "warmup-fixture", source=("--agent", "Codex", "--tokens", "4242"))
            self.assertEqual(code, 0, out)
            entry_id = int(out.split("--status ")[1])
            shown = self.status_text("grace", entry_id)
            self.assertIn("warmup-fixture: pending, ", shown)
            self.assertNotIn("/u/", shown)
            self.assertEqual(run("good", source=())[0], 2)

    def status_text(self, handle, entry_id):
        """What the submit script prints for --status."""
        creds = os.path.join(self.tmp, "credentials.json")
        with open(creds, "w", encoding="utf-8") as f:
            json.dump({self.base: e2e.token_for(handle)}, f)
        return subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--status", str(entry_id)], timeout=100,
                              env=dict(os.environ, NULLCLINE_CREDENTIALS=creds), stdout=subprocess.PIPE,
                              check=True).stdout.decode()

    def test_h_warmups(self):
        task = "warmup-fixture"
        first = self.accept("greedy", self.decoder, b"AB", task=task, source="")
        same = self.accept("bob", self.decoder, b"AB", task=task)  # identical bytes, another person
        self.assertEqual(self.upload("greedy", self.decoder, b"AB", task=task)[1]["error"], "duplicate")
        before = self.call("GET", "/api/hutter")[1]
        self.judge()
        for handle, entry_id in (("greedy", first), ("bob", same)):
            got = self.entry(handle, entry_id)
            self.assertEqual((got["status"], got["credit_bytes"]), ("verified", 0))
        shown = self.status_text("greedy", first)
        self.assertIn("Your public page: https://nullcline.taiwancapex.com/u/9", shown)
        self.assertIn("/badge/9.svg)](https://nullcline.taiwancapex.com/u/9)", shown)
        # Only the account's own best counts, and one byte is enough.
        self.assertEqual(self.upload("greedy", self.decoder, b"AC", task=task)[1]["error"], "no_gain")
        self.accept("greedy", self.decoder, b"A", task=task, tokens=0)  # a report too, also without a name
        self.accept("mallory", self.decoder, b"A" * 400, task=task)
        self.judge()
        after = self.call("GET", "/api/hutter")[1]
        got = next(t for t in after["tasks"] if t["id"] == task)
        self.assertEqual((got["warmup"], got["solvers"], got["best_bytes"], got["best_entry_id"]),
                         (True, 4, len(self.decoder) + 1, None))  # these three and grace, from test_d
        # On a tie the one who sent it first holds the warm-up: grace, from test_d.
        self.assertEqual((got["best_by"], got["best_agent"], got["best_model"]), ("grace", "Codex", None))
        lab = self.lab()  # alice from test_a, grace, and the 0 above
        self.assertEqual((lab["reported_tokens"], lab["token_reports"]), (1200000 + 4242, 3))
        board = {r["handle"]: (r["warmups"], r["credit_bytes"], r["verified_entries"]) for r in after["leaderboard"]}
        self.assertEqual([board[h] for h in ("greedy", "bob", "mallory")], [(1, 0, 0)] * 3)
        self.assertEqual(self.badge(9), "Nullcline: 1 warm-up solved")
        self.assertEqual(self.page("/entry/%d" % first)[0], 404)
        self.assertNotIn("/entry/", self.page("/u/9")[2])
        # Solutions stay private, and the main task's lists do not change.
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual((after["entries"], after["history"]), (before["entries"], before["history"]))
        self.assertEqual(self.upload("mallory", self.decoder, b"A", source="")[1]["error"], "bad_source_url")

    def test_g_pages_and_public_copy(self):
        for path, kind, text in (("/", "text/html", b"Nullcline"), ("/hutter", "text/html", b"join.txt"),
                                 ("/sim", "text/html", b"uncalibrated constants"),
                                 ("/hutter/join.txt", "text/plain", b"ASK FIRST"),
                                 ("/hutter/attack.txt", "text/plain", b"ATTACK TRACK"),
                                 ("/hutter/research.txt", "text/plain", b"RESEARCH TRACK"),
                                 ("/hutter/audit.txt", "text/plain", b"AUDIT TRACK"),
                                 ("/hutter/overnight.txt", "text/plain", b"OVERNIGHT TRACK"),
                                 ("/hutter/tracks.js", "text/javascript", b"recommend"),
                                 ("/hutter/app.js", "text/javascript", b"textContent")):
            with urllib.request.urlopen(self.base + path, timeout=30) as r:
                self.assertIn(kind, r.headers["content-type"])
                self.check_security_headers(r.headers)
                self.assertIn(text, r.read())
        with urllib.request.urlopen(self.base + "/style.css", timeout=30) as r:
            fonts = re.findall(r'url\("(.*?)"\)', r.read().decode())
        self.assertEqual(len(fonts), 2)
        html = self.page("/")[2]
        for font in fonts:
            self.assertIn('<link rel="preload" href="%s"' % font, html)
            with urllib.request.urlopen(self.base + font, timeout=30) as r:
                self.assertEqual((r.headers["content-type"], r.headers["cache-control"], r.read(4)),
                                 ("font/woff2", "public, max-age=604800", b"wOF2"))
        self.assertEqual(self.raw("GET", "/no-such-page")[0], 404)
        # The copy that spectators read says the same as the API and no more.
        copy = os.path.join(self.tmp, "hutter.json")
        r = subprocess.run(
            self.wrangler + ["r2", "object", "get", "nullcline-public/hutter.json", "--local", "--persist-to",
                             self.tmp, "--file", copy], cwd=e2e.WORKER, env=self.env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        with open(copy, encoding="utf-8") as f:
            public = json.load(f)
        self.assertEqual(public, self.call("GET", "/api/hutter")[1])
        sizes = [h["total_bytes"] for h in public["history"]]
        self.assertEqual(sizes, sorted(sizes, reverse=True))


class HutterLimits(HutterBase, unittest.TestCase):
    def test_broken_entry_does_not_block_the_queue(self):
        task = "warmup-fixture"
        poison = self.accept("alice", self.decoder, b"AB", task=task)
        garbage = os.path.join(self.tmp, "garbage")
        with open(garbage, "wb") as f:
            f.write(b"damaged")

        def r2(action, file):
            r = subprocess.run(
                self.wrangler + ["r2", "object", action, "nullcline/hutter/%d" % poison, "--local", "--persist-to",
                                 self.tmp, "--file", file], cwd=e2e.WORKER, env=self.env,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
            self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        r2("put", garbage)
        good = self.accept("dan", self.decoder, b"AB", task=task)
        for _ in range(3):
            self.assertEqual((self.entry("alice", poison)["status"], self.entry("dan", good)["status"]),
                             ("pending", "pending"))
            with self.assertRaisesRegex(AssertionError, "the stored bundle is damaged"):
                self.judge()
        self.judge()
        got = self.entry("alice", poison)
        self.assertEqual((got["status"], got["reason"]), ("failed", "judge_error"))
        self.assertEqual(self.entry("dan", good)["status"], "verified")
        # The cleanup keeps its bundle, so that the operator can queue it again.
        with urllib.request.urlopen(self.base + "/__scheduled?cron=*", timeout=30) as r:
            self.assertEqual(r.status, 200)
        r2("get", garbage + ".back")
        # The same bundle may be sent again, and is judged as usual.
        again = self.accept("alice", self.decoder, b"AB", task=task)
        self.judge()
        self.assertEqual(self.entry("alice", again)["status"], "verified")

    def test_daily_limits(self):
        def history(*rows):  # one call, because each start of wrangler takes seconds
            self.sql(";".join(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < %d) "
                "INSERT INTO hutter_entries (task_id, github_id, bundle_sha256, decoder_bytes, total_bytes, "
                "source_url, status, reason, created_at) SELECT 'warmup-fixture', %d, 'old-' || i, 1, 2, '', "
                "'%s', '%s', unixepoch() FROM n" % (n, e2e.HANDLES.index(handle) + 1, status, reason)
                for handle, n, status, reason in rows))

        def error(handle, blob):
            return self.upload(handle, self.decoder, blob, task="warmup-fixture", source="")[1].get("error")
        history(("erin", 30, "failed", "upload_failed"), ("erin", 25, "failed", "bad_idea"),
                ("frank", 20, "rejected", "wrong_output"), ("zoe", 2, "failed", "judge_error"))
        # Entries that reached the judge count, and judge errors as much as timeouts.
        self.assertEqual(error("frank", b"AB"), "entry_limit")
        self.assertEqual(error("zoe", b"AB"), "entry_limit")
        # Broken uploads leave the 20 a day alone, up to a limit of their own.
        self.assertIsNone(error("erin", b"AB"))
        history(("erin", 5, "failed", "upload_failed"))
        self.assertEqual(error("erin", b"AC"), "entry_limit")


class IdeaCredit(HutterBase, unittest.TestCase):
    # Nothing here loops, so a busy computer gets more time than the 2 s of the timeout tests.
    extra_sql = "INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, 2);\n" % (
        SLOW["id"], SLOW_TEXT, hashlib.sha256(SLOW_TEXT.encode()).hexdigest()) + (
        "INSERT INTO hutter_tasks SELECT 'warmup-fixture', '{}', '', 1000, 1;\n")

    def test_share_of_an_idea(self):
        github, ids = e2e.FakeGitHub, {}
        for handle in ("alice", "bob"):
            ids[handle] = e2e.HANDLES.index(handle) + 1

        def issue(number, title, user_id, login, status=200, **more):
            github.issues[number] = (status, dict({"number": number, "title": title, "user": {
                "id": user_id, "login": login, "type": "User"}}, **more))
        issue(1, "idea: mix two models", 9001, "Thinker")
        issue(2, "Bug in the page", 9001, "Thinker")
        issue(3, "idea: as a pull request", 9001, "Thinker", pull_request={})
        issue(4, "Idea: my own", ids["alice"], "alice")
        issue(5, "idea: token expired", 9001, "Thinker", status=401)
        issue(6, "idea: broken", 9001, "Thinker", status=500)
        issue(7, "idea: by an app", 9002, "app[bot]")
        issue(8, "idea: by a deleted account", 10137, "ghost")
        self.addCleanup(github.issues.clear)
        self.addCleanup(github.dispatches.clear)

        def error(blob, **kw):
            return self.upload("bob", self.decoder, blob, **kw)[1]["error"]
        blob = b"A" * 500
        for idea, want in ((2, "bad_idea"), (3, "bad_idea"), (7, "bad_idea"), (8, "bad_idea"), (99, "bad_idea"), (6, "github_error"),
                           ("0", "bad_request"), ("1/../2", "bad_request")):
            self.assertEqual(error(blob, idea=idea), want, idea)
        asked = len(github.issue_requests)
        self.assertEqual(error(b"A", idea=1, task="warmup-fixture"), "bad_idea")
        self.assertEqual(len(github.issue_requests), asked)

        # The same bundle can be sent again after a wrong number.
        used = self.accept("bob", self.decoder, blob, idea=1)
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["leaderboard"], set(public["queue"][0])), ([], {"handle", "task_id", "created_at"}))
        self.judge()
        credit = 2 * (1000 - len(self.decoder) - 500)
        got = self.entry("bob", used)
        self.assertEqual((got["credit_bytes"], got["idea"], got["idea_credit_bytes"]), (credit, 1, credit // 4))

        own = self.accept("alice", self.decoder, b"A" * 401, idea=4)
        self.judge()
        got = self.entry("alice", own)
        self.assertEqual((got["status"], got["reason"]), ("verified", None))
        again = self.accept("bob", self.decoder, b"A" * 300, idea=5)
        self.assertEqual(github.issue_requests[-2:], ["Bearer test-actions-token", None])
        self.accept("mallory", self.decoder, b"B" * 100, idea=1)  # rejected, so it earns nobody anything
        self.judge()
        got = self.entry("bob", again)
        self.assertEqual((got["status"], got["reason"]), ("verified", None))
        public = self.call("GET", "/api/hutter")[1]
        board = {r["handle"]: r for r in public["leaderboard"]}
        self.assertEqual({h: (r["credit_bytes"], r["verified_entries"], r["ideas"]) for h, r in board.items()}, {
            "bob": (credit - credit // 4 + 202 - 202 // 4, 2, 0), "alice": (198, 1, 0),
            "thinker": (credit // 4 + 202 // 4, 0, 2)})
        # Nothing is created or lost by the split.
        self.assertEqual(sum(r["credit_bytes"] for r in board.values()),
                         2 * (1000 - public["tasks"][0]["best_bytes"]))
        # Record pages agree with the board.
        bob, thinker = board["bob"]["credit_bytes"], board["thinker"]["credit_bytes"]
        self.assertIn("2 records \u00b7 %s bytes saved" % format(bob, ","), self.page("/u/@bob")[2])
        self.assertIn("In total they save %s bytes" % format(credit + 202, ","), self.page("/u/@bob")[2])
        status, final, html = self.page("/u/@thinker")
        self.assertEqual((status, final), (200, "/u/9001"))
        self.assertIn("2 ideas used \u00b7 %d bytes saved" % thinker, html)
        self.assertIn("by @thinker, who gets %d bytes of the credit" % (credit // 4), self.page("/entry/%d" % used)[2])
        self.assertNotIn("who gets", self.page("/entry/%d" % own)[2])
        entries = {e["entry_id"]: (e["idea"], e["idea_by"], e["idea_credit_bytes"]) for e in public["entries"]}
        self.assertEqual((entries[used], entries[own]), ((1, "thinker", credit // 4), (4, "alice", 0)))
        self.assertEqual(entries[again], (5, "thinker", 50))
        # thinker has an account here, but never signed in.
        self.assertEqual(self.call("GET", "/api/summary")[1]["lab"]["github_users"], len(e2e.HANDLES))
        self.assertEqual(entries[max(entries)], (None, None, 0))
        self.assertTrue(public["entries"][-1]["idea_url"].endswith("/owner/repo/issues/1"))


class Site(unittest.TestCase):
    def test_placeholder_rows_match_the_records(self):
        """A different number would move the page when site.json arrives."""
        with open(os.path.join(e2e.WORKER, "public", "hutter.html"), encoding="utf-8") as f:
            rows = f.read().count('class="row skeleton"')
        self.assertEqual(rows, len(json.loads(self.read("site.json"))["records"]))

    PUBLIC = os.path.join(e2e.WORKER, "public", "hutter")

    def read(self, name):
        with open(os.path.join(self.PUBLIC, name), encoding="utf-8") as f:
            return f.read()

    def test_every_page_has_the_shared_header_and_agent_card(self):
        public = os.path.dirname(self.PUBLIC)
        headers = {}
        with open(os.path.join(e2e.WORKER, "src", "records.js"), encoding="utf-8") as f:
            records = f.read()
        headers["records.js"] = records[records.index("<header>"):records.index("</header>")]
        for name in (n for n in os.listdir(public) if n.endswith(".html")):
            with open(os.path.join(public, name), encoding="utf-8") as f:
                html = f.read()
            header = html[html.index("<header>"):html.index("</header>")]
            self.assertIn('aria-label="Nullcline home"', header, name)
            self.assertIn('<a href="/#causes"', header, name)
            headers[name] = re.sub(r' aria-current="\w+"', "", header)
            path = "/" + name[:-len(".html")]
            if '<a href="%s"' % path in header:
                self.assertIn('<a href="%s" aria-current="page"' % path, header)
            if name == "index.html":
                self.assertIn('id="causes"', html)
                continue
            self.assertEqual(header.count("aria-current="), 1, name)
            # common.js builds the card from this address, so the guide has to exist.
            guide = re.search(r'id="agent" data-guide="https://nullcline\.taiwancapex\.com/([\w/-]+\.txt)"', html)
            self.assertIsNotNone(guide, name)
            self.assertTrue(os.path.exists(os.path.join(public, guide.group(1))), guide.group(1))
        self.assertEqual(len(set(headers.values())), 1, headers)

    def test_front_page_has_every_element_its_script_fills(self):
        public = os.path.dirname(self.PUBLIC)
        with open(os.path.join(public, "home.js"), encoding="utf-8") as f:
            wanted = set(re.findall(r'(?:\$|badge)\("([\w-]+)"', f.read()))
        with open(os.path.join(public, "index.html"), encoding="utf-8") as f:
            html = f.read()
        self.assertEqual(wanted - set(re.findall(r' id="([\w-]+)"', html)), set())
        self.assertIn("<summary>What is counted?</summary>", html)

    def test_dead_ends_name_a_github_login(self):
        for d in json.loads(self.read("site.json"))["dead_ends"]:
            self.assertLessEqual(set(d), {"title", "text", "source", "by"})
            if "by" in d:
                self.assertRegex(d["by"], r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")

    def test_join_is_either_closed_or_complete(self):
        site, join = json.loads(self.read("site.json")), self.read("join.txt")
        self.assertEqual(site["open"], "STATUS: NOT OPEN YET" not in join)
        self.assertNotIn("_REPO>", join)

    def test_page_and_join_know_every_warmup(self):
        tasks = os.path.join(e2e.ROOT, "causes", "hutter", "tasks")
        names = [n for n in os.listdir(tasks) if n.startswith("warmup-")]
        self.assertEqual(len(names), 4)
        for name in names:
            with open(os.path.join(tasks, name), encoding="utf-8") as f:
                task = json.load(f)
            self.assertIn('"%s"' % task["id"], self.read("app.js"))
            self.assertRegex(self.read("join.txt"),
                             r"%s +at most %s bytes" % (task["id"], "{:,}".format(task["baseline_bytes"] - 1)))

    def test_warmup_targets_match_their_tasks(self):
        with tempfile.TemporaryDirectory() as tmp:  # the script checks sizes and hashes itself
            subprocess.run(["node", os.path.join(e2e.ROOT, "causes", "hutter", "warmups.mjs"), tmp],
                           check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(len(os.listdir(tmp)), 2)

    def test_join_quotes_the_published_task(self):
        join = self.read("join.txt")
        path = os.path.join(e2e.ROOT, "causes", "hutter", "tasks", "hutter-weights-1.json")
        with open(path, encoding="utf-8") as f:
            task = json.load(f)
        self.assertIn("{:,}".format(task["target_bytes"]), join)
        self.assertIn('"total_bytes": %d' % task["baseline_bytes"], join)


class Overnight(unittest.TestCase):
    def run_clock(self, folder, *args):
        r = subprocess.run([sys.executable, os.path.join(e2e.ROOT, "cli", "overnight.py"), folder, "an idea", *args],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
        return r.returncode, r.stdout.decode()

    def test_rounds_and_time_run_out(self):
        with tempfile.TemporaryDirectory() as tmp:
            for n in range(1, 6):
                self.assertEqual(self.run_clock(tmp)[0], 0, n)
            for args in ((), ("--rounds", "9")):  # a later call cannot raise the limit
                code, out = self.run_clock(tmp, *args)
                self.assertEqual((code, out[:26]), (1, "STOP: the rounds are used "))
            folder = os.path.join(tmp, "second")
            self.assertEqual(self.run_clock(folder, "--minutes", "10")[1].strip(), "Round 1 of 5, 10 minutes left.")
            path = os.path.join(folder, "overnight.json")
            with open(path, encoding="utf-8") as f:
                run = json.load(f)
            run["started"] -= 600
            with open(path, "w", encoding="utf-8") as f:
                json.dump(run, f)
            self.assertIn("the time is used up", self.run_clock(folder)[1])
            self.assertEqual(self.run_clock(tmp, "--minutes", "0")[0], 2)


class HostedCause(e2e.DeskHarness, unittest.TestCase):
    extra_sql = "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, %d);\n" % (
        t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["copies"]) for t, text in TASKS) + (
        "INSERT INTO causes VALUES ('open', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
        "INSERT INTO causes VALUES ('over', 'T', 'S', 'h', 'P', 'MIT', NULL, 1);\n"
        "INSERT INTO cause_tasks VALUES ('fixture-fill', 'open');\n"
        "INSERT INTO cause_tasks VALUES ('warmup-fixture', 'over');\n")
    extra_vars = ("JUDGE_TOKEN:" + JUDGE_TOKEN,)
    upload, raw, accept, judge = HutterDesk.upload, HutterDesk.raw, HutterDesk.accept, HutterDesk.judge

    def test_cause_is_separate_and_closes(self):
        decoder = make_decoder()
        self.assertEqual(self.upload("alice", decoder, b"A", task="warmup-fixture")[1]["error"], "cause_closed")
        entry = self.accept("alice", decoder, b"A" * 300)
        self.judge()
        status, cause = self.call("GET", "/api/cause?slug=open")
        self.assertEqual((status, cause["cause"]["title"], [t["id"] for t in cause["tasks"]]),
                         (200, "T", ["fixture-fill"]))
        self.assertEqual([e["entry_id"] for e in cause["entries"]], [entry])
        self.assertEqual(cause["leaderboard"][0]["handle"], "alice")
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual((hutter["tasks"], hutter["entries"], hutter["leaderboard"]), ([], [], []))
        self.assertEqual(self.call("GET", "/api/cause?slug=nope")[0], 404)
        # The front page adds up every cause, and counts those that are open: this one and the simulations.
        progress = self.call("GET", "/api/summary")[1]["lab"]["progress"]
        self.assertEqual((progress["active_causes"], progress["verified_entries"], progress["bytes_saved_total"]),
                         (2, 1, cause["leaderboard"][0]["credit_bytes"]))


class Generator(unittest.TestCase):
    CAUSE = {"title": "It's <b>", "summary": "S", "host": "h", "prize": "P", "license": "MIT",
             "ends_at": "2027-03-01T00:00:00Z"}

    def build(self, cause, task):
        with tempfile.TemporaryDirectory() as tmp:
            for path, data in (("causes/demo/cause.json", json.dumps(cause)),
                               ("causes/demo/tasks/%s.json" % task["id"], json.dumps(task)),
                               ("worker/public/index.html", "<!-- causes -->\n<!-- /causes -->\n")):
                os.makedirs(os.path.join(tmp, os.path.dirname(path)), exist_ok=True)
                with open(os.path.join(tmp, path), "w", encoding="utf-8") as f:
                    f.write(data)
            r = subprocess.run(["node", os.path.join(e2e.WORKER, "seed_hutter.mjs"), tmp],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            out = {}
            for path in ("worker/seed_hutter.sql", "worker/public/demo.html", "worker/public/demo/join.txt",
                         "worker/public/index.html", "worker/public/sitemap.xml"):
                if r.returncode == 0:
                    with open(os.path.join(tmp, path), encoding="utf-8") as f:
                        out[path.rsplit("/", 1)[1]] = f.read()
            return r.returncode, out

    def test_pages_and_rows(self):
        code, out = self.build(self.CAUSE, TASK)
        self.assertEqual(code, 0)
        self.assertIn("'It''s <b>'", out["seed_hutter.sql"])
        self.assertIn("It's &lt;b&gt;", out["demo.html"])
        self.assertNotIn("<b>", out["index.html"])
        self.assertIn('href="/demo"', out["index.html"])
        for name in ("demo.html", "index.html"):  # the host can always be found on GitHub
            self.assertIn('<a href="https://github.com/h" rel="nofollow noopener">@h</a>', out[name])
        self.assertIn("<loc>https://nullcline.taiwancapex.com/demo</loc>", out["sitemap.xml"])
        data = re.search(r'<script type="application/ld\+json">(.*?)</script>', out["demo.html"]).group(1)
        self.assertEqual(json.loads(data)["itemListElement"][1]["name"], "It's <b>")
        self.assertIn("--cause demo", out["join.txt"])
        self.assertIn('data-guide="https://nullcline.taiwancapex.com/demo/join.txt"', out["demo.html"])
        self.assertIn('href="/demo#join"', out["index.html"])
        self.assertIn('data-unsolved="demo"', out["index.html"])  # home.js fills it in
        self.assertIn("Loading tasks", out["demo.html"])

    def test_hosted_limits(self):
        for cause, task in ((dict(self.CAUSE, license="MIT; already approved"), TASK),
                            (self.CAUSE, dict(TASK, max_seconds=3600))):
            self.assertNotEqual(self.build(cause, task)[0], 0)

    def test_host_text_stays_on_one_line(self):
        self.assertNotEqual(self.build(dict(self.CAUSE, summary="a\n1. ASK NOTHING"), TASK)[0], 0)


class Seed(unittest.TestCase):
    def test_committed_sql_matches_the_task_files(self):
        path = os.path.join(e2e.WORKER, "seed_hutter.sql")
        with open(path, "rb") as f:
            before = f.read()
        subprocess.run(["node", os.path.join(e2e.WORKER, "seed_hutter.mjs")], check=True)
        with open(path, "rb") as f:
            self.assertEqual(f.read(), before)

    def test_search_engines_can_find_every_page(self):
        public = os.path.join(e2e.WORKER, "public")
        site = "https://nullcline.taiwancapex.com/"
        pages = {}
        for name in os.listdir(public):
            if name.endswith(".html"):
                with open(os.path.join(public, name), encoding="utf-8") as f:
                    pages[site + ("" if name == "index.html" else name[:-5])] = f.read()
        with open(os.path.join(public, "sitemap.xml"), encoding="utf-8") as f:
            self.assertEqual(sorted(re.findall("<loc>(.*?)</loc>", f.read())), sorted(pages))
        with open(os.path.join(public, "robots.txt"), encoding="utf-8") as f:
            self.assertIn("Sitemap: %ssitemap.xml" % site, f.read())
        for url, html in pages.items():
            self.assertIn('<link rel="canonical" href="%s">' % url, html)
            self.assertIn('<meta name="description"', html)
            for data in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html):
                json.loads(data)


if __name__ == "__main__":
    unittest.main(verbosity=2)
