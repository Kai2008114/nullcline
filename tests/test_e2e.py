#!/usr/bin/env python3
"""Nullcline end-to-end tests:  python tests/test_e2e.py

Starts the real Worker under `wrangler dev` with a throwaway local D1 database.
Needs Node and wrangler 4 (from PATH, otherwise fetched through npx).
"""
import ast
import base64
import concurrent.futures as cf
import hashlib
import http.server
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER = os.path.join(ROOT, "worker")
ENGINE = os.path.join(ROOT, "sim", "engine.py")
CLI = os.path.join(ROOT, "cli", "nullcline_worker.py")
sys.path[:0] = [os.path.join(ROOT, "sim"), WORKER]
import engine  # noqa: E402
import seed_tasks  # noqa: E402

MARS_OK = {"initial_pop": 2000, "radiation_mut_mult": 1.5,
           "selection_strength": 0.1, "inbreeding_depression_B": 1.0}
OCEAN_MID = {"warming_rate_c_per_century": 3.0, "ph_drop": 0.3,
             "heritability_h2": 0.3, "dispersal_rate": 0.1}
# Pinned per scenario version. A mismatch means this platform is not reproducing
# the reference bytes, or a model changed without a version bump.
GOLDEN = {
    engine.MARS: "346f6535c1216f63bf8eebacc5658d0b66ce6e5a7c1f553952d8bea5e76462d1",
    engine.OCEAN: "55673aac89dcc5695487da3785448b5adf28486cc0b3612897bbdbdf7ec2647b",
}


def mars(seed=42, **kw):
    return engine.run(engine.MARS, dict(MARS_OK, **kw), seed)


def ocean(seed=42, **kw):
    return engine.run(engine.OCEAN, dict(OCEAN_MID, **kw), seed)


class Test1Determinism(unittest.TestCase):
    def test_separate_processes_are_byte_identical(self):
        for scenario, params in ((engine.MARS, MARS_OK), (engine.OCEAN, OCEAN_MID)):
            cmd = [sys.executable, ENGINE, "--scenario", scenario,
                   "--params", json.dumps(params), "--seed", "42"]
            outs = [subprocess.run(cmd, stdout=subprocess.PIPE, check=True,
                                   env=dict(os.environ, PYTHONHASHSEED=h)).stdout
                    for h in ("1", "2")]
            self.assertEqual(outs[0], outs[1])
            doc = json.loads(outs[0])
            claimed = doc.pop("state_hash")
            text = json.dumps(doc, sort_keys=True, separators=(",", ":"))
            self.assertEqual(claimed, hashlib.sha256(text.encode()).hexdigest())
            self.assertEqual(claimed, GOLDEN[scenario])

    def test_seed_and_params_change_the_hash(self):
        base = mars()["state_hash"]
        self.assertNotEqual(base, mars(seed=43)["state_hash"])
        self.assertNotEqual(base, mars(radiation_mut_mult=1.6)["state_hash"])

    def test_equivalent_number_spellings_hash_the_same(self):
        self.assertEqual(ocean()["state_hash"],
                         ocean(warming_rate_c_per_century=3)["state_hash"])
        self.assertEqual(mars()["state_hash"], mars(initial_pop=2000.0)["state_hash"])

    def test_engine_avoids_platform_dependent_math(self):
        with open(ENGINE, encoding="utf-8") as f:
            tree = ast.parse(f.read())
        exact = {"sqrt", "floor", "frexp", "ldexp", "isfinite"}
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute) and getattr(node.value, "id", "") == "math":
                self.assertIn(node.attr, exact)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                self.assertNotIn(node.func.id, {"sum", "pow", "hash"})
            if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow):
                self.assertIsInstance(node.left.value, int)
            if isinstance(node, ast.Import):
                self.assertNotIn("random", [a.name for a in node.names])

    def test_every_scenario_is_pinned_and_versioned(self):
        self.assertEqual(sorted(GOLDEN), sorted(engine.SCENARIO_VERSIONS))
        self.assertEqual(sorted(engine.SCENARIO_VERSIONS), sorted(engine.SIMULATORS))
        for scenario, params in ((engine.MARS, MARS_OK), (engine.OCEAN, OCEAN_MID)):
            self.assertEqual(engine.run(scenario, params, 42)["engine_version"],
                             engine.SCENARIO_VERSIONS[scenario])
        with self.assertRaises(ValueError):
            engine.scenario_version("nope")

    def test_invalid_input_is_rejected(self):
        for bad in ({"initial_pop": 49}, {"initial_pop": 60.5}, {"extra": 1},
                    {"generations": 100}, {"radiation_mut_mult": float("nan")},
                    {"selection_strength": True}):
            with self.assertRaises(ValueError, msg=str(bad)):
                mars(**bad)


