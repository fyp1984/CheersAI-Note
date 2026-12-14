"""Exercise encrypted local references and an existing Ollama model with synthetic data only.
Use with a dedicated Vault instance and Ollama listening on loopback. No user API keys."""
import argparse
import http.server
import json
import os
import subprocess
import threading
import urllib.request

args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--model", default="deepseek-r1:7b")
args.add_argument("--vault", type=int, required=True)
args.add_argument("--ollama", type=int, default=11434)


class Inspector(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        wire = self.rfile.read(int(self.headers["Content-Length"]))
        body = json.loads(wire)
        text = body["messages"][0]["content"]
        if (self.path != "/v1/chat/completions" or body.get("model") != self.server.model
                or any(v in text for v in ["fixture@example.com", "not-for-prompt", "无关内容不得发出"])
                or not all(v in text for v in ["压测错误率", "项目预算超过限额"])):
            self.send_error(400)
            return
        print("Redaction and source selection verified before inference",flush=True)
        request = urllib.request.Request(self.server.endpoint,wire,{"Content-Type":"application/json"})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request,timeout=120) as response:
            data=response.read()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__=="__main__":
    opt=args.parse_args()
    with http.server.HTTPServer(("127.0.0.1",0),Inspector) as server:
        server.model=opt.model
        server.endpoint=f"http://127.0.0.1:{opt.ollama}/v1/chat/completions"
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            subprocess.run(["cargo","test","--locked","-p","cheersai-note-desktop","--lib",
                            "local_llm_reference_contract","--","--ignored","--nocapture"],
                           env={**os.environ,"NOTE_TEST_MODEL":opt.model,
                                "NOTE_TEST_MODEL_PORT":str(server.server_port),
                                "NOTE_TEST_VAULT_PORT":str(opt.vault)},check=True)
        finally:
            server.shutdown()
