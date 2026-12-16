"""Local CheersAI Note operations console. Python 3.10+."""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from collections import deque
from contextlib import closing
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("NOTE_OPS_HOME", Path.home() / "Library/Application Support/CheersAI-Note/ops"))
HOST = "127.0.0.1"
HASH = r"[a-f0-9]{64}"
DEFAULT = dict(enabled=False, guestSeconds=0, memberSeconds=0, tiers={"member": 0})
lock = threading.Lock()
attempts = deque()
sessions = {}


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def db():
    return sqlite3.connect(DATA / "console.sqlite3")


def init():
    os.umask(0o077)
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    if DATA.is_symlink() or DATA.stat().st_uid != os.getuid() or DATA.stat().st_mode & 0o077:
        raise RuntimeError("Use a private directory with permissions 0700")
    with closing(db()) as c, c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS users(hash TEXT PRIMARY KEY, tier TEXT);
        CREATE TABLE IF NOT EXISTS login(id INTEGER PRIMARY KEY, verifier TEXT, expires REAL);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP,
            action TEXT, previous TEXT, current_value TEXT);
        """)
        c.execute("INSERT OR IGNORE INTO policy VALUES(1,?)", (json.dumps(DEFAULT),))


def issue():
    code = secrets.token_urlsafe(24)
    with closing(db()) as c, c:
        c.execute("REPLACE INTO login VALUES(1,?,?)", (digest(code), time.time()+300))
    return code


def require(ok):
    if not ok:
        raise ValueError()


def validate(p):
    require(type(p) is dict and p.keys() == DEFAULT.keys() and type(p["enabled"]) is bool)
    tiers = p["tiers"]
    require(type(tiers) is dict and len(tiers) <= 100)
    for name in tiers:
        require(re.fullmatch("[A-Za-z][A-Za-z0-9_-]{0,31}", name) and
                name not in ("guest", "constructor", "prototype"))
    for n in [p["guestSeconds"], p["memberSeconds"], *tiers.values()]:
        require(type(n) is int and 0 <= n <= 2147483647)


def policy(c):
    return json.loads(c.execute("SELECT value FROM policy WHERE id=1").fetchone()[0])


def revision(c):
    return c.execute("SELECT coalesce(max(id),0) FROM audit").fetchone()[0]


def modify(c, action, body):
    c.execute("BEGIN IMMEDIATE")
    if body.get("revision") != revision(c):
        return 409, "数据已更新，请刷新页面"
    p = policy(c)
    if action == "policy":
        old, new = p, body["policy"]
        validate(new)
        used = {r[0] for r in c.execute("SELECT DISTINCT tier FROM users WHERE tier != ''")}
        if used - new["tiers"].keys():
            return 409, "请先调整使用该等级的用户"
        c.execute("UPDATE policy SET value=? WHERE id=1", (json.dumps(new),))
    else:
        key, new = body["hash"], body["tier"]
        require(re.fullmatch(HASH, key))
        require(new in (None, "") or new in p["tiers"])
        row = c.execute("SELECT tier FROM users WHERE hash=?", (key,)).fetchone()
        old = row[0] if row else None
        action += " " + key
        if new is None:
            c.execute("DELETE FROM users WHERE hash=?", (key,))
        else:
            c.execute("REPLACE INTO users VALUES(?,?)", (key, new))
    if old != new:
        c.execute("INSERT INTO audit(action,previous,current_value) VALUES(?,?,?)",
                  (action, json.dumps(old), json.dumps(new)))
    return 200, True


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def reply(self, status, value, mime="application/json", cookie=None):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if cookie is not None:
            self.send_header("Set-Cookie", f"noteops={cookie}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age={3600 if cookie else 0}")
        self.end_headers()
        self.wfile.write(data)

    def handle_request(self):
        host = f"{HOST}:{self.server.server_port}"
        if self.headers.get_all("Host") != [host] or self.client_address[0] != HOST:
            return self.reply(403, False)
        post = self.command == "POST"
        origin = self.headers.get("Origin")
        if (post or origin is not None) and origin != "http://" + host:
            return self.reply(403, False)
        if not post and self.path in ("/", "/app.js", "/app.css"):
            name = "index.html" if self.path == "/" else self.path[1:]
            return self.reply(200, (ROOT/name).read_bytes(),
                              {"/":"text/html","/app.js":"text/javascript","/app.css":"text/css"}[self.path])
        with closing(db()) as c:
            if not post and self.path.partition("?")[0] == "/api/policy":
                if origin or self.headers.get("Sec-Fetch-Site") or self.headers.get("Referer"):
                    return self.reply(403, False)
                match = re.fullmatch(r"/api/policy(?:\?user=(" + HASH + "))?", self.path)
                require(match)
                c.execute("BEGIN")
                result = policy(c)
                if match[1]:
                    row = c.execute("SELECT tier FROM users WHERE hash=?", (match[1],)).fetchone()
                    result["tier"] = row[0] if row else ""
                return self.reply(200, result)
            if post:
                require(self.headers.get_content_type() == "application/json")
                length = int(self.headers.get("Content-Length", "0"))
                require(0 < length <= 32768)
                body = json.loads(self.rfile.read(length))
                require(type(body) is dict)
            now = time.monotonic()
            with lock:
                if post and self.path == "/admin/login":
                    while attempts and attempts[0] < now-60:
                        attempts.popleft()
                    if len(attempts) >= 10:
                        return self.reply(429, "请稍后重试")
                    attempts.append(now)
                    require(type(body["code"]) is str)
                    with c:
                        ok = c.execute("DELETE FROM login WHERE verifier=? AND expires>?",
                                       (digest(body["code"]), time.time())).rowcount
                    if not ok:
                        return self.reply(401, "登录码错误或已过期")
                    attempts.clear()
                    sessions.clear()
                    token = secrets.token_urlsafe(32)
                    sessions[token] = now+3600
                    return self.reply(200, True, cookie=token)
                cookie = SimpleCookie(self.headers.get("Cookie", "")).get("noteops")
                if not cookie or sessions.get(cookie.value, 0) <= now:
                    return self.reply(401, "请登录")
                if post and self.path == "/admin/logout":
                    sessions.clear()
                    return self.reply(200, True, cookie="")
            if not post and self.path == "/admin/state":
                c.execute("BEGIN")
                return self.reply(200, dict(policy=policy(c), revision=revision(c),
                    users=dict(c.execute("SELECT hash,tier FROM users ORDER BY hash")),
                    audit=c.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 100").fetchall()))
            if post and self.path in ("/admin/user", "/admin/policy"):
                with c:
                    result = modify(c, self.path[7:], body)
                return self.reply(*result)
            self.reply(404, False)

    def do_GET(self):
        try:
            self.handle_request()
        except (KeyError, TypeError, ValueError, RecursionError):
            self.reply(400, "请检查参数格式和取值")
        except sqlite3.Error:
            self.reply(503, "数据库暂不可用")

    do_POST = do_GET


if __name__ == "__main__":
    init()
    if sys.argv[1:] == ["login"]:
        print(issue())
    elif len(sys.argv) == 1:
        ThreadingHTTPServer((HOST, 47862), Handler).serve_forever()
    else:
        sys.exit("Usage: python3 server.py [login]")