class Test2Plausibility(unittest.TestCase):
    """Direction-of-effect checks over many seeds, one factor at a time."""

    @staticmethod
    def extinct_gens(**kw):
        return [mars(seed=s, **kw)["extinction_gen"] or 501 for s in range(12)]

    def test_small_inbred_populations_go_extinct(self):
        worst = self.extinct_gens(initial_pop=50, inbreeding_depression_B=5.0)
        small_only = self.extinct_gens(initial_pop=50, inbreeding_depression_B=0.5)
        large = self.extinct_gens(initial_pop=2000, inbreeding_depression_B=5.0)
        self.assertTrue(all(g <= 500 for g in worst))
        self.assertTrue(all(g == 501 for g in large))
        # Same seeds: stronger depression alone brings extinction forward.
        self.assertLess(sorted(worst)[6], sorted(small_only)[6] / 2)

    def test_radiation_shortens_survival(self):
        kw = dict(initial_pop=200, inbreeding_depression_B=2.5)
        low = self.extinct_gens(radiation_mut_mult=1.0, **kw)
        high = self.extinct_gens(radiation_mut_mult=10.0, **kw)
        self.assertLess(sorted(high)[6], sorted(low)[6])

    def test_inbreeding_accumulates_faster_when_small(self):
        self.assertGreater(mars(initial_pop=300)["final_F"], 2 * mars(initial_pop=3000)["final_F"])

    def test_traits_evolve_towards_the_low_gravity_optimum(self):
        traits = mars()["final_traits"]
        self.assertGreater(traits["bone_density_index"], 1.1)
        self.assertGreater(traits["cardio_orthostatic_index"], 1.05)

    def test_fast_warming_with_low_heritability_collapses(self):
        for seed in range(4):
            bad = ocean(seed, warming_rate_c_per_century=6.0, heritability_h2=0.1)
            slow = ocean(seed, warming_rate_c_per_century=1.0, heritability_h2=0.1)
            evolvable = ocean(seed, warming_rate_c_per_century=6.0, heritability_h2=0.6)
            self.assertTrue(bad["collapsed_guilds"])
            self.assertEqual(slow["collapsed_guilds"], [])
            self.assertLess(bad["tipping_gen"], evolvable["tipping_gen"] or 2001)
            self.assertLess(len(evolvable["collapsed_guilds"]), len(bad["collapsed_guilds"]))
            self.assertGreater(bad["final_t_opt_lag"]["calcifier_base"],
                               evolvable["final_t_opt_lag"]["calcifier_base"])

    def test_acidification_hurts_the_calcifier(self):
        self.assertLess(ocean(ph_drop=0.6)["final_biomass"]["calcifier_base"],
                        ocean(ph_drop=0.1)["final_biomass"]["calcifier_base"])


