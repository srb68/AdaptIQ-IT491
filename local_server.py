"""Serve the local interview app without serving repository credentials."""

import argparse
import io
import json
import os
import re
from functools import partial
from http.client import HTTPConnection, HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent
COACHING_PATH = "/api/v1/coaching"
UUID_PATTERN = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
COACHING_JOB_PATH = re.compile(rf"{COACHING_PATH}/{UUID_PATTERN}/{UUID_PATTERN}")
ONBOARDING_API_PATH = re.compile(
    rf"/api/(?:auth/me|user/preferences|onboarding/(?:events|progress|sign-in)"
    rf"|onboarding-progress/organizations|organizations/{UUID_PATTERN}/"
    rf"(?:onboarding-activity|onboarding-progress(?:/me|/{UUID_PATTERN}|/cohorts/[^/]+)?))"
)
PUBLIC_FILES = {
    "/practice-auth-guard.js",
    "/telemetry-batches.js", "/onboarding-dashboard.html",
    "/index.html", "/app.html", "/auth.js", "/api-client.js", "/onboarding-activity.js", "/metrics-math.js", "/platform.js",
    "/resume-worker.js", "/speaking-pace.js", "/tracker.js", "/ui.js",
    "/integration/test.html", "/integration/brain.js",
    "/perception/test.html", "/perception/sensors.js",
}


def clerk_publishable_key():
    key = os.environ.get("CLERK_PUBLISHABLE_KEY")
    env_file = ROOT / ".env"
    if not key and env_file.is_file():
        match = re.search(
            r"^\s*(?:export\s+)?CLERK_PUBLISHABLE_KEY\s*=\s*([^\r\n]+)",
            env_file.read_text(encoding="utf-8-sig"),
            re.MULTILINE,
        )
        key = match[1].strip().strip("'\"") if match else ""
    return key if re.fullmatch(r"pk_(?:test|live)_[A-Za-z0-9+/=]+", key or "") else ""


class PreviewHandler(SimpleHTTPRequestHandler):
    api_port = 5000

    def do_GET(self):
        path = urlsplit(self.path).path
        if COACHING_JOB_PATH.fullmatch(path) or ONBOARDING_API_PATH.fullmatch(path):
            self._proxy_api("GET", self.path)
            return
        super().do_GET()

    def do_DELETE(self):
        path = urlsplit(self.path).path
        if COACHING_JOB_PATH.fullmatch(path) or ONBOARDING_API_PATH.fullmatch(path):
            self._proxy_api("DELETE", self.path)
            return
        self.send_error(404)

    def do_POST(self):
        self._proxy_write("POST")

    def do_PATCH(self):
        self._proxy_write("PATCH")

    def _proxy_write(self, method):
        path = urlsplit(self.path).path
        if path != COACHING_PATH and not ONBOARDING_API_PATH.fullmatch(path):
            self.send_error(404)
            return

        lengths = self.headers.get_all("Content-Length", [])
        try:
            length = int(lengths[0]) if len(lengths) == 1 else -1
        except ValueError:
            length = -1
        if length < 0 or self.headers.get("Transfer-Encoding"):
            self.send_error(400, "A single Content-Length is required")
            return
        if length > 16 * 1024:
            self.send_error(413, "Request exceeds 16 KiB")
            return
        self._proxy_api(method, self.path, self.rfile.read(length))

    def _proxy_api(self, method, path, body=None):
        headers = {
            name: self.headers[name]
            for name in ("Authorization", "Content-Type", "Accept", "Origin", "Referer")
            if name in self.headers
        }
        upstream = HTTPConnection("127.0.0.1", self.api_port, timeout=35)
        try:
            try:
                upstream.request(method, path, body, headers)
                response = upstream.getresponse()
            except (OSError, HTTPException):
                self.send_error(502, "Flask API unavailable")
                return

            self.send_response(response.status)
            for name in ("Content-Type", "Content-Length", "Cache-Control", "Retry-After",
                         "Location", "WWW-Authenticate"):
                value = response.getheader(name)
                if value is not None:
                    self.send_header(name, value)
            self.end_headers()
            try:
                while chunk := response.read1(8192):
                    self.wfile.write(chunk)
            except (OSError, HTTPException):
                # End the response if either side disconnects after headers have been sent.
                self.close_connection = True
        finally:
            upstream.close()

    def send_head(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/config.js":
            config_file = ROOT / "config.js"
            config = config_file.read_text(encoding="utf-8-sig") if config_file.is_file() else ""
            key = json.dumps(clerk_publishable_key())
            body = (
                f"{config}\nwindow.ADAPTIQ_CONFIG ||= {{}};\n"
                f"window.ADAPTIQ_CONFIG.clerkPublishableKey ||= {key};\n"
                "window.ADAPTIQ_CONFIG.apiBaseUrl ||= '/';\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return io.BytesIO(body)
        if path == "/":
            self.path = "/index.html"
        elif path not in PUBLIC_FILES:
            self.send_error(404)
            return None
        return super().send_head()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--api-port", type=int, default=5000, help="Port of the local Flask API")
    args = parser.parse_args()
    PreviewHandler.api_port = args.api_port
    handler = partial(PreviewHandler, directory=str(ROOT))
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"AdaptIQ is running at http://localhost:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
