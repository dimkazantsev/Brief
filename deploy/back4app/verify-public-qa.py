#!/usr/bin/env python3
"""Verify the asset-only BRIEF public QA over HTTPS; never use real identities."""
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: verify-public-qa.py <https-origin> <package-dir>")
    origin = urllib.parse.urlsplit(sys.argv[1])
    if (origin.scheme != "https" or not origin.hostname or origin.username
            or origin.password or origin.path not in ("", "/")
            or origin.query or origin.fragment):
        raise SystemExit("An explicit HTTPS origin without credentials is required")
    base = f"{origin.scheme}://{origin.netloc}"
    site = Path(sys.argv[2]) / "unified" / "site"
    opener = urllib.request.build_opener(NoRedirect())
    limit = 2 * 1024 * 1024

    def request(path, expected, method="GET"):
        data = b"{}" if method == "POST" else None
        headers = {"Content-Type": "application/json"} if data else {}
        req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        try:
            response = opener.open(req, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if response.code != expected:
                raise RuntimeError(f"{path}: HTTP {response.code}, expected {expected}")
            body = response.read(limit + 1)
            if len(body) > limit:
                raise RuntimeError(f"{path}: response too large")
            print(f"PASS {method} {path}: {response.code}")
            return body

    health = json.loads(request("/healthz", 200))
    config = json.loads(request("/api/config", 200))
    if health.get("status") != "ok" or health.get("authEngine") != "disabled":
        raise RuntimeError("Unexpected health state")
    if (config.get("registrationEnabled") is not False or config.get("authEngine") != "disabled"
            or config.get("workBackend") != "not-connected"):
        raise RuntimeError("Public QA must remain disconnected")
    for filename in ("index.html", "style.css", "app.mjs", "rust-core.mjs",
                     "bootstrap.mjs", "shell.mjs"):
        route = "/" if filename == "index.html" else "/" + filename
        if request(route, 200) != (site / filename).read_bytes():
            raise RuntimeError(f"{route}: source bytes differ")
    for view in ("calendar", "consult", "announcements"):
        if request("/?view=" + view, 200) != (site / "index.html").read_bytes():
            raise RuntimeError(f"{view}: unexpected page bytes")
    if not request("/brief_core.wasm", 200).startswith(b"\x00asm\x01\x00\x00\x00"):
        raise RuntimeError("Invalid WASM header")
    request("/workspace/", 404)
    request("/api/auth/login", 503, "POST")
    request("/api/work/calendar", 503, "POST")
    print("Public QA verified, live identity and database work are NOT verified.")


if __name__ == "__main__":
    main()
