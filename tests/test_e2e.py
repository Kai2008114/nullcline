#!/usr/bin/env python3
"""OpenEvo end-to-end tests:  python tests/test_e2e.py

Starts the real Worker under `wrangler dev` with a throwaway local D1 database.
Needs Node and wrangler 4 (from PATH, otherwise fetched through npx).
"""
import ast
import concurrent.futures as cf
import hashlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER = os.path.join(ROOT, "worker")
ENGINE = os.path.join(ROOT, "sim", "engine.py")
CLI = os.path.join(ROOT, "cli", "openevo_worker.py")
sys.path[:0] = [os.path.join(ROOT, "sim"), WORKER]
import engine  # noqa: E402
import seed_tasks  # noqa: E402

MARS_OK = {"initial_pop": 2000, "radiation_mut_mult": 1.5,
           "selection_strength": 0.1, "inbreeding_depression_B": 1.0}
OCEAN_MID = {"warming_rate_c_per_century": 3.0, "ph_drop": 0.3,
             "heritability_h2": 0.3, "dispersal_rate": 0.1}
# Pinned for engine 0.1.0. A mismatch means this platform is not reproducing
# the reference bytes, or the model changed without an ENGINE_VERSION bump.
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


class Test3Desk(unittest.TestCase):
    TASK = "test-consensus"  # created_at = 0, so it is dispatched first

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="openevo-test-")
        cls.proc = None
        cls.addClassCleanup(cls._cleanup)
        exe = shutil.which("wrangler")
        cls.wrangler = [exe] if exe else [shutil.which("npx") or "npx", "--yes", "wrangler@4"]
        cls.env = dict(os.environ, CI="1", WRANGLER_SEND_METRICS="false")

        with open(os.path.join(WORKER, "schema.sql"), encoding="utf-8") as f:
            sql = f.read()
        sql += seed_tasks.to_sql(seed_tasks.build_tasks())
        params = engine.canonical_json(engine.normalize_params(engine.MARS, MARS_OK))
        sql += ("INSERT INTO tasks (id, kind, scenario_id, params_json, seed, engine_version, created_at)"
                " VALUES ('%s', 'compute', '%s', '%s', 42, '%s', 0);\n"
                "INSERT INTO leases VALUES ('expired-lease', '%s', 'erin', 1, 0);\n"
                % (cls.TASK, engine.MARS, params, engine.ENGINE_VERSION, cls.TASK))
        sql_file = os.path.join(cls.tmp, "init.sql")
        with open(sql_file, "w", encoding="ascii") as f:
            f.write(sql)
        r = subprocess.run(
            cls.wrangler + ["d1", "execute", "openevo", "--local", "--yes",
                            "--persist-to", cls.tmp, "--file", sql_file],
            cwd=WORKER, env=cls.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=180)
        if r.returncode:
            raise RuntimeError("d1 init failed:\n" + r.stdout.decode("utf-8", "replace"))

        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        cls.base = "http://127.0.0.1:%d" % port
        cls.log = os.path.join(cls.tmp, "wrangler.log")
        with open(cls.log, "wb") as log:
            cls.proc = subprocess.Popen(
                cls.wrangler + ["dev", "--local", "--ip", "127.0.0.1", "--port", str(port),
                                "--persist-to", cls.tmp],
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
        for _ in range(20):  # Windows releases the database file with a delay
            shutil.rmtree(cls.tmp, ignore_errors=True)
            if not os.path.exists(cls.tmp):
                break
            time.sleep(0.25)

    @classmethod
    def call(cls, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else (b"" if method == "POST" else None)
        req = urllib.request.Request(cls.base + path, data=data, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.load(e)

    def lease(self, handle, kind="compute"):
        status, r = self.call("GET", "/desk/next?handle=%s&kind=%s" % (handle, kind))
        self.assertEqual(status, 200, r)
        return r["task"], r["lease"]["lease_id"]

    def submit(self, handle, lease_id, text, digest=None, dois=()):
        return self.call("POST", "/desk/submit", {
            "lease_id": lease_id, "handle": handle, "result_json": text,
            "state_hash": digest or hashlib.sha256(text.encode()).hexdigest(),
            "doi_citations": list(dois)})

    def board(self):
        return {r["handle"]: r for r in self.call("GET", "/api/summary")[1]["leaderboard"]}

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
        # A self-consistent forgery is stored, but does not reach consensus.
        forged = engine.canonical_json(dict(good, final_pop=good["final_pop"] + 1))
        status, r = self.submit("mallory", mallory, forged)
        self.assertEqual((status, r["consensus"], r["agreeing"]), (200, "disputed", 1))

        summary = self.call("GET", "/api/summary")[1]
        self.assertEqual(summary["totals"]["verified"], 0)
        self.assertEqual(summary["leaderboard"], [])
        self.assertNotIn(true_hash, json.dumps(summary))  # open results stay secret
        self.assertEqual(self.call("GET", "/api/phase-map?scenario=" + engine.MARS)[1]["points"], [])
        self.assertIsNone(self.call("GET", "/desk/next?handle=zoe&kind=evidence")[1]["task"])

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
        points = self.call("GET", "/api/phase-map?scenario=" + engine.MARS)[1]["points"]
        self.assertEqual([(p["task_id"], p["phase_label"], p["state_hash"]) for p in points],
                         [(self.TASK, "adapted_stable", true_hash)])
        feed = self.call("GET", "/api/summary")[1]["live_feed"]
        self.assertEqual([(f["handle"], f["matched"]) for f in feed],
                         [("bob", True), ("mallory", False), ("alice", True)])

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

    def test_d_lease_rules(self):
        with cf.ThreadPoolExecutor(8) as pool:
            replies = list(pool.map(lambda _: self.call("GET", "/desk/next?handle=greedy"), range(8)))
        ok = [r for s, r in replies if s == 200]
        self.assertEqual(sorted(s for s, _ in replies), [200] * 3 + [429] * 5)
        self.assertEqual(len({r["task"]["id"] for r in ok}), 3)
        status, r = self.call("POST", "/desk/beat?lease=" + ok[0]["lease"]["lease_id"])
        self.assertEqual(status, 200)
        self.assertAlmostEqual(r["lease"]["expires_at"], time.time() + 1200, delta=30)
        for path in ("/desk/beat?lease=expired-lease", "/desk/beat?lease=nope"):
            self.assertEqual(self.call("POST", path)[0], 410)
        self.assertEqual(self.submit("erin", "expired-lease", "{}")[0], 410)

    def test_e_bad_requests(self):
        for method, path, body, want in (
                ("GET", "/desk/next?handle=no_good!", None, 400),
                ("GET", "/desk/next", None, 400),
                ("GET", "/desk/next?handle=zoe&kind=other", None, 400),
                ("POST", "/desk/next?handle=zoe", None, 405),
                ("POST", "/desk/submit", [1], 400),
                ("POST", "/desk/submit", {"handle": "zoe", "state_hash": "x"}, 400),
                ("POST", "/desk/submit", {"handle": "z" * 140000}, 413),
                ("GET", "/api/phase-map?scenario=toString", None, 400),
                ("GET", "/toString", None, 404)):
            self.assertEqual(self.call(method, path, body)[0], want, (method, path))

    def test_c_contributor_cli(self):
        def cli(handle):
            r = subprocess.run([sys.executable, CLI, "--desk", self.base, "--handle", handle,
                                "--max-tasks", "3", "--beat-seconds", "0.005"],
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
        self.assertIn("heartbeat: lease renewed", first + second)
        self.assertEqual(self.call("GET", "/api/summary")[1]["totals"]["verified"], before + 2)
        self.assertEqual(self.board()["grace"]["verified_compute_tasks"], 2)


class Test4Seed(unittest.TestCase):
    def test_grid_matches_committed_sql(self):
        tasks = seed_tasks.build_tasks()
        self.assertEqual(len({engine.canonical_json([t["scenario_id"], t["params"]]) for t in tasks}), 200)
        self.assertEqual([sum(t["scenario_id"] == s for t in tasks) for s in seed_tasks.GRIDS], [100, 100])
        with open(os.path.join(WORKER, "seed.sql"), encoding="ascii") as f:
            self.assertEqual(f.read(), seed_tasks.to_sql(tasks))


if __name__ == "__main__":
    unittest.main(verbosity=2)
