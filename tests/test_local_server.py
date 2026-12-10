import os
import unittest
from functools import partial
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

import local_server


class PreviewServerTest(unittest.TestCase):
    def test_forwards_coaching_auth_and_retry_after(self):
        received = []

        class BackendHandler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                received.append((self.path, self.headers["Authorization"], body))
                self.send_response(429)
                self.send_header("Content-Type", "application/json")
                self.send_header("Retry-After", "8")
                self.end_headers()
                self.wfile.write(b'{"error":"limited"}')

        with ThreadingHTTPServer(("127.0.0.1", 0), BackendHandler) as backend:
            with patch.object(local_server.PreviewHandler, "api_port", backend.server_port):
                with ThreadingHTTPServer(("127.0.0.1", 0), local_server.PreviewHandler) as preview:
                    servers = (backend, preview)
                    threads = [Thread(target=server.serve_forever) for server in servers]
                    for thread in threads:
                        thread.start()
                    try:
                        client = HTTPConnection("127.0.0.1", preview.server_port, timeout=3)
                        self.addCleanup(client.close)
                        path = "/api/v1/coaching"
                        token = "Bearer test-token"
                        body = b'{"requestType":"help"}'
                        client.request("POST", path, body, {"Authorization": token, "Content-Type": "application/json"})
                        response = client.getresponse()
                        self.assertEqual(response.status, 429)
                        self.assertEqual(response.headers["Retry-After"], "8")
                        self.assertEqual(response.read(), b'{"error":"limited"}')
                        self.assertEqual(received, [(path, token, body)])
                    finally:
                        for server in servers:
                            server.shutdown()
                        for thread in threads:
                            thread.join()

    def test_serves_public_config_without_exposing_environment_file(self):
        public_key = "pk_test_ZXhhbXBsZS50ZXN0JA=="
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text("Public homepage", encoding="utf-8")
            public_scripts = ("api-client.js", "practice-auth-guard.js", "telemetry-batches.js")
            for script_name in public_scripts:
                (root / script_name).write_text("// Public script", encoding="utf-8")
            (root / ".env").write_text(
                f"CLERK_PUBLISHABLE_KEY={public_key}\nCLERK_SECRET_KEY=private-test-value\n",
                encoding="utf-8",
            )
            with patch.object(local_server, "ROOT", root), patch.dict(os.environ, {"CLERK_PUBLISHABLE_KEY": ""}):
                handler = partial(local_server.PreviewHandler, directory=directory)
                with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
                    thread = Thread(target=server.serve_forever)
                    thread.start()
                    try:
                        client = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                        self.addCleanup(client.close)
                        client.request("GET", "/config.js")
                        response = client.getresponse()
                        self.assertEqual(response.status, 200)
                        script = response.read().decode()
                        self.assertIn(public_key, script)
                        self.assertNotIn("private-test-value", script)
                        for script_name in public_scripts:
                            client.request("GET", f"/{script_name}")
                            response = client.getresponse()
                            self.assertEqual(response.status, 200)
                            self.assertEqual(response.read(), b"// Public script")
                        for private_path in ("/.env", "/%2eenv", "/backend/app.py"):
                            client.request("GET", private_path)
                            response = client.getresponse()
                            self.assertEqual(response.status, 404)
                            self.assertNotIn(b"private-test-value", response.read())
                    finally:
                        server.shutdown()
                        thread.join()
