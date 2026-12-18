"""Local protocol smoke of private hosted mode. No live credentials or provider calls."""
import base64
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from urllib.parse import urlunsplit

root = Path(__file__).resolve().parents[2]
bin_path = Path(os.environ.get("BRIEF_RUST_AUTH_BIN", root / "auth-rust/target/debug/brief-auth"))
host = "brief-qa.example.invalid"
origin = f"https://{host}"
fake_auth_host = "ep-example.neonauth.c-10.eu-central-1.aws." + "neon.tech"
fake_db_host = fake_auth_host.replace(".neonauth.", ".")
with tempfile.TemporaryDirectory(prefix="brief-hosted-fixture-") as work:
    for name in ("index.html", "style.css", "app.mjs", "rust-core.mjs", "bootstrap.mjs",
                 "shell.mjs", "brief_core.wasm", "work.html", "work-live.mjs", "calendar-zone.mjs"):
        real = root / "unified/site" / name
        (Path(work) / name).write_bytes(real.read_bytes() if real.exists() else b"asset fixture")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    key = secrets.token_hex(32)
    auth = "Basic " + base64.b64encode(f"qa:{key}".encode()).decode()
    # Build a non-routable test fixture at runtime; no credential is checked in.
    fake_dsn = urlunsplit(("postgresql", f"brief_rust04a_runtime:{secrets.token_hex(16)}@{fake_db_host}",
                          "/brief_rust04a_qa", "sslmode=require", ""))
    env = {**os.environ, "PORT": str(port), "BRIEF_AUTH_MODE": "neon-hosted-qa",
           "BRIEF_QA_ONLY": "true", "BRIEF_SYNTHETIC_ONLY": "true", "BRIEF_PUBLIC_QA": "false",
           "BRIEF_ORIGIN": origin, "BRIEF_HOSTED_QA_KEY": key, "BRIEF_QA_ASSET_DIR": work,
           "BRIEF_NEON_AUTH_URL": f"https://{fake_auth_host}/brief_rust04a_qa/auth",
           "BRIEF_NEON_RUNTIME_DSN": fake_dsn,
           "BRIEF_ORG_ID": "10000000-0000-0000-0000-000000000001"}
    env.pop("VERCEL", None)
    for k, v in (("BRIEF_HOSTED_QA_KEY", ""), ("BRIEF_SYNTHETIC_ONLY", "false"),
                 ("BRIEF_PUBLIC_QA", "true"), ("BRIEF_ORIGIN", "http://" + host), ("VERCEL", "1")):
        bad = subprocess.run([bin_path], env={**env, k: v}, capture_output=True, timeout=5)
        assert bad.returncode != 0, f"invalid {k} unexpectedly started"

    child = subprocess.Popen([bin_path], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    def request(path, method="GET", token=None, hostname=host, request_origin=None, duplicate=False):
        con = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            con.putrequest(method, path, skip_host=True)
            con.putheader("Host", hostname)
            if token is not None:
                con.putheader("Authorization", token)
                if duplicate:
                    con.putheader("Authorization", token)
            if request_origin is not None:
                con.putheader("Origin", request_origin)
            body = b"{}" if method == "POST" else b""
            if body:
                con.putheader("Content-Type", "application/json")
                con.putheader("Content-Length", str(len(body)))
            con.endheaders(body)
            res = con.getresponse()
            return res.status, {k.lower(): v for k, v in res.getheaders()}, res.read()
        finally:
            con.close()
    try:
        for i in range(50):
            try:
                assert request("/healthz", hostname="127.0.0.1")[0] == 204
                break
            except OSError:
                if child.poll() is not None:
                    raise RuntimeError(child.stderr.read().decode())
                time.sleep(0.1)
        else:
            raise TimeoutError("hosted QA listener")
        for path in ("/", "/workspace/", "/workspace/style.css", "/api/config", "/api/auth/session"):
            status, headers, body = request(path)
            assert status == 401 and "www-authenticate" in headers and headers["cache-control"] == "no-store"
        assert request("/api/config", token=auth, duplicate=True)[0] == 401
        assert request("/api/config", token=auth, hostname="other.example.invalid")[0] == 421
        assert request("/api/config", token="Basic wrong")[0] == 401
        status, headers, _ = request("/", token=auth)
        assert status == 303 and headers["location"] == "/workspace/"
        for path in ("/workspace/", "/workspace/style.css", "/workspace/work-live.mjs", "/workspace/calendar-zone.mjs", "/bootstrap.mjs"):
            assert request(path, token=auth)[0] == 200
        assert request("/app.mjs", token=auth)[0] == 404
        status, _, body = request("/api/config", token=auth)
        assert status == 200
        cfg = json.loads(body)
        assert cfg["hostedQaOrigin"] == origin and cfg["registrationEnabled"] is False
        assert request("/api/auth/login", "POST", auth, request_origin="https://other.example.invalid")[0] == 403
        assert request("/api/auth/session", token=auth)[0] == 401
        assert request("/api/work/calendar", "POST", auth, request_origin=origin)[0] == 401
        print("PASS private hosted QA: health, auth gate, host, workspace assets, origin and distinct user session")
    finally:
        child.terminate()
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
