"""Compile the adjacent Vault, then exercise Note with a fresh loopback instance."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

note = Path(__file__).resolve().parents[1]
vault = Path(os.environ.get("NOTE_VAULT_REPO", note.parent / "CheersAI-Vault"))
runtime = vault / "apps/vault-runtime-api"
subprocess.run(["cargo", "build", "--locked", "--bin", "vault-runtime-api"], cwd=runtime, check=True)
metadata = json.loads(subprocess.check_output(["cargo", "metadata", "--no-deps", "--format-version", "1"], cwd=runtime))
binary = Path(metadata["target_directory"]) / "debug" / ("vault-runtime-api.exe" if os.name == "nt" else "vault-runtime-api")
with tempfile.TemporaryDirectory() as data:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    child = subprocess.Popen([binary], cwd=data, env={
        **os.environ, "VAULT_RUNTIME_DATA_DIR": data, "VAULT_RUNTIME_BIND_HOST": "127.0.0.1",
        "VAULT_RUNTIME_PORT": port, "VAULT_NOTE_REDACTION": "1"})
    try:
        url = f"http://127.0.0.1:{port}/api/v1/note/redaction"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for attempt in range(100):
            if child.poll() is not None:
                raise RuntimeError("Temporary Vault exited during startup")
            try:
                with opener.open(url, timeout=1) as res:
                    if json.load(res)["protocol"] == "cheersai-vault-note-v1":
                        break
            except urllib.error.URLError:
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError("Temporary Vault failed the protocol check")
        subprocess.run(["cargo", "test", "--locked", "-p", "cheersai-note-core", "--features", "speech", "--test", "privacy", "--", "--include-ignored", "--nocapture"],
                       env={**os.environ, "NOTE_TEST_VAULT_PORT": port}, cwd=note, check=True)
    finally:
        child.terminate()
        child.wait(timeout=10)