def challenge(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")


class FakeGitHub(http.server.BaseHTTPRequestHandler):
    """Just enough of GitHub's device flow; `approved` maps device code -> user."""

    # workerd reuses connections, which HTTP/1.0 would close under it.
    protocol_version = "HTTP/1.1"
    issued = 0
    approved = {}
    web_codes = {}  # code -> (redirect_uri, code_challenge, user)
    errors = {}
    seen = []
    dispatches = []  # requests to start the judge
    dispatch_status = 204
    issues = {}  # number -> (status, issue)
    issue_requests = []

    def reply(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        cls = FakeGitHub
        raw = self.rfile.read(int(self.headers["content-length"])).decode()
        if self.path.endswith("/dispatches"):
            cls.dispatches.append((self.path, self.headers.get("authorization"), json.loads(raw)))
            self.send_response(cls.dispatch_status)
            if cls.dispatch_status != 204:
                self.send_header("content-length", "0")
            return self.end_headers()
        form = dict(urllib.parse.parse_qsl(raw))
        cls.seen.append((self.path, form))
        if form.get("client_id") != "test-client":
            return self.reply({"error": "incorrect_client_credentials"})
        if self.path == "/login/device/code":
            cls.issued += 1
            return self.reply({"device_code": "dev%d" % cls.issued, "user_code": "ABCD-%04d" % cls.issued,
                               "verification_uri": "https://github.com/login/device",
                               "expires_in": 900, "interval": 1})
        if "device_code" not in form:  # the web flow
            user = cls.web_codes.pop(form["code"], None) if form.get("client_secret") == "test-secret" else None
            if not user or form["redirect_uri"] != user[0] or challenge(form["code_verifier"]) != user[1]:
                return self.reply({"error": "bad_verification_code"})
            cls.approved["web" + form["code"]] = user[2]
            return self.reply({"access_token": "gho_web" + form["code"], "token_type": "bearer", "scope": ""})
        code = form["device_code"]
        if code in cls.errors:
            return self.reply({"error": cls.errors[code], "interval": 7})
        if code not in cls.approved:
            return self.reply({"error": "authorization_pending"})
        return self.reply({"access_token": "gho_" + code, "token_type": "bearer", "scope": ""})

    def do_GET(self):
        prefix = "/repos/owner/repo/issues/"
        if self.path.startswith(prefix):
            FakeGitHub.issue_requests.append(self.headers.get("authorization"))
            status, issue = FakeGitHub.issues.get(int(self.path[len(prefix):]), (404, {}))
            if status == 401 and not self.headers.get("authorization"):
                status = 200  # an expired token; anyone can read a public issue
            return self.reply(issue, status)
        code = self.headers.get("authorization", "").replace("Bearer gho_", "")
        if self.path != "/user" or code not in FakeGitHub.approved or not self.headers.get("user-agent"):
            return self.reply({"message": "Bad credentials"}, 401)
        user_id, login = FakeGitHub.approved[code]
        return self.reply({"id": user_id, "login": login, "name": "Private Name",
                           "email": "private@example.com"})

    def log_message(self, *args):
        pass


HANDLES = ("alice", "bob", "mallory", "carol", "dan", "erin", "frank", "grace", "greedy", "zoe")


def token_for(handle):
    return hashlib.sha256(("test-token-" + handle).encode()).hexdigest()


class DeskHarness:
    """Runs the Worker under `wrangler dev`; also used by tests/test_hutter_desk.py."""

    TASK = "test-consensus"  # created_at = 0, so it is dispatched first
    extra_sql = ""
    extra_vars = ()
    client_secret = "test-secret"

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="nullcline-test-")
        cls.proc = cls.github = None
        cls.addClassCleanup(cls._cleanup)
        exe = shutil.which("wrangler")
        cls.wrangler = [exe] if exe else [shutil.which("npx") or "npx", "--yes", "wrangler@4"]
        cls.env = dict(os.environ, CI="1", WRANGLER_SEND_METRICS="false")

        with open(os.path.join(WORKER, "schema.sql"), encoding="utf-8") as f:
            sql = f.read()
        sql += seed_tasks.to_sql(seed_tasks.build_tasks())
        params = engine.canonical_json(engine.normalize_params(engine.MARS, MARS_OK))
        leases_sql = ("INSERT INTO tasks (id, kind, scenario_id, params_json, seed, engine_version, created_at)"
                " VALUES ('%s', 'compute', '%s', '%s', 42, '%s', 0);\n"
                "INSERT INTO leases VALUES ('expired-lease', '%s', 6, 1, 0);\n"
                "INSERT INTO leases VALUES ('day-old-lease', 'ocean-plus4c-0100', 6, 4102444800, 0);\n"
                % (cls.TASK, engine.MARS, params, engine.scenario_version(engine.MARS), cls.TASK))
        for i, h in enumerate(HANDLES, 1):
            digest = hashlib.sha256(token_for(h).encode()).hexdigest()
            sql += ("INSERT INTO accounts VALUES (%d, '%s', 0);\n"
                    "INSERT INTO sessions VALUES ('%s', %d, 4102444800, 0);\n" % (i, h, digest, i))
        sql += leases_sql  # after the accounts they refer to
        expired = hashlib.sha256(token_for("expired").encode()).hexdigest()
        sql += "INSERT INTO sessions VALUES ('%s', 1, 1, 0);\n" % expired
        sql += cls.extra_sql
        sql_file = os.path.join(cls.tmp, "init.sql")
        with open(sql_file, "w", encoding="ascii") as f:
            f.write(sql)
        r = subprocess.run(
            cls.wrangler + ["d1", "execute", "nullcline", "--local", "--yes",
                            "--persist-to", cls.tmp, "--file", sql_file],
            cwd=WORKER, env=cls.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=180)
        if r.returncode:
            raise RuntimeError("d1 init failed:\n" + r.stdout.decode("utf-8", "replace"))

        cls.github = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        cls.github.handle_error = lambda *a: None  # resets when workerd is stopped
        threading.Thread(target=cls.github.serve_forever, daemon=True).start()
        github_url = "http://127.0.0.1:%d" % cls.github.server_port

        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        cls.base = "http://127.0.0.1:%d" % port
        cls.log = os.path.join(cls.tmp, "wrangler.log")
        with open(cls.log, "wb") as log:
            cls.proc = subprocess.Popen(
                cls.wrangler + ["dev", "--local", "--test-scheduled", "--ip", "127.0.0.1", "--port", str(port),
                                "--persist-to", cls.tmp, "--var", "GITHUB_CLIENT_ID:test-client",
                                "GITHUB_CLIENT_SECRET:" + cls.client_secret, "SIGN_IN_PAGE:" + cls.base + "/world",
                                "PUBLIC_CACHE_SECONDS:0",
                                "GITHUB_WEB_URL:" + github_url, "GITHUB_API_URL:" + github_url,
                                *cls.extra_vars],
                cwd=WORKER, env=cls.env, stdin=subprocess.DEVNULL, stdout=log,
                stderr=subprocess.STDOUT, start_new_session=os.name != "nt")
        deadline = time.time() + 120
        while time.time() < deadline and cls.proc.poll() is None:
            try:
                if cls.call("GET", "/api/summary")[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(0.5)
        with open(cls.log, encoding="utf-8", errors="replace") as f:
            raise RuntimeError("wrangler dev did not start:\n" + f.read())

    @classmethod
    def _cleanup(cls):
        if cls.proc and cls.proc.poll() is None:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(cls.proc.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                os.killpg(cls.proc.pid, signal.SIGKILL)
            cls.proc.wait(timeout=30)
        if cls.github:
            cls.github.shutdown()
            cls.github.server_close()
        for _ in range(20):  # Windows releases the database file with a delay
            shutil.rmtree(cls.tmp, ignore_errors=True)
            if not os.path.exists(cls.tmp):
                break
            time.sleep(0.25)

    @classmethod
    def call(cls, method, path, body=None, token=None, ip=None):
        data = json.dumps(body).encode() if body is not None else (b"" if method == "POST" else None)
        headers = {"authorization": "Bearer " + token} if token else {}
        if ip:  # the sign-in limit counts per address
            headers["cf-connecting-ip"] = ip
        req = urllib.request.Request(cls.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.load(e)


class Test3Desk(DeskHarness, unittest.TestCase):
    def lease(self, handle, kind="compute"):
        status, r = self.call("GET", "/desk/next?handle=%s&kind=%s" % (handle, kind),
                              token=token_for(handle.lower()))
        self.assertEqual(status, 200, r)
        return r["task"], r["lease"]["lease_id"]

    def submit(self, handle, lease_id, text, digest=None, dois=()):
        return self.call("POST", "/desk/submit", {
            "lease_id": lease_id, "handle": handle, "result_json": text,
            "state_hash": digest or hashlib.sha256(text.encode()).hexdigest(),
            "doi_citations": list(dois)}, token=token_for(handle))

    def page(self, path):
        try:
            with urllib.request.urlopen(self.base + path, timeout=30) as r:
                return r.read().decode()
        except urllib.error.HTTPError as e:
            with e:
                self.assertEqual(e.code, 404)

    def lab(self):
        return self.call("GET", "/api/summary")[1]["lab"]

    def board(self):
        return {r["handle"]: r for r in self.call("GET", "/api/summary")[1]["leaderboard"]}

    def test_feedback_is_stored_and_limited(self):
        def send(body, **headers):
            req = urllib.request.Request(self.base + "/desk/feedback", data=json.dumps(body).encode(), method="POST",
                                         headers={k.replace("_", "-"): v for k, v in headers.items()})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    return r.status, json.load(r)
            except urllib.error.HTTPError as e:
                with e:
                    return e.code, json.load(e)["error"]
        good = {"page": "/old-blue", "message": " It's <b>unclear</b>\u001b[2J\r\nhere "}
        self.assertEqual(send(good, sec_fetch_site="cross-site"), (403, "wrong_site"))
        self.assertEqual(send(good, sec_fetch_site="same-origin"), (201, {"ok": True}))
        for body, error in (({"page": "https://x.example/", "message": "a"}, "bad_page"), ({"page": "/", "message": " \n"}, "bad_message"),
                            ({"page": "/", "message": ["a"]}, "bad_message"), ({"page": "/", "message": "a" * 1001}, "bad_message")):
            self.assertEqual(send(body), (400, error))

        def sql(text):
            r = subprocess.run(self.wrangler + ["d1", "execute", "nullcline", "--local", "--yes", "--json", "--persist-to", self.tmp,
                                                "--command", text], cwd=WORKER, env=self.env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=100)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            return json.loads(r.stdout)[0]["results"]
        self.assertEqual(sql("SELECT page, message FROM feedback"), [{"page": "/old-blue", "message": "It's <b>unclear</b> [2J\nhere"}])
        sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 199) "
            "INSERT INTO feedback (page, message, created_at) SELECT '/', 'x', unixepoch() FROM n")
        self.assertEqual(send(good), (429, "feedback_full"))
        # The answer "Yes" has a count of its own, so taps cannot use up the room for written messages.
        self.assertEqual(send({"page": "/", "message": "Clear"}), (201, {"ok": True}))

    # unittest runs methods alphabetically; these steps build on each other.

    def test_a_consensus_defeats_forged_results(self):
        good = mars()
        true_hash = good.pop("state_hash")
        good_text = engine.canonical_json(good)

        task, alice = self.lease("alice")
        self.assertEqual(task["id"], self.TASK)
        self.assertEqual(engine.run(task["scenario_id"], task["params"], task["seed"])["state_hash"],
                         true_hash)
        status, r = self.submit("alice", alice, good_text, true_hash)
        self.assertEqual((status, r["consensus"]), (200, "pending"))
        # The same person cannot vote twice, whatever the capitalisation.
        self.assertNotEqual(self.lease("ALICE")[0]["id"], self.TASK)

        task, mallory = self.lease("mallory")
        self.assertEqual(task["id"], self.TASK)
        # A hash that does not match its own payload is refused outright.
        status, r = self.submit("mallory", mallory, good_text, "f" * 64)
        self.assertEqual((status, r["error"]), (422, "hash_mismatch"))
        wrong_task = engine.canonical_json(dict(good, seed=7))
        self.assertEqual(self.submit("mallory", mallory, wrong_task)[1]["error"], "wrong_task")
        self.assertEqual(self.submit("bob", mallory, good_text)[1]["error"], "wrong_handle")
        # Knowing a lease id and claiming its handle is not enough either.
        stolen = {"lease_id": mallory, "handle": "mallory", "state_hash": true_hash,
                  "result_json": good_text}
        self.assertEqual(self.call("POST", "/desk/submit", stolen, token_for("bob"))[0], 403)
        self.assertEqual(self.call("POST", "/desk/submit", stolen)[0], 401)
        self.assertEqual(self.call("POST", "/desk/beat?lease=" + mallory, token=token_for("bob"))[0], 410)
        # A self-consistent forgery is stored, but does not reach consensus.
        forged = engine.canonical_json(dict(good, final_pop=good["final_pop"] + 1))
        status, r = self.submit("mallory", mallory, forged)
        self.assertEqual((status, r["consensus"], r["agreeing"]), (200, "disputed", 1))

        summary = self.call("GET", "/api/summary")[1]
        self.assertEqual(summary["totals"]["verified"], 0)
        self.assertEqual(summary["leaderboard"], [])
        self.assertNotIn(true_hash, json.dumps(summary))  # open results stay secret
        waiting = {p["scenario_id"]: p["waiting"] for p in summary["progress"]}
        self.assertEqual(waiting, {engine.MARS: 1, engine.OCEAN: 0})  # cells, not results
        self.assertEqual(summary["lab"], {
            "github_users": len(HANDLES), "active_contributors": 0, "total_sessions": 0,
            "active_sessions": len(HANDLES), "reported_tokens": None, "token_reports": 0,
            "tokens_source": "self-reported", "progress": {
                "active_causes": 1, "verified_entries": 0, "verified_sim_cells": 0, "total_sim_cells": 201,
                "bytes_saved_total": 0, "multiplications_saved_total": 0, "metres_saved_total": 0, "verified_24h": 0, "waiting_queue": 1}})
        phase_map = self.call("GET", "/api/phase-map?scenario=" + engine.MARS)[1]
        self.assertEqual(phase_map["points"], [])
        self.assertEqual(phase_map["waiting"], [{"task_id": self.TASK, "results": 2}])
        self.assertIsNone(self.call("GET", "/desk/next?kind=evidence", token=token_for("zoe"))[1]["task"])

        task, bob = self.lease("bob")
        self.assertEqual(task["id"], self.TASK)
        status, r = self.submit("bob", bob, good_text, true_hash)
        self.assertEqual((status, r["consensus"], r["agreeing"]), (200, "verified", 2))
        self.assertEqual(r["discovered_by"], "alice")
        self.assertEqual(r["evidence_task_id"], "evidence-" + self.TASK)
        self.assertEqual(self.submit("bob", bob, good_text)[0], 410)  # lease is spent

        board = self.board()
        self.assertEqual(set(board), {"alice", "bob"})
        self.assertEqual((board["alice"]["points"], board["alice"]["discoveries"]), (35, 1))
        self.assertEqual((board["bob"]["points"], board["bob"]["discoveries"]), (10, 0))
        phase_map = self.call("GET", "/api/phase-map?scenario=" + engine.MARS)[1]
        points = phase_map["points"]
        self.assertEqual(phase_map["waiting"], [])
        self.assertEqual([(p["task_id"], p["phase_label"], p["state_hash"]) for p in points],
                         [(self.TASK, "adapted_stable", true_hash)])
        feed = self.call("GET", "/api/summary")[1]["live_feed"]
        self.assertEqual([(f["handle"], f["matched"]) for f in feed],
                         [("bob", True), ("mallory", False), ("alice", True)])
        # Runs are shown as computing, and a result that did not agree earns no page.
        html = self.page("/u/1")
        self.assertIn("Nullcline: 1 verified run<", html)
        self.assertIn("not forecasts", html)
        self.assertNotIn("Algorithmic", html)
        self.assertIsNone(self.page("/u/3"))

    def test_b_evidence_task_flow(self):
        for i, handle in enumerate(("carol", "dan")):
            task, lease_id = self.lease(handle, "evidence")
            self.assertEqual(task["id"], "evidence-" + self.TASK)
            self.assertEqual(task["params"]["source_task_id"], self.TASK)
            text = json.dumps({"task_id": task["id"], "verdict": "supported"}, separators=(",", ":"))
            self.assertEqual(self.submit(handle, lease_id, text)[1]["error"], "bad_doi")
            status, r = self.submit(handle, lease_id, text, dois=["10.1000/example.%d" % i])
            self.assertEqual((status, r["consensus"]), (200, ["pending", "verified"][i]))
        self.assertEqual(self.board()["dan"]["verified_evidence_tasks"], 1)
        self.assertEqual(self.board()["dan"]["points"], 15)
        # The cell of test_a, by alice and bob. No machine checks an evidence verdict, so it is not counted.
        lab = self.lab()
        self.assertEqual([lab["progress"][k] for k in ("verified_sim_cells", "verified_24h", "waiting_queue")], [1, 1, 0])
        self.assertEqual(lab["active_contributors"], 2)

    def test_d_lease_rules(self):
        with cf.ThreadPoolExecutor(8) as pool:
            replies = list(pool.map(lambda _: self.call("GET", "/desk/next", token=token_for("greedy")), range(8)))
        ok = [r for s, r in replies if s == 200]
        self.assertEqual(sorted(s for s, _ in replies), [200] * 3 + [429] * 5)
        self.assertEqual(len({r["task"]["id"] for r in ok}), 3)
        status, r = self.call("POST", "/desk/beat?lease=" + ok[0]["lease"]["lease_id"],
                              token=token_for("greedy"))
        self.assertEqual(status, 200)
        self.assertAlmostEqual(r["lease"]["expires_at"], time.time() + 1200, delta=30)
        for path in ("/desk/beat?lease=expired-lease", "/desk/beat?lease=nope",
                     "/desk/beat?lease=day-old-lease"):
            self.assertEqual(self.call("POST", path, token=token_for("erin"))[0], 410)
        self.assertEqual(self.submit("erin", "expired-lease", "{}")[0], 410)

    def test_e_bad_requests(self):
        for method, path, body, want in (
                ("GET", "/desk/next?handle=alice", None, 403),
                ("GET", "/desk/next?kind=other", None, 400),
                ("POST", "/desk/next?handle=zoe", None, 405),
                ("POST", "/desk/submit", [1], 400),
                ("POST", "/desk/submit", {"handle": "zoe", "state_hash": "x"}, 400),
                ("POST", "/desk/submit", {"handle": "z" * 140000}, 413),
                ("GET", "/api/phase-map?scenario=toString", None, 400),
                ("GET", "/toString", None, 404)):
            self.assertEqual(self.call(method, path, body, token_for("zoe"))[0], want,
                             (method, path))
        for token in (None, "0" * 64, "x", token_for("expired")):
            for method, path in (("GET", "/desk/next"), ("POST", "/desk/beat?lease=x"),
                                 ("POST", "/desk/submit"), ("GET", "/auth/me"), ("POST", "/auth/logout")):
                self.assertEqual(self.call(method, path, token=token)[0], 401, (path, token))

    def test_c_contributor_cli(self):
        creds = os.path.join(self.tmp, "creds.json")
        # On a fast machine a simulation ends before the first heartbeat is due.
        slow = os.path.join(self.tmp, "slow_engine.py")
        with open(slow, "w", encoding="utf-8") as f:
            f.write("import sys, time\nsys.path.insert(0, %r)\nfrom engine import *\nimport engine\n\n\n"
                    "def run(*args):\n    time.sleep(0.25)\n    return engine.run(*args)\n"
                    % os.path.dirname(ENGINE))

        def cli(handle):
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: token_for(handle.lstrip("@").lower())}, f)
            r = subprocess.run([sys.executable, CLI, "--desk", self.base, "--handle", handle,
                                "--max-tasks", "3", "--beat-seconds", "0.005", "--engine", slow],
                               env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
            out = r.stdout.decode()
            self.assertEqual(r.returncode, 0, out)
            self.assertIn("Finished: 3 task(s) submitted.", out)
            return out

        before = self.call("GET", "/api/summary")[1]["totals"]["verified"]
        first, second = cli("frank"), cli("@Grace")
        # @alice still holds a lease on the first grid task, so the desk does not
        # offer it to a third handle: grace completes frank's other two tasks.
        self.assertEqual(first.count("PENDING"), 3, first)
        self.assertEqual((second.count("VERIFIED"), second.count("PENDING")), (2, 1), second)
        for out in (first, second):
            self.assertIn("heartbeat: lease renewed", out)
        self.assertEqual(self.call("GET", "/api/summary")[1]["totals"]["verified"], before + 2)
        self.assertEqual(self.board()["grace"]["verified_compute_tasks"], 2)


    def device_login(self, user_id, login):
        code = self.call("POST", "/auth/device")[1]["device_code"]
        FakeGitHub.approved[code] = (user_id, login)
        status, r = self.call("POST", "/auth/token", {"device_code": code})
        self.assertEqual((status, r["status"]), (200, "ok"), r)
        return r

    def test_f_github_sign_in(self):
        status, d = self.call("POST", "/auth/device")
        self.assertEqual((status, d["user_code"][:5]), (200, "ABCD-"))
        poll = {"device_code": d["device_code"]}
        self.assertEqual(self.call("POST", "/auth/token", poll), (200, {"status": "pending"}))
        for error, want in (("slow_down", (200, None)), ("access_denied", (403, "access_denied")),
                            ("expired_token", (410, "device_code_expired")),
                            ("device_flow_disabled", (502, "github_error"))):
            FakeGitHub.errors[d["device_code"]] = error
            status, r = self.call("POST", "/auth/token", poll)
            self.assertEqual((status, r.get("error")), want)
            if error == "slow_down":
                self.assertEqual(r["interval"], 7)
        for form in (f for _, f in FakeGitHub.seen):
            self.assertNotIn("scope", form)

        before = self.lab()
        r = self.device_login(5001, "NewUser")
        self.assertEqual(set(r), {"status", "token", "handle", "expires_at"})
        self.assertEqual(r["handle"], "newuser")
        self.assertNotIn("gho_", json.dumps(r))
        self.assertEqual(self.call("GET", "/auth/me", token=r["token"])[1]["handle"], "newuser")
        other = self.device_login(5001, "NewUser")["token"]
        self.assertEqual(self.call("POST", "/auth/logout", token=other)[0], 200)
        for token in (other, r["token"]):  # logout ends every session
            self.assertEqual(self.call("GET", "/auth/me", token=token)[0], 401)
        # One user with two sign-ins. Ended sessions stay in the total.
        after = self.lab()
        self.assertEqual([after[k] - before[k] for k in ("github_users", "total_sessions", "active_sessions")], [1, 2, 0])

    def test_fb_sign_in_by_redirect(self):
        status, r = self.call("GET", "/auth/web")
        address = urllib.parse.urlsplit(r["url"])
        query = dict(urllib.parse.parse_qsl(address.query))
        self.assertEqual((status, address.path), (200, "/login/oauth/authorize"))
        self.assertEqual(query, {"client_id": "test-client", "redirect_uri": self.base + "/world", "prompt": "select_account"})
        self.assertNotIn("test-secret", json.dumps(r))
        verifier, back = "v" * 43, query["redirect_uri"]

        def token(code, verifier=verifier):
            return self.call("POST", "/auth/web/token", {"code": code, "verifier": verifier}, ip="192.0.2.7")

        before = self.lab()
        FakeGitHub.web_codes["one"] = (back, challenge(verifier), (5010, "WebUser"))
        status, r = token("one")
        self.assertEqual((status, r["status"], r["handle"], set(r)), (200, "ok", "webuser", {"status", "token", "handle", "expires_at"}))
        self.assertEqual(self.call("GET", "/auth/me", token=r["token"])[1]["handle"], "webuser")
        # The same account as with a code.
        self.device_login(5010, "WebUser")
        after = self.lab()
        self.assertEqual([after[k] - before[k] for k in ("github_users", "total_sessions")], [1, 2])

        self.assertEqual((token("one")[0], token("one")[1]["error"]), (410, "code_expired"))  # works once
        FakeGitHub.web_codes["two"] = (back, challenge("w" * 43), (5011, "Other"))
        self.assertEqual(token("two")[1]["error"], "code_expired")  # issued to another browser
        for code, check in (("", verifier), ("a b", verifier), (None, verifier), ("x" * 201, verifier),
                            ("one", "short"), ("one", None), ("one", "v" * 129), ("one", "v" * 42 + "=")):
            self.assertEqual(token(code, check)[1]["error"], "bad_code", (code, check))
        self.assertEqual(self.call("POST", "/auth/web")[0], 405)

    def test_g_renames_keep_one_identity(self):
        # alice (id 1) renames to alice-new, then a stranger registers "alice".
        renamed = self.device_login(1, "Alice-New")
        stranger = self.device_login(5002, "alice")
        board = self.board()
        self.assertNotIn("alice", board)
        self.assertEqual(board["alice-new"]["discoveries"], 1)
        self.assertEqual(self.call("GET", "/auth/me", token=stranger["token"])[1]["handle"], "alice")
        # Old sessions follow the account, not the name.
        self.assertEqual(self.call("GET", "/auth/me", token=token_for("alice"))[1]["handle"], "alice-new")
        self.assertEqual(renamed["handle"], "alice-new")
        # The other order: bob's name is taken before bob signs in again.
        self.device_login(5003, "bob")
        self.assertIn("renamed:2", self.board())
        self.assertIn("<h1>GitHub user 2</h1>", self.page("/u/2"))
        self.assertIsNone(self.page("/u/bob"))  # the new owner of the name has no accepted work
        self.assertIn("<h1>@alice-new</h1>", self.page("/u/1"))
        self.device_login(2, "bobby")
        board = self.board()
        self.assertEqual(board["bobby"]["points"], 10)
        self.assertFalse({"bob", "renamed:2"} & set(board))

        # Renaming after a vote does not buy a second vote on the same task.
        me = self.device_login(5005, "voter")["token"]
        r = self.call("GET", "/desk/next", token=me)[1]
        res = engine.run(r["task"]["scenario_id"], r["task"]["params"], r["task"]["seed"])
        digest = res.pop("state_hash")
        reply = self.call("POST", "/desk/submit", {
            "lease_id": r["lease"]["lease_id"], "state_hash": digest,
            "result_json": engine.canonical_json(res)}, me)[1]
        self.assertEqual(reply["consensus"], "pending")
        me = self.device_login(5005, "voter-two")["token"]
        for _ in range(3):
            again = self.call("GET", "/desk/next", token=me)[1]
            self.assertNotEqual(again["task"]["id"], r["task"]["id"])

    def test_h_cli_sign_in(self):
        creds = os.path.join(self.tmp, "fresh", "creds.json")
        env = dict(os.environ, NULLCLINE_CREDENTIALS=creds)
        cmd = [sys.executable, CLI, "--desk", self.base, "--max-tasks", "1"]
        FakeGitHub.approved["dev%d" % (FakeGitHub.issued + 1)] = (5004, "Heidi")
        for extra, code, text in (
                (["--handle", "heidi"], 0, "enter the code ABCD-"),
                (["--handle", "ivan"], 1, "Signed in as @heidi, not @ivan"),
                (["--logout"], 0, "Signed out"),
                (["--logout"], 0, "Not signed in")):
            r = subprocess.run(cmd + extra, env=env, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, timeout=60)
            out = r.stdout.decode()
            self.assertEqual(r.returncode, code, out)
            self.assertIn(text, out)
        r = subprocess.run([sys.executable, CLI, "--desk", "http://example.com"],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        self.assertIn(b"refusing to send credentials", r.stdout)

    def test_i_login_rate_limit(self):  # last: uses up this address's allowance
        # The local limiter starts again at every full minute, so one may pass in between. Of 61 calls,
        # at least 31 then fall on one side of it, one more than the 30 that are allowed.
        statuses = [self.call("POST", "/auth/token", {"device_code": "!"})[0] for _ in range(61)]
        self.assertIn(429, statuses)
        self.assertEqual(self.call("GET", "/api/summary")[0], 200)  # separate budget


class Test5CliHardening(unittest.TestCase):
    def test_untrusted_desk_output(self):
        sys.path.insert(0, os.path.join(ROOT, "cli"))
        import nullcline_worker as cli
        self.assertEqual(cli.printable({"a": ["\x1b[2Jok\x07", 1, None]}), {"a": ["[2Jok", 1, None]})

        class EvilDesk:
            base, token = "https://desk.example", None

            def call(self, *args, **kw):
                return {"verification_uri": "https://github.example/login/device",
                        "user_code": "A", "device_code": "d", "interval": 1, "expires_in": 9}

        with self.assertRaises(SystemExit):
            cli.sign_in(EvilDesk())


class Test4Seed(unittest.TestCase):
    def test_schema_can_be_loaded_again(self):
        """Every deploy loads it: the session count starts from the rows that exist, once."""
        with open(os.path.join(WORKER, "schema.sql"), encoding="utf-8") as f:
            schema = f.read()
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript(schema)
        db.executescript("DROP TABLE lab_counters; INSERT INTO accounts VALUES (1, 'a', 0);"
                         "INSERT INTO sessions VALUES ('x', 1, 9, 0), ('y', 1, 9, 0);")
        for change in ("", "UPDATE lab_counters SET value = 7; DELETE FROM sessions;"):
            db.executescript(change + schema)
            self.assertEqual(db.execute("SELECT value FROM lab_counters WHERE key = 'total_sessions'").fetchall(),
                             [(7 if change else 2,)])

    def test_grid_matches_committed_sql(self):
        tasks = seed_tasks.build_tasks()
        self.assertEqual(len({engine.canonical_json([t["scenario_id"], t["params"]]) for t in tasks}), 200)
        self.assertEqual([sum(t["scenario_id"] == s for t in tasks) for s in seed_tasks.GRIDS], [100, 100])
        with open(os.path.join(WORKER, "seed.sql"), encoding="ascii") as f:
            self.assertEqual(f.read(), seed_tasks.to_sql(tasks))
        with open(seed_tasks.PAGE, encoding="ascii") as f:
            self.assertEqual(f.read(), seed_tasks.to_page(tasks))


if __name__ == "__main__":
    unittest.main(verbosity=2)
