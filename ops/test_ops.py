import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path
import server as app


class Console(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        app.DATA = Path(tmp.name)
        app.init()
        app.sessions.clear()
        app.attempts.clear()
        self.cookie = ""
        self.start()

    def start(self):
        self.http = app.ThreadingHTTPServer((app.HOST, 0), app.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        self.host = f"127.0.0.1:{self.http.server_port}"

    def call(self, path, body=None, status=200, **extra):
        conn = http.client.HTTPConnection(self.host, timeout=4)
        headers = {"Cookie": self.cookie}
        if body is not None:
            headers.update({"Origin": "http://" + self.host, "Content-Type":"application/json"})
        conn.request("GET" if body is None else "POST", path,
                     None if body is None else json.dumps(body), {**headers, **extra})
        r = conn.getresponse()
        self.assertEqual(r.status, status)
        if r.getheader("Set-Cookie"):
            self.cookie = r.getheader("Set-Cookie").split(";")[0]
        data = json.loads(r.read())
        conn.close()
        return data

    def login(self):
        code = app.issue()
        self.call("/admin/login", {"code":code})
        self.call("/admin/login", {"code":code}, 401)

    def test_access(self):
        self.call("/admin/state", status=401)
        self.call("/admin/policy", {}, 401)
        self.call("/api/policy", status=403, Host="example.com")
        self.call("/api/policy", status=403, Origin="https://example.com")
        self.call("/api/policy", status=403, **{"Sec-Fetch-Site":"cross-site"})
        self.call("/api/policy?user=raw", status=400)
        self.login()
        self.call("/admin/state")
        self.call("/admin/logout", {}, 403, Origin="http://localhost")
        old = self.cookie
        self.call("/admin/logout", {})
        self.call("/admin/state", status=401, Cookie=old)

    def test_throttle(self):
        for _ in range(10):
            self.call("/admin/login", {"code":"bad"}, 401)
        self.call("/admin/login", {"code":"bad"}, 429)

    def test_persistence_scope_and_audit(self):
        url = "/api/policy"
        self.assertEqual(self.call(url), app.DEFAULT)
        self.login()
        p = dict(app.DEFAULT, enabled=True, guestSeconds=12, tiers={"vip":0})
        self.call("/admin/policy", dict(revision=0,policy=p))
        self.call("/admin/policy", dict(revision=0,policy=p),409)
        key = app.digest("alice")
        self.call("/admin/user", dict(revision=1,hash=key,tier="vip"))
        self.call("/admin/policy",dict(revision=2,policy=app.DEFAULT),409)
        self.http.shutdown()
        app.init()
        self.start()
        self.login()
        self.assertEqual(self.call(url),p)
        self.assertEqual(self.call(url+"?user="+key), dict(p,tier="vip"))
        self.assertEqual(self.call(url+"?user="+app.digest("bob")), dict(p,tier=""))
        state = self.call("/admin/state")
        self.assertEqual(len(state["audit"]),2)
        self.assertEqual(state["users"],{key:"vip"})
        self.call("/admin/user",dict(revision=2,hash=key,tier=None))
        self.assertEqual(self.call(url+"?user="+key)["tier"],"")

    def test_validation(self):
        self.login()
        for n in (-1,True,1.1,"3"):
            self.call("/admin/policy",dict(revision=0,policy=dict(app.DEFAULT,guestSeconds=n)),400)
        self.call("/admin/user",dict(revision=0,hash="raw",tier="member"),400)
        self.call("/admin/user",dict(revision=0,hash=app.digest("a"),tier="bad"),400)
        self.assertEqual(self.call("/admin/state")["revision"],0)
