#!/usr/bin/env python3
"""The open world on a real local Worker, with a fake drand:
python tests/test_world_desk.py   (about 40 seconds; needs Node 24 and wrangler 4)
"""
import base64
import concurrent.futures
import glob
import hashlib
import http.server
import json
import os
import re
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.parse
import urllib.request

import test_e2e as e2e

EPOCH = 600  # long enough that no epoch closes by itself during a test
CHAIN = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"


def signature(round_):
    return hashlib.sha384(b"round %d" % round_).hexdigest()


class FakeDrand(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    asked = []
    mode = "ok"
    first = None

    def do_GET(self):
        FakeDrand.asked.append(self.path)
        chain, _, round_ = self.path.strip("/").split("/")
        n, sig = int(round_), signature(int(round_))
        reply = {"round": n, "signature": sig, "randomness": hashlib.sha256(bytes.fromhex(sig)).hexdigest()}
        if FakeDrand.mode == "two values" and self.server is not FakeDrand.first:
            sig = signature(-n)
            reply.update(signature=sig, randomness=hashlib.sha256(bytes.fromhex(sig)).hexdigest())
        elif FakeDrand.mode == "forged":
            reply["randomness"] = "0" * 64
        elif FakeDrand.mode == "other round":
            reply["round"] = n - 1
        body = json.dumps(reply).encode()
        ok = FakeDrand.mode != "down" and chain == CHAIN
        self.send_response(200 if ok else 503)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def base64url(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def challenge(verifier):
    return base64url(hashlib.sha256(verifier.encode()).digest())


class FakeGoogle(http.server.BaseHTTPRequestHandler):
    """The token endpoint; `codes` maps a code to (code_challenge, claims that differ)."""

    protocol_version = "HTTP/1.1"
    codes = {}
    broken = None  # a whole reply, instead of the normal one
    seen = []

    def do_POST(self):
        form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers["content-length"])).decode()))
        FakeGoogle.seen.append(form)
        bound, claims = FakeGoogle.codes.pop(form["code"], (None, None))
        if form["client_secret"] != "google-secret" or form["client_id"] != "google-client":
            status, reply = 401, {"error": "invalid_client"}
        elif bound != challenge(form["code_verifier"]) or form["grant_type"] != "authorization_code":
            status, reply = 400, {"error": "invalid_grant", "error_description": "Bad Request"}
        else:
            claims = {"iss": "https://accounts.google.com", "aud": "google-client", "sub": "110169484474386276334",
                      "iat": int(time.time()), "exp": int(time.time()) + 3600, "nonce": bound, **claims}
            token = ".".join(base64url(json.dumps(part).encode()) for part in ({"alg": "RS256"}, claims, {}))
            status, reply = 200, {"access_token": "ya29.secret", "expires_in": 3599, "scope": "openid", "token_type": "Bearer", "id_token": token}
        body = json.dumps(reply if FakeGoogle.broken is None else FakeGoogle.broken).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


GOOGLE_IDS = 8 * 10**15


