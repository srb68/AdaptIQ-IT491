import os
import unittest
from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

import local_server


class PreviewServerTest(unittest.TestCase):
    def test_serves_public_config_without_exposing_environment_file(self):
        public_key = "pk_test_ZXhhbXBsZS50ZXN0JA=="
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text("Public homepage", encoding="utf-8")
            for filename in (
                "onboarding-dashboard.html",
                "api-client.js",
                "practice-auth-guard.js",
            ):
                (root / filename).write_text("Public app asset", encoding="utf-8")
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
                        for public_path in (
                            "/onboarding-dashboard.html",
                            "/api-client.js",
                            "/practice-auth-guard.js",
                        ):
                            client.request("GET", public_path)
                            response = client.getresponse()
                            self.assertEqual(response.status, 200)
                            self.assertEqual(response.read(), b"Public app asset")
                        for private_path in ("/.env", "/%2eenv", "/backend/app.py"):
                            client.request("GET", private_path)
                            response = client.getresponse()
                            self.assertEqual(response.status, 404)
                            self.assertNotIn(b"private-test-value", response.read())
                    finally:
                        server.shutdown()
                        thread.join()
