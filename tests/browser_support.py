"""Only the existing public QA alias or a fresh loopback server, with synthetic fixtures."""
import json
import os
import subprocess
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ALIAS = "https://brief-qa.vercel.app/"
RELEASE = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]


@contextmanager
def qa_origin():
    remote = os.environ.get("BRIEF_QA_URL")
    if remote:
        if remote.rstrip("/") + "/" != ALIAS:
            raise ValueError("Only brief-qa is allowed")
        yield ALIAS
        return
    with subprocess.Popen(
        ["node", "tests/serve-qa.mjs"], cwd=ROOT, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, text=True,
    ) as server:
        try:
            origin = server.stdout.readline().strip()
            if not origin.startswith("http://127.0.0.1:"):
                raise RuntimeError("QA server failed to start")
            yield origin
        finally:
            server.stdin.close()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.terminate()


@contextmanager
def qa_browser():
    with qa_origin() as origin, sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.environ.get("BRIEF_CHROMIUM"),
            chromium_sandbox=True, headless=True,
        )
        try:
            api = pw.request.new_context(base_url=origin)
            config = api.get("/api/config", max_redirects=0)
            assert config.status == 200 and "no-store" in config.headers["cache-control"]
            assert config.json() == dict(registrationEnabled=False, environment="qa", release=RELEASE)
            assert api.get("/registration-live.mjs", max_redirects=0).status == 404
            api.dispose()
            yield browser, origin
        finally:
            browser.close()


def visit(page, url):
    page.set_default_timeout(12000)
    response = page.goto(url)
    assert response.status == 200 and page.url == url
    assert "default-src 'self'" in response.headers["content-security-policy"]