class TestWorld(e2e.DeskHarness, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client_secret = ""
        urls = ["http://127.0.0.1:9"]  # never answers, and one that fails must not matter
        for _ in range(2):
            FakeDrand.first = drand = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeDrand)
            drand.handle_error = lambda *a: None
            threading.Thread(target=drand.serve_forever, daemon=True).start()
            cls.addClassCleanup(drand.server_close)
            cls.addClassCleanup(drand.shutdown)
            urls.append("http://127.0.0.1:%d" % drand.server_port)
        google = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeGoogle)
        google.handle_error = lambda *a: None
        threading.Thread(target=google.serve_forever, daemon=True).start()
        cls.addClassCleanup(google.server_close)
        cls.addClassCleanup(google.shutdown)
        cls.extra_vars = ("DRAND_URLS:" + ",".join(urls), "GOOGLE_CLIENT_ID:google-client", "GOOGLE_CLIENT_SECRET:google-secret",
                          "GOOGLE_TOKEN_URL:http://127.0.0.1:%d/token" % google.server_port)
        super().setUpClass()

    def sql(self, text, *values):
        paths = [p for p in glob.glob(os.path.join(self.tmp, "**", "*.sqlite"), recursive=True)
                 if os.path.basename(p) != "metadata.sqlite" and "D1" in p]
        self.assertEqual(len(paths), 1)
        db = sqlite3.connect(paths[0], timeout=20)
        try:
            with db:
                return db.execute(text, values).fetchall()
        finally:
            db.close()

    def start(self, world, ago):
        sql = subprocess.run(["node", os.path.join(e2e.WORKER, "start_world.mjs"), world, "--epoch-seconds", str(EPOCH),
                              "--started-at", str(int(time.time()) - ago)], stdout=subprocess.PIPE, check=True).stdout.decode()
        for statement in sql.strip().split("\n"):
            self.sql(statement)

    def tick(self):
        with urllib.request.urlopen(self.base + "/__scheduled?cron=" + urllib.parse.quote("*/10 * * * *"), timeout=60) as r:
            self.assertEqual(r.status, 200)

    def pass_epochs(self, n):
        """Moves the start back instead of waiting."""
        self.sql("UPDATE worlds SET started_at = started_at - ? WHERE status = 'running'", n * EPOCH)

    def world(self):
        return self.call("GET", "/api/world")[1]

    def send(self, who, parent=0, change=None, **more):
        body = {"parent": parent, "change": {"size": 0.4} if change is None else change, **more}
        return self.call("POST", "/desk/world/design", body, e2e.token_for(who))

    def mine(self, who):
        return self.call("GET", "/desk/world/designs", token=e2e.token_for(who))[1]["designs"]

    # These steps build on each other and run in alphabetical order.

    def test_a_codes_only_without_a_client_secret(self):
        self.assertEqual(self.call("GET", "/auth/web")[1]["error"], "web_login_unavailable")
        self.assertEqual(self.call("POST", "/auth/web/token", {"code": "a", "verifier": "v" * 43})[0], 503)
        self.assertEqual(self.call("POST", "/auth/device")[0], 200)

    def test_a_no_world(self):
        self.tick()
        self.assertEqual(self.call("GET", "/api/world"), (200, {"world": None}))
        self.assertEqual(self.call("GET", "/api/world/state")[0], 404)
        self.assertEqual(self.call("GET", "/api/world/log")[0], 404)
        self.assertEqual(self.send("alice")[1]["error"], "no_world")

    def test_b_designs(self):
        self.start("one", 60)
        self.assertEqual(self.call("POST", "/desk/world/design", {"parent": 0, "change": {"size": 1}})[0], 401)
        self.assertEqual(self.call("GET", "/desk/world/designs")[0], 401)
        for body, error in (({"parent": 0}, "bad_change"), ({"parent": 0, "change": {}}, "bad_change"),
                            ({"parent": "0", "change": {"size": 1}}, "bad_design"), ({"parent": -1, "change": {"size": 1}}, "bad_design"),
                            ({"parent": 0, "change": {"size": 1}, "name": "Bobby"}, "bad_design"), ([], None),
                            ({"parent": 9, "change": {"size": 1}}, "parent_extinct"), ({"parent": 0, "change": {"size": 9}}, "too_far"),
                            ({"parent": 0, "change": {"size": 1}, "region": 99}, "out_of_reach"),
                            ({"parent": 0, "change": {"add": "wings"}}, "not_possible")):
            status, r = self.call("POST", "/desk/world/design", body, e2e.token_for("alice"))
            self.assertIn(status, (400, 422), body)
            if error:
                self.assertEqual(r["error"], error, body)
        self.assertEqual(self.mine("alice"), [])

        status, r = self.send("alice", change={"size": 0.123})
        self.assertEqual((status, r["accepted_for_epoch"], r["lost_parts"]), (202, 1, []))
        self.assertEqual(r["closes_at"], self.world()["world"]["next_at"])
        self.assertEqual(self.send("alice", change={"size": 0.456})[0], 202)  # replaces the first
        self.assertEqual(self.send("bob", parent=1, change={"temperature": 2})[0], 202)
        self.assertEqual([(d["status"], d["design"]["change"]) for d in self.mine("alice")], [("pending", {"size": 0.456})])
        # Until the epoch closes nobody else sees more than their number.
        self.assertEqual(self.world()["world"]["designs_waiting"], 2)
        for path in ("/api/world", "/api/world/state", "/api/world/log"):
            self.assertNotIn("0.456", json.dumps(self.call("GET", path)[1]))
        self.tick()  # nothing has closed yet
        self.assertEqual(self.world()["world"]["epoch"], 0)
        self.assertEqual(FakeDrand.asked, [])

    def test_c_epoch(self):
        self.pass_epochs(1)
        for FakeDrand.mode in ("down", "forged", "other round", "two values"):
            self.tick()
            self.assertEqual(self.world()["world"]["epoch"], 0, FakeDrand.mode)
        FakeDrand.mode = "ok"
        with concurrent.futures.ThreadPoolExecutor() as pool:  # three runs at once make one epoch
            list(pool.map(lambda _: self.tick(), range(3)))
        w = self.world()
        self.assertEqual((w["world"]["epoch"], w["world"]["designs_waiting"], len(w["history"])), (1, 0, 1))
        # The value was drawn after the epoch closed.
        round_, beacon = self.sql("SELECT drand_round, beacon FROM world_epochs WHERE epoch = 1")[0]
        closed = self.sql("SELECT started_at + epoch_seconds FROM worlds")[0][0]
        self.assertGreaterEqual(1692803367 + (round_ - 1) * 3, closed + 30)
        self.assertLess(1692803367 + (round_ - 1) * 3, closed + 33)
        self.assertEqual(beacon, hashlib.sha256(bytes.fromhex(signature(round_))).hexdigest())
        mine = self.mine("alice")[0]
        self.assertEqual((mine["status"], mine["reason"]), ("accepted", None))
        species = {s[0]: s for s in w["species"]}
        self.assertEqual((species[mine["species"]][2:5], w["handles"]["1"]), ([0, 1, 1], "alice"))
        self.assertEqual(self.sql("SELECT COUNT(*) FROM world_designs WHERE status = 'accepted'"), [(2,)])
        # The page reads this copy.
        self.assertEqual(self.published()["world"]["epoch"], 1)

    def published(self):
        out = os.path.join(self.tmp, "world.json")
        r = subprocess.run(self.wrangler + ["r2", "object", "get", "nullcline-public/world.json", "--local", "--persist-to", self.tmp,
                                            "--file", out], cwd=e2e.WORKER, env=self.env, stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout)
        with open(out, encoding="utf-8") as f:
            return json.load(f)

    def test_d_lottery_and_dead_parents(self):
        # 30 accounts for 24 places, ten of them Google's; the parent of the first is gone when the epoch closes.
        accounts = [*range(100, 120), *range(GOOGLE_IDS + 120, GOOGLE_IDS + 130)]
        for i in accounts:
            self.sql("INSERT INTO accounts VALUES (?, ?, 0)", i, "user%d" % i)
            self.sql("INSERT INTO world_designs (world, epoch, github_id, design_json, created_at) VALUES ('one', 2, ?, ?, 0)",
                     i, json.dumps({"parent": 0 if i != 100 else 999, "change": {"size": 0.01 * (i % GOOGLE_IDS - 99)}, "region": None}))
        self.pass_epochs(1)
        self.tick()
        rows = self.sql("SELECT status, reason, slot FROM world_designs WHERE epoch = 2")
        self.assertEqual(len([r for r in rows if r[1] == "not_drawn" and r[2] is None and r[0] == "refused"]), 6)
        self.assertEqual(sorted(r[2] for r in rows if r[2] is not None), list(range(24)))
        beacon = self.sql("SELECT beacon FROM world_epochs WHERE epoch = 2")[0][0]
        order = sorted(accounts, key=lambda i: hashlib.sha256(("%s|%d" % (beacon, i)).encode()).hexdigest())
        # Every GitHub account is in, and four of Google's. The drawn order holds for both.
        out = [i for i in order if i > GOOGLE_IDS][4:]
        self.assertEqual([r[0] for r in self.sql("SELECT github_id FROM world_designs WHERE epoch = 2 AND slot IS NOT NULL ORDER BY slot")],
                         [i for i in order if i not in out])
        self.assertEqual(self.sql("SELECT reason FROM world_designs WHERE github_id = 100")[0][0], "parent_extinct")
        self.assertEqual(self.sql("SELECT COUNT(*) FROM world_designs d JOIN world_species s ON s.id = d.species WHERE d.epoch = 2"
                                  " AND d.github_id <> s.github_id"), [(0,)])  # nobody gets the species of another

    def test_e_late_run_catches_up_and_replays(self):
        self.pass_epochs(20)
        self.assertEqual(self.send("dan", change={"size": -0.2})[1]["accepted_for_epoch"], 23)  # the open one, not the next to compute
        self.tick()
        self.assertEqual(self.world()["world"]["epoch"], 14)
        self.tick()
        self.pass_epochs(1)
        self.tick()
        w = self.world()
        self.assertEqual((w["world"]["epoch"], self.mine("dan")[0]["status"]), (23, "accepted"))
        # The designer sees how it does, and an account never sees the designs of another.
        mine = self.call("GET", "/desk/world/designs", token=e2e.token_for("dan"))[1]
        self.assertEqual((mine["epoch"], mine["living"], len(mine["designs"])), (23, sum(s[5] is None for s in w["species"]), 1))
        self.assertLessEqual({"rank", "regions", "biomass"}, set(mine["designs"][0]["now"]))
        # Anyone can compute the same history.
        script = """import { World, sha256 } from "../worker/public/world/engine.js";
        const log = await (await fetch(process.argv[2] + "/api/world/log")).json(), w = new World(log.seed);
        for (const e of log.epochs) { w.step(e.beacon, e.designs); if (sha256(w.canonical()) !== e.state_hash) throw new Error("epoch " + e.epoch); }
        const { state } = await (await fetch(process.argv[2] + "/api/world/state")).json();
        if (World.restore(state).canonical() !== w.canonical()) throw new Error("state");
        console.log(w.epoch, w.species.filter((s) => s.died === null).length);"""
        with tempfile.NamedTemporaryFile("w", suffix=".mjs", dir=os.path.join(e2e.ROOT, "tests"), delete=False) as f:
            f.write(script)
        self.addCleanup(os.remove, f.name)
        r = subprocess.run(["node", f.name, self.base], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.assertEqual(r.stdout.decode().split(), ["23", str(sum(s[5] is None for s in w["species"]))])
        self.assertEqual(self.call("GET", "/api/world/log?from=501")[1]["epochs"], [])
        for text in ("x", "0", "2", "01", "1.0", "1e0", "0x1", ""):  # one spelling per page, or the cache could be bypassed
            self.assertEqual(self.call("GET", "/api/world/log?from=" + text)[0], 400, text)

    def test_f_command_line(self):
        root = e2e.ROOT
        run = lambda *a, **kw: subprocess.run(a, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=root, **kw).stdout.decode()
        out = run("node", "cli/world.mjs", "look", "--desk", self.base)
        species = int(re.search(r"^ +(\d+)  ", out, re.M).group(1))
        self.assertIn("Openings:", out)
        self.assertIn("can add", run("node", "cli/world.mjs", "options", str(species), "--desk", self.base))
        self.assertIn("eaten by", run("node", "cli/world.mjs", "region", re.search(r"region (\d+)", run(
            "node", "cli/world.mjs", "options", str(species), "--desk", self.base)).group(1), "--desk", self.base))
        with tempfile.TemporaryDirectory() as home:
            creds = os.path.join(home, ".nullcline")
            os.mkdir(creds)
            with open(os.path.join(creds, "credentials.json"), "w") as f:
                json.dump({self.base: e2e.token_for("erin")}, f)
            env = dict(os.environ, HOME=home, USERPROFILE=home)
            path = os.path.join(home, "design.json")
            for change, tried, sent in (({"temperature": 1}, "possible futures", "Accepted for epoch 24"),
                                        ({"size": 5}, "refused: too_far", "refused: too_far")):
                with open(path, "w") as f:
                    json.dump({"parent": species, "change": change}, f)
                self.assertIn(tried, run("node", "cli/world.mjs", "try", path, "--desk", self.base, "--runs", "5", "--epochs", "10"))
                self.assertIn(sent, run("python", "cli/world_submit.py", path, "--desk", self.base, env=env))
            self.assertIn("one, epoch 24: pending", run("python", "cli/world_submit.py", "--mine", "--desk", self.base, env=env))

    def google(self, code, verifier="v" * 43, bound=None, **claims):
        FakeGoogle.codes[code] = (challenge(bound or verifier), claims)
        return self.call("POST", "/auth/google/token", {"code": code, "verifier": verifier})

    def test_fa_google_sign_in(self):
        status, r = self.call("GET", "/auth/google")
        address = urllib.parse.urlsplit(r["url"])
        self.assertEqual((status, address.scheme, address.netloc, address.path), (200, "https", "accounts.google.com", "/o/oauth2/v2/auth"))
        self.assertEqual(dict(urllib.parse.parse_qsl(address.query)), {
            "client_id": "google-client", "redirect_uri": self.base + "/world",
            "response_type": "code", "scope": "openid", "prompt": "select_account"})
        self.assertTrue(self.world()["google_sign_in"])
        users = lambda: self.call("GET", "/api/summary")[1]["lab"]["github_users"]
        before = users()

        status, r = self.google("4/0Ab_c-1")
        self.assertEqual((status, set(r), r["status"], r["handle"]), (200, {"status", "token", "handle", "expires_at"}, "ok", "google:1"))
        self.assertEqual(FakeGoogle.seen[-1]["redirect_uri"], self.base + "/world")
        self.assertEqual(self.google("again", iss="accounts.google.com")[1]["handle"], "google:1")  # the same person
        self.assertEqual(self.google("other", sub="2")[1]["handle"], "google:2")
        self.assertEqual(users(), before)
        # Nothing that Google said is stored, only a hash.
        self.assertEqual(self.sql("SELECT * FROM google_accounts ORDER BY n"),
                         [(n, hashlib.sha256(b"google|" + sub).hexdigest()) for n, sub in ((1, b"110169484474386276334"), (2, b"2"))])

        # A Google account takes part in the open world and in nothing else.
        token = r["token"]
        self.assertEqual(self.call("GET", "/auth/me", token=token)[1]["handle"], "google:1")
        for method, path in (("GET", "/desk/next"), ("POST", "/desk/beat?lease=x"), ("POST", "/desk/submit"),
                             ("POST", "/desk/hutter/submit"), ("GET", "/desk/hutter/entry?id=1")):
            status, reply = self.call(method, path, token=token)
            self.assertEqual((status, reply["error"]), (403, "github_required"), path)
        # The random values differ in every run, and in about one of a thousand the first species has died out by now.
        parent = next(s[0] for s in self.world()["species"] if s[5] is None)
        status, r = self.call("POST", "/desk/world/design", {"parent": parent, "change": {"temperature": 0.3}}, token)
        self.assertEqual(status, 202, r)
        self.pass_epochs(1)
        self.tick()
        mine = self.call("GET", "/desk/world/designs", token=token)[1]["designs"]
        self.assertEqual([d["status"] for d in mine], ["accepted"])
        w = self.world()
        self.assertEqual(w["handles"][str(GOOGLE_IDS + 1)], "google:1")
        self.assertIn(GOOGLE_IDS + 1, [s[3] for s in w["species"]])
        self.assertEqual(self.call("POST", "/auth/logout", token=token)[0], 200)
        self.assertEqual(self.call("GET", "/auth/me", token=token)[0], 401)

        # At most 12 enter an epoch, even if places stay free.
        for i in range(GOOGLE_IDS + 200, GOOGLE_IDS + 215):
            self.sql("INSERT INTO accounts VALUES (?, ?, 0)", i, "google:%d" % (i - GOOGLE_IDS))
            self.sql("INSERT INTO world_designs (world, epoch, github_id, design_json, created_at) VALUES ('one', ?, ?, ?, 0)",
                     w["world"]["epoch"] + 1, i, json.dumps({"parent": 0, "change": {"size": 0.01}, "region": None}))
        self.pass_epochs(1)
        self.tick()
        self.assertEqual(self.sql("SELECT SUM(slot IS NOT NULL), SUM(reason = 'not_drawn') FROM world_designs WHERE github_id >= ?", GOOGLE_IDS + 200), [(12, 3)])

    def test_fb_google_refusals(self):
        # The Desk takes 30 sign-in calls a minute from one address, so this list is short.
        accounts = self.sql("SELECT COUNT(*) FROM accounts")
        for claims in ({"aud": "another-app"}, {"iss": "https://accounts.example.com"}, {"exp": int(time.time()) - 1},
                       {"nonce": "x"}, {"sub": 5}):
            self.assertEqual(self.google("bad", **claims)[1]["error"], "google_error", claims)
        self.assertEqual(self.google("stolen", bound="w" * 43)[1]["error"], "code_expired")  # issued to another browser
        self.assertEqual(self.call("POST", "/auth/google/token", {"code": "unknown", "verifier": "v" * 43})[0], 410)
        for code, verifier in (("a b", "v" * 43), (None, "v" * 43), ("x", "short")):
            self.assertEqual(self.call("POST", "/auth/google/token", {"code": code, "verifier": verifier})[1]["error"], "bad_code", (code, verifier))
        self.addCleanup(setattr, FakeGoogle, "broken", None)
        for FakeGoogle.broken in ([], {"id_token": "a.b"}, {"error": "invalid_client"}):
            self.assertEqual(self.google("broken")[1]["error"], "google_error", FakeGoogle.broken)
        self.assertEqual(self.sql("SELECT COUNT(*) FROM accounts"), accounts)

    def test_g_late_write(self):
        """A design whose write is delayed past closing must not replace the one the epoch was computed with."""
        with open(os.path.join(e2e.WORKER, "src", "world.js"), encoding="utf-8") as f:
            sql = re.search(r"`(INSERT INTO world_designs.*?)`", f.read(), re.S).group(1)
        epoch, now = self.world()["world"]["epoch"] + 1, int(time.time())
        before = self.mine("erin")[0]["design"]
        late = json.dumps({"parent": 0, "change": {"size": 1}, "region": None})
        for limit in (now - 1, now + 600):
            self.sql(sql, "one", epoch, 6, late, now, limit)
            self.assertEqual(self.mine("erin")[0]["design"] == before, limit < now)

    def test_h_new_world(self):
        self.start("two", 60)  # ends the first
        w = self.world()
        self.assertEqual((w["world"]["id"], w["world"]["epoch"], len(w["species"])), ("two", 0, 2))
        self.assertEqual(self.sql("SELECT COUNT(*) FROM world_epochs WHERE world = 'one'"), [(25,)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
