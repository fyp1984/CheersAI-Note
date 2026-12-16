"""Note feedback relay. Bind loopback, only accept pre-limited requests from nginx."""
import hashlib
import json
import os
import smtplib
import sqlite3
import ssl
import threading
import time
import uuid
from contextlib import closing
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TO = '103456686@qq.com'
DB = Path(os.environ.get('STATE_DIRECTORY', '.')) / 'feedback.sqlite'
CONFIG = Path(os.environ.get('CREDENTIALS_DIRECTORY', '/nonexistent')) / 'smtp.json'
wake = threading.Event()


def initialize():
    os.umask(0o077)
    with closing(sqlite3.connect(DB)) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS queue(
          id TEXT PRIMARY KEY, body TEXT, digest TEXT, created INTEGER, next INTEGER, status TEXT, tries INTEGER)""")
        db.execute("CREATE INDEX IF NOT EXISTS due ON queue(status,next)")
        db.commit()


def accept(payload):
    if not isinstance(payload, dict) or set(payload) != {'message','id'}:
        raise ValueError()
    ident, message = payload['id'], payload['message']
    if not isinstance(ident,str) or str(uuid.UUID(ident)) != ident:
        raise ValueError()
    if not isinstance(message,str) or not message.strip() or len(message)>3000 or '\x00' in message:
        raise ValueError()
    digest = hashlib.sha256(message.encode('utf8')).hexdigest()
    now = int(time.time())
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        old=db.execute('SELECT digest,status FROM queue WHERE id=?',(ident,)).fetchone()
        if old:
            if old[0]!=digest:
                return 409,{}
            status=old[1]
        else:
            if db.execute("SELECT count(*) FROM queue WHERE status!='sent'").fetchone()[0]>=500:
                return 503,{}
            if db.execute('SELECT count(*) FROM queue WHERE created>?',(now-3600,)).fetchone()[0]>=60:
                return 429,{}
            db.execute("INSERT INTO queue VALUES(?,?,?,?,?,'queued',0)",(ident,message, digest,now,now))
            status='queued'
    wake.set()
    return (200 if status=='sent' else 202),dict(id=ident,status=status)


def deliver(cfg,ident,body):
    mail=EmailMessage()
    mail['To']=TO
    mail['From']=cfg['user']
    mail['Subject']='CheersAI Note 用户反馈 · '+ident[:8]
    mail['Message-ID']='<note-'+ident+'@sso.cheersai.cloud>'
    mail.set_content(body)
    ctx=ssl.create_default_context()
    port=int(cfg['port'])
    smtp=smtplib.SMTP_SSL(cfg['host'],port,timeout=15,context=ctx) if port==465 else smtplib.SMTP(cfg['host'],port,timeout=15)
    try:
        if port!=465:
            smtp.starttls(context=ctx)
        smtp.login(cfg['user'],cfg['password'])
        if smtp.send_message(mail,from_addr=cfg['user'],to_addrs=[TO]):
            raise RuntimeError('recipient refused')
    finally:
        smtp.close()


def tick(cfg,send=deliver):
    now=int(time.time())
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute("DELETE FROM queue WHERE created<?",(now-7*86400,))
        db.commit()
        if not cfg:
            return
        item=db.execute("SELECT id,body,tries FROM queue WHERE status='queued' AND next<=? ORDER BY created LIMIT 1",(now,)).fetchone()
        if not item:
            return
        ident,body,tries=item
        try:
            send(cfg,ident,body)
        except Exception:
            db.execute("UPDATE queue SET tries=tries+1,next=? WHERE id=?",(now+min(3600,30*2**min(tries,7)),ident))
            print('delivery deferred',flush=True)
        else:
            db.execute("UPDATE queue SET body=NULL,status='sent' WHERE id=?",(ident,))
            print('smtp accepted',flush=True)


def worker():
    while True:
        wake.wait(10)
        wake.clear()
        try:
            cfg=json.loads(CONFIG.read_text()) if CONFIG.is_file() else None
            tick(cfg)
        except Exception:
            print('feedback worker unavailable',flush=True)


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def reply(self,status,body):
        b=json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(b)))
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        self.connection.settimeout(5)
        if self.path!='/api/note/feedback':
            return self.reply(404,{})
        if self.headers.get('Origin') or self.headers.get_content_type()!='application/json':
            return self.reply(403,{})
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=16384:
                return self.reply(413,{})
            status,result=accept(json.loads(self.rfile.read(size).decode()))
        except (ValueError,RecursionError):
            return self.reply(400,{})
        except (sqlite3.Error,OSError):
            return self.reply(503,{})
        self.reply(status,result)


if __name__=='__main__':
    initialize()
    threading.Thread(target=worker,daemon=True).start()
    ThreadingHTTPServer(('127.0.0.1',47868),Handler).serve_forever()
