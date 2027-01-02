import base64
import http.client
import io
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from gallery import generator, history
from gallery.mcp_stdio import _dispatch
from gallery.server import create_app
from gallery.store import Store

UI = {"X-Lumina": "gallery"}


def png():
    image = Image.new("RGB", (48, 32), (120, 80, 180))
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


class ImageTransportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.log = self.directory / "generation-transfer.log"

    def records(self):
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines()]

    def test_keep_alive_on_wire_respects_proxy_and_bypass_for_each_request(self):
        # Stub only the connection, after urllib chooses the route and before
        # http.client serializes the request. Checking Request.headers alone
        # would miss urllib's unconditional Connection: close override.
        routes, sockets = [], []

        def connect(conn):
            routes.append((conn.host, conn.port, conn._tunnel_host))
            sock = Mock()
            sock.makefile.return_value = io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            sockets.append(sock)
            conn.sock = sock

        proxy = "http://127.0.0.1:7897"
        with (
            patch("urllib.request.getproxies", return_value={"https": proxy, "http": proxy}) as proxies,
            patch("urllib.request.proxy_bypass", side_effect=lambda host: host == "skip.example"),
            patch.object(http.client.HTTPConnection, "connect", connect),
            patch.object(http.client.HTTPSConnection, "connect", connect),
        ):
            for host in ("https://relay.example", "https://skip.example", "http://127.0.0.1:5678", "https://off.example"):
                if host == "https://off.example":
                    proxies.return_value = {}
                _, raw = generator.request(host + "/generate", "private-key", {"input": "private-text"}, log_dir=self.directory)
                self.assertEqual(raw, b"ok")
        self.assertEqual(routes, [
            ("127.0.0.1", 7897, "relay.example"), ("skip.example", 443, None),
            ("127.0.0.1", 5678, None), ("off.example", 443, None),
        ])
        for sock in sockets:
            headers = sock.sendall.call_args_list[0].args[0].lower().split(b"\r\n")
            self.assertEqual([h for h in headers if h.startswith(b"connection:")], [b"connection: keep-alive"])
            self.assertTrue(sock.makefile.return_value.closed)
        records = self.records()
        self.assertEqual([r["initial_proxy"] for r in records], [True, False, False, False])
        for r in records:
            self.assertEqual((r["operation"], r["status"], r["outcome"], r["received"]), ("generate", 200, "ok", 2))
            self.assertIsNotNone(datetime.fromisoformat(r["started_at"]).tzinfo)
            self.assertGreaterEqual(r["elapsed_ms"], r["headers_ms"])
        self.assertNotRegex(self.log.read_text(), r"private|example|7897|5678|Bearer")

    def test_download_redirect_rechecks_local_bypass_and_never_logs_signed_urls(self):
        routes = []
        responses = iter([
            b"HTTP/1.1 302 Found\r\nLocation: http://localhost:4040/secret\r\nContent-Length: 0\r\n\r\n",
            b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n",
        ])

        def connect(conn):
            routes.append((conn.host, conn.port))
            conn.sock = Mock()
            conn.sock.makefile.return_value = io.BytesIO(next(responses))

        with (
            patch("urllib.request.getproxies", return_value={"http": "http://proxy.example:8765"}),
            patch("urllib.request.proxy_bypass", return_value=False),
            patch.object(http.client.HTTPConnection, "connect", connect),
        ):
            data = generator.image_bytes({"url": "http://cdn.example/foo?token=private"}, log_dir=self.directory)
        self.assertEqual(data, b"abc")
        self.assertEqual(routes, [("proxy.example", 8765), ("localhost", 4040)])
        record, = self.records()
        self.assertEqual((record["operation"], record["received"], record["chunked"]), ("download", 3, True))
        self.assertNotRegex(self.log.read_text(), r"token|private|secret|example|localhost|abc")

    def test_post_never_follows_redirect_or_logs_error_body(self):
        sock = Mock()
        sock.makefile.return_value = io.BytesIO(
            b"HTTP/1.1 302 Found\r\nLocation: http://localhost/secret\r\nContent-Length: 7\r\n\r\nprivate"
        )
        with patch("socket.create_connection", return_value=sock) as connect, self.assertRaisesRegex(HTTPException, "HTTP 302"):
            generator.request("http://localhost/generate", "private-key", {"prompt": "hidden"}, follow=True, log_dir=self.directory)
        connect.assert_called_once()
        self.assertTrue(sock.makefile.return_value.closed)
        record, = self.records()
        self.assertEqual((record["status"], record["outcome"], record["received"]), (302, "HTTPError", 7))
        self.assertNotRegex(self.log.read_text(), r"private|secret|hidden|localhost")

    def test_diagnostic_log_is_bounded_and_io_failure_cannot_lose_a_response(self):
        with patch.object(generator, "_LOG_LIMIT", 10):
            for count in (1, 2, 3):
                generator._log_transfer(self.directory, {"n": count})
        self.assertEqual(self.records(), [{"n": 3}])
        previous = self.directory / "generation-transfer.previous.log"
        self.assertEqual(json.loads(previous.read_text()), {"n": 2})
        sock = Mock()
        sock.makefile.return_value = io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
        with patch("socket.create_connection", return_value=sock) as connect:
            # A file, not a directory: the log cannot be written here.
            _, result = generator.request("http://localhost/", "", {"input": "a"}, log_dir=self.log)
        self.assertEqual(result, b"ok")
        connect.assert_called_once()

    def test_remote_provider_uses_system_proxy_but_local_stays_direct(self):
        proxies = {"https": "http://127.0.0.1:7897", "http": "http://127.0.0.1:7897"}
        with patch("urllib.request.getproxies", return_value=proxies):
            remote = generator._opener("https://relay.example/ai/generate-image", False)
            self.assertTrue(any(isinstance(h, generator.NoRedirect) for h in remote.handlers))
            self.assertEqual([h.proxies for h in remote.handlers if isinstance(h, urllib.request.ProxyHandler)], [proxies])
            for host in ("localhost", "127.0.0.1", "[::1]"):
                local = generator._opener(f"http://{host}:4000/v1/models", False)
                self.assertFalse(any(isinstance(h, urllib.request.ProxyHandler) and h.proxies for h in local.handlers))

    def test_incomplete_responses_are_not_replayed_or_passed_to_zip_parser(self):
        for framing in (b"Content-Length: 16\r\n\r\nabc", b"Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n"):
            socket = Mock()
            socket.makefile.return_value = io.BytesIO(b"HTTP/1.1 200 OK\r\n" + framing)
            response = http.client.HTTPResponse(socket)
            response.begin()
            progress = []
            with patch("gallery.generator._opener") as opener:
                opener.return_value.open.return_value = response
                with self.assertRaises(HTTPException) as caught:
                    generator.request("https://relay.example/", "secret", {"input": "test"}, progress=progress.append, log_dir=self.directory)
                self.assertIn("数据传输中断，已收到 3 字节", caught.exception.detail)
                self.assertEqual(progress, [None, 0, 3])
                opener.return_value.open.assert_called_once()
        records = self.records()
        self.assertEqual([(r["expected"], r["received"], r["chunked"]) for r in records], [(16, 3, False), (None, 3, True)])
        self.assertEqual([r["outcome"] for r in records], ["IncompleteRead", "IncompleteRead"])
        self.assertNotRegex(self.log.read_text(), r"secret|test|relay|abc")

    def test_transfer_timeout_is_distinct_from_waiting_for_headers(self):
        with patch("gallery.generator._opener") as opener:
            send = opener.return_value.open
            send.side_effect = urllib.error.URLError(TimeoutError(110, "private relay details"))
            with self.assertRaisesRegex(HTTPException, "等待响应超时"):
                generator.request("https://relay.example/", "secret", {"input": "test"}, log_dir=self.directory)
            send.assert_called_once()
            send.reset_mock(side_effect=True)
            response = send.return_value.__enter__.return_value
            response.length = None
            response.chunked = True
            response.status = 200
            response.read1.side_effect = [b"x" * 1024, TimeoutError()]
            with self.assertRaisesRegex(HTTPException, "接收数据超时，已收到 1,024 字节"):
                generator.request("https://relay.example/", "secret", {"input": "test"}, log_dir=self.directory)
            send.assert_called_once()
        first, second = self.records()
        self.assertEqual((first["outcome"], first["error_number"], first["received"]), ("TimeoutError", 110, None))
        self.assertEqual((second["outcome"], second["status"], second["received"]), ("TimeoutError", 200, 1024))
        self.assertNotRegex(self.log.read_text(), r"private|relay|secret|test")


class PersonalAssetsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(self.temp.name, "hide")
        self.app = create_app(self.temp.name, "hide")
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def test_personal_prompt_crud(self):
        response = self.client.post("/local/personal-prompts", headers=UI, json={"name": "小霜", "kind": "character", "positive_prompt": "silver hair, blue eyes", "negative_prompt": "different hair"})
        self.assertEqual(response.status_code, 200)
        item = response.json()
        self.assertTrue(item["id"])
        self.assertEqual(self.client.get("/local/personal-prompts?q=小霜", headers=UI).json()[0]["positive_prompt"], "silver hair, blue eyes")
        updated = self.client.put("/local/personal-prompts/" + item["id"], headers=UI, json={**item, "name": "小霜·冬装"})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["name"], "小霜·冬装")
        self.assertEqual(self.client.delete("/local/personal-prompts/" + item["id"], headers=UI).status_code, 200)
        self.assertEqual(self.client.get("/local/personal-prompts", headers=UI).json(), [])

    def test_style_presets_bind_full_positive_and_negative_prompts(self):
        first = self.client.post("/local/styles", headers=UI, json={"name": "雾光", "prompt": "artist:a, watercolor", "negative_prompt": "blurry, low quality"}).json()
        second = self.client.post("/local/styles", headers=UI, json={"name": "雾光·硬朗", "prompt": "artist:a, watercolor", "negative_prompt": "soft focus"}).json()
        styles = self.client.get("/local/styles", headers=UI).json()
        self.assertEqual(len(styles), 2)
        self.assertEqual({item["negative_prompt"] for item in styles}, {"blurry, low quality", "soft focus"})
        self.assertEqual(self.client.put("/local/styles/" + first["id"], headers=UI, json={**first, "name": "雾光 2"}).json()["name"], "雾光 2")
        self.assertEqual(self.client.delete("/local/styles/" + second["id"], headers=UI).status_code, 200)

    def test_mcp_launch_info_is_local_and_has_stdio_argument(self):
        info = self.client.get("/local/mcp/info", headers=UI)
        self.assertEqual(info.status_code, 200)
        self.assertTrue(info.json()["command"])
        self.assertEqual(info.json()["args"][-1], "--mcp")

    def test_generator_config_key_is_protected_and_never_returned(self):
        response = self.client.post("/local/generator/config", headers=UI, json={"base_url": "https://images.example/v1", "model": "test", "api_key": "secret-token"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["api_key_configured"])
        stored = self.store.setting("generator_config")
        self.assertNotIn("secret-token", stored)
        self.assertEqual(generator.config_of(self.store)["api_key"], "secret-token")

    def test_model_list_drops_invalid_ids_and_secret_echoes(self):
        response = {"data": [{"id": "test-secret"}, {"id": "a" * 257}, {"id": None}, {"id": "gold"}]}
        draft = {"base_url": "https://images.example/v1", "api_key": "test-secret"}
        with patch("gallery.generator.request", return_value=("application/json", json.dumps(response).encode())):
            result = self.client.post("/local/generator/models", headers=UI, json=draft)
        self.assertEqual(result.json(), {"models": ["gold"]})

    def test_profile_isolation_legacy_migration_and_unsaved_test(self):
        home = {"base_url": "https://a.example/v1", "api_key": generator._protect_key("first-token"), "model": "a"}
        self.store.set("generator_config", json.dumps(home))
        first = generator.profiles(self.store)
        self.assertEqual(first["active"], "default")
        draft = {"profile_id": "new", "base_url": "https://b.example", "name": "B", "model": "b"}
        with patch("gallery.generator.request", return_value=("application/json", b'{"data":[{"id":"b"}]}')) as send:
            self.client.post("/local/generator/models", headers=UI, json=draft).raise_for_status()
            self.assertEqual(send.call_args.args[1], "")
            self.assertEqual(self.client.post("/local/generator/models", headers=UI, json={**draft, "profile_id": "default"}).status_code, 422)
            self.assertEqual(send.call_count, 1)
            draft["api_key"] = "second-token"
            self.client.post("/local/generator/models", headers=UI, json=draft).raise_for_status()
            self.assertEqual(send.call_args.args[1], "second-token")
        self.assertEqual(first, generator.profiles(self.store))
        saved = self.client.post("/local/generator/config", headers=UI, json=draft).json()
        self.assertEqual(len(saved["profiles"]), 2)
        self.assertNotIn("token", json.dumps(saved))
        self.assertEqual(generator.config_of(self.store)["api_key"], "second-token")
        self.client.post('/local/generator/profiles/default/activate', headers=UI).raise_for_status()
        self.assertEqual(generator.config_of(self.store)["api_key"], "first-token")
        self.client.delete('/local/generator/profiles/' + saved["active"], headers=UI).raise_for_status()
        self.assertEqual(len(generator.profiles(self.store)["profiles"]), 1)

    def test_generation_saves_image_and_metadata_without_retry(self):
        generator.save_config(self.store, {"base_url": "https://images.example/v1", "model": "mock-model", "api_key": "secret"})
        response = {"data": [{"b64_json": base64.b64encode(png()).decode(), "seed": 12}]}
        with patch("gallery.generator.request", return_value=("application/json", json.dumps(response).encode())) as send:
            result = generator.generate(self.store, {"style_name": "Watercolor", "style_prompt": "watercolor, soft light", "positive_prompt": "a cat in a garden", "negative_prompt": "bad anatomy", "character_name": "Mina", "size": "768x1024", "n": 1, "seed": "12", "steps": 25, "scale": 4.5})
        self.assertFalse(result["automatically_retried"])
        work = result["works"][0]
        self.assertEqual(work["style_prompt"], "watercolor, soft light")
        self.assertEqual(work["positive_prompt"], "a cat in a garden")
        self.assertEqual(work["negative_prompt"], "bad anatomy")
        self.assertEqual(work["character_name"], "Mina")
        self.assertEqual(work["source"], "generated")
        self.assertTrue(self.store.file(work).is_file())
        body = send.call_args.args[2]
        self.assertEqual(body["prompt"], "watercolor, soft light, a cat in a garden")
        self.assertEqual(body["negative_prompt"], "bad anatomy")
        self.assertEqual(len(self.store.snapshot()["works"]), 1)

    def test_upstream_http_error_exposes_safe_reason_without_echoing_api_key(self):
        body = json.dumps({"error": {"message": "forbidden: api_key=relay-secret is not permitted"}}).encode()
        error = urllib.error.HTTPError("https://relay.example/ai/generate-image", 403, "Forbidden", {"Content-Type": "application/json"}, io.BytesIO(body))
        opener = Mock()
        opener.open.side_effect = error
        with patch("gallery.generator.urllib.request.build_opener", return_value=opener), self.assertRaises(HTTPException) as caught:
            generator.request("https://relay.example/ai/generate-image", "relay-secret", {"input": "safe"}, log_dir=self.store.path)
        log = (self.store.path / "generation-transfer.log").read_text(encoding="utf-8")
        self.assertEqual(json.loads(log)["status"], 403)
        self.assertNotRegex(log, r"forbidden|relay|secret|permitted|safe")
        message = str(caught.exception)
        self.assertEqual(opener.open.call_args.args[0].get_header("User-agent"), "Lumina-Gallery/1.0")
        self.assertIn("HTTP 403", message)
        self.assertIn("not permitted", message)
        self.assertIn("[密钥已隐藏]", message)
        self.assertNotIn("relay-secret", message)
        self.assertIn("没有自动重试", message)

    def test_novelai_relay_uses_native_routes_and_generates_uncommitted_preview(self):
        saved = self.client.post("/local/generator/config", headers=UI, json={"base_url": "https://nai.langbai.cc", "model": "nai-diffusion-5-full", "protocol": "novelai", "api_key": "relay-secret"})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["protocol"], "novelai")
        self.assertNotIn("relay-secret", saved.text)
        models = {"object": "list", "data": [{"id": "nai-diffusion-5-full"}, {"id": "nai-diffusion-4-5-curated"}]}
        with patch("gallery.generator.request", return_value=("application/json", json.dumps(models).encode())) as send:
            result = generator.list_models(self.store)
        self.assertEqual(send.call_args.args[0], "https://nai.langbai.cc/v1/models")
        self.assertEqual(len(result["models"]), 2)

        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as output:
            output.writestr("image_0.png", png())
        request_data = {"model": "nai-diffusion-5-full", "style_prompt": "soft watercolor", "positive_prompt": "a small fox", "negative_prompt": "blurry", "size": "1024x1024", "n": 1, "seed": "0", "steps": 28, "scale": 5}
        preset = self.store.save_style({"name": "water", "prompt": "soft watercolor", "negative_prompt": "blur"})
        request_data["style_id"] = preset["id"]
        with patch("gallery.generator.request", return_value=("application/zip", archive.getvalue())) as send:
            result = generator.generate(self.store, request_data, preview_only=True)
        self.assertEqual(send.call_args.args[0], "https://nai.langbai.cc/ai/generate-image")
        payload = send.call_args.args[2]
        self.assertEqual(payload["input"], "soft watercolor, a small fox")
        self.assertEqual(payload["parameters"]["seed"], 0)
        self.assertEqual(payload["parameters"]["v4_negative_prompt"]["caption"]["base_caption"], "blurry")
        self.assertEqual(self.store.snapshot()["works"], [])
        saved_work = generator.archive_images(self.store, result["images"], result["metadata"], [0])[0]
        self.assertEqual(saved_work["source"], "generated")
        self.assertNotIn("style_id", payload)
        self.assertEqual(saved_work["style_id"], preset["id"])
        self.assertEqual(self.store.styles()[0]["works"][0]["id"], saved_work["id"])
        self.assertEqual(len(self.store.snapshot()["works"]), 1)

    def test_generator_preview_is_only_archived_after_user_confirmation(self):
        image = png()
        preview = {"images": [{"raw": image, "seed": 21}], "metadata": {"title": "", "character_name": "", "style_name": "", "style_prompt": "", "positive_prompt": "cat", "negative_prompt": "", "model": "mock", "seed": "21", "params": "{}"}}
        with patch("gallery.generator.generate", return_value=preview):
            generated = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "cat"})
        self.assertEqual(generated.status_code, 200)
        ticket = generated.json()["preview_id"]
        self.assertEqual(len(self.store.snapshot()["works"]), 0)
        image_response = self.client.get(f"/local/image/generator-preview/{ticket}/0")
        self.assertEqual(image_response.content, image)
        self.assertEqual(image_response.headers["content-type"], "image/png")
        saved = self.client.post("/local/generator/save", headers=UI, json={"preview_id": ticket, "selected_indices": [0]})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(len(saved.json()["works"]), 1)
        self.assertEqual(len(self.store.snapshot()["works"]), 1)
        self.assertEqual(self.client.get(f"/local/image/generator-preview/{ticket}/0").status_code, 404)
        self.assertEqual(self.client.get("/local/generator/status", headers=UI).json(), {"state": "idle"})

    def test_reconnect_observes_one_job_and_cannot_double_submit(self):
        started, finish = threading.Event(), threading.Event()
        def generate(*args, progress, **kwargs):
            progress(123)
            started.set()
            if not finish.wait(5):
                raise TimeoutError
            return {"images": [{"raw": png(), "seed": 42}], "metadata": {"positive_prompt": "private"}}

        def submit():
            return self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "private"})

        status = "/local/generator/status"
        self.assertEqual(self.client.get(status).status_code, 403)
        with patch("gallery.generator.generate", side_effect=generate) as send, ThreadPoolExecutor(1) as worker:
            first = worker.submit(submit)
            try:
                self.assertTrue(started.wait(3))
                running = self.client.get(status, headers=UI).json()
                self.assertEqual((running["state"], running["received"]), ("running", 123))
                self.assertEqual(self.app.state.prepare_desktop_exit(), "running")
                self.assertEqual(submit().status_code, 409)
            finally:
                finish.set()
            result = first.result().json()
            self.assertEqual(submit().status_code, 409)
            send.assert_called_once()
        ready = self.client.get(status, headers=UI)
        self.assertEqual(ready.json(), {"state": "ready", **result})
        self.assertNotIn("private", ready.text)
        self.assertNotIn("raw", ready.text)
        self.assertEqual(ready.headers["cache-control"], "no-store")
        self.client.delete("/local/generator/previews/" + result["preview_id"], headers=UI)
        self.assertEqual(self.client.get(status, headers=UI).json(), {"state": "idle"})

    def test_failure_is_recoverable_without_keys_and_expires(self):
        generator.save_config(self.store, {"base_url": "https://relay.example", "model": "mock", "protocol": "novelai", "api_key": "relay-secret"})
        with patch("gallery.server.time") as clock, patch("gallery.generator.request", return_value=("application/json", b'{"message":"error relay-secret"}')) as send:
            clock.monotonic.return_value = 1
            response = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "test"})
            self.assertEqual(response.status_code, 502)
            status = self.client.get("/local/generator/status", headers=UI)
            self.assertEqual(status.json()["state"], "failed")
            self.assertIn("密钥已隐藏", status.text)
            self.assertNotIn("relay-secret", status.text)
            clock.monotonic.return_value = 7202
            self.assertEqual(self.client.get("/local/generator/status", headers=UI).json(), {"state": "idle"})
            send.assert_called_once()

    def test_work_mode_rejects_flagged_prompts_before_submission(self):
        self.client.post("/local/work-mode/on", headers=UI)
        with patch("gallery.generator.generate") as send:
            response = self.client.post("/local/generator/generate", headers=UI,
                                        json={"positive_prompt": "rating:explicit"})
            self.assertEqual(response.status_code, 422)
            send.assert_not_called()

    def test_work_mode_also_hides_history_and_previews_after_tagging(self):
        raw = png()
        preview = {"images": [{"raw": raw}], "metadata": {"positive_prompt": "ink"}}
        with patch("gallery.generator.generate", return_value=preview):
            result = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "ink"}).json()
        key = result["previews"][0]["history_id"]
        self.store.add(raw, "test.png", {"tags": ["nsfw"]}, "generated")
        self.client.post("/local/work-mode/on", headers=UI)
        self.assertEqual(self.client.get("/local/generator/status", headers=UI).json()["state"], "hidden")
        self.assertEqual(self.client.get("/local/generator/history", headers=UI).json()["items"], [])
        for path in (f"generator-preview/{result['preview_id']}/0", f"generator-history/{key}/thumb"):
            self.assertEqual(self.client.get("/local/image/" + path).status_code, 404)
        self.client.post("/local/work-mode/off", headers=UI)
        self.assertEqual(self.client.get("/local/generator/status", headers=UI).json()["state"], "ready")
        self.assertEqual(self.client.get(f"/local/image/generator-history/{key}/original").content, raw)

    def test_download_preview_and_history_use_original_bytes_and_check_current_visibility(self):
        folder = Path(self.temp.name) / "图片"
        folder.mkdir()
        self.store.set("download_dir", str(folder))
        raw = png()
        preview = {"images": [{"raw": raw}], "metadata": {"positive_prompt": "ink"}}
        with patch("gallery.generator.generate", return_value=preview):
            batch = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "ink"}).json()
        ticket = batch["preview_id"]
        key = batch["previews"][0]["history_id"]
        targets = [
            ({"kind": "preview", "id": ticket, "index": 0}, f"Lumina-{ticket[:8]}-1.png"),
            ({"kind": "history", "id": key}, f"Lumina-{key[:8]}.png"),
        ]
        for target, name in targets:
            result = self.client.post("/local/save-image", headers=UI, json=target)
            self.assertEqual(result.json(), {"name": name})
            self.assertEqual((folder / name).read_bytes(), raw)
        self.assertEqual(self.store.snapshot()["works"], [])
        self.store.add(raw, "test.png", {"title": "水墨", "tags": ["nsfw"]}, "generated")
        self.client.post("/local/work-mode/on", headers=UI)
        for target, _ in targets:
            self.assertEqual(self.client.post("/local/save-image", headers=UI, json=target).status_code, 404)
        self.client.post("/local/work-mode/off", headers=UI)
        self.client.delete(f"/local/generator/previews/{ticket}", headers=UI)
        self.assertEqual(self.client.post("/local/save-image", headers=UI, json=targets[0][0]).status_code, 404)
        self.assertEqual(self.client.post("/local/save-image", headers=UI, json=targets[1][0]).json()["name"], "水墨.png")

    def test_history_survives_service_restart_and_is_independent_from_gallery(self):
        raw = png()
        preview = {"images": [{"raw": raw, "seed": 0}], "metadata": {"positive_prompt": "original", "style_prompt": "ink"}}
        with patch("gallery.generator.generate", return_value=preview) as send:
            result = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "original"}).json()
            send.assert_called_once()
        key = result["previews"][0]["history_id"]
        self.assertTrue(key)
        self.assertEqual(result["previews"][0]["ext"], "png")
        self.client.delete("/local/generator/previews/" + result["preview_id"], headers=UI)
        self.assertEqual(self.store.snapshot()["works"], [])
        url = "/local/generator/history"
        original = f"/local/image/generator-history/{key}/original"
        with TestClient(create_app(self.temp.name, "hide")) as client:
            self.assertEqual(client.get(url).status_code, 403)
            response = client.get(url, headers=UI)
            self.assertEqual(response.json()["limit"], 100)
            item = response.json()["items"][0]
            self.assertEqual(item["fields"]["seed"], "0")
            self.assertIsNone(item["work_id"])
            self.assertNotIn("raw", item)
            self.assertEqual(client.get(original).content, raw)
            self.assertEqual(client.get(original).headers["cache-control"], "no-store")
            self.assertEqual(client.get(original, headers={"sec-fetch-site": "cross-site"}).status_code, 403)
            fields = {**item["fields"], "title": "雾中", "favorite": True, "tags": ["蓝紫"]}
            saved = client.post(f"{url}/{key}/save", headers=UI, json=fields).json()
            self.assertEqual(saved["title"], "雾中")
            self.assertEqual(saved["source"], "generated")
            self.assertTrue(saved["favorite"])
            self.assertEqual(client.get(url, headers=UI).json()["items"][0]["work_id"], saved["id"])
            self.assertEqual(client.delete(f"{url}/{key}", headers=UI).status_code, 200)
            self.assertEqual(client.get(original).status_code, 404)
            self.assertEqual(client.get(url, headers=UI).json()["items"], [])
            self.assertEqual(self.store.file(saved).read_bytes(), raw)

    def test_next_batch_keeps_history_and_rejects_stale_or_missing_previous(self):
        path = '/local/generator/generate'
        def submit(pid=''):
            return self.client.post(path, headers=UI, json={'positive_prompt': 'sky', 'previous_preview': pid})
        def fake(*a, **kw):
            return {'images': [{'raw': png()}], 'metadata': {'positive_prompt': 'sky'}}
        with patch('gallery.generator.generate', side_effect=fake) as send:
            first = submit().json()
            second = submit(first['preview_id']).json()
            self.assertEqual(len(history.recent(self.store)), 2)
            self.assertEqual(submit(first['preview_id']).status_code, 409)
            history.remove(self.store, second['previews'][0]['history_id'])
            self.assertEqual(submit(second['preview_id']).status_code, 409)
            self.assertEqual(send.call_count, 2)

    def test_history_archive_marks_open_preview_after_reload(self):
        preview = {"images": [{"raw": png(), "seed": 11}], "metadata": {"positive_prompt": "cloud"}}
        with patch("gallery.generator.generate", return_value=preview):
            result = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "cloud"}).json()
        key = result["previews"][0]["history_id"]
        self.assertFalse(result["previews"][0]["archived"])
        url = f"/local/generator/history/{key}"
        saved = self.client.post(url + "/save", headers=UI, json={"title": "白云"}).json()
        current = self.client.get("/local/generator/status", headers=UI).json()
        self.assertTrue(current["previews"][0]["archived"])
        self.client.delete(url, headers=UI)
        current = self.client.get("/local/generator/status", headers=UI).json()
        self.assertIsNone(current["previews"][0]["history_id"])
        self.assertEqual(self.store.snapshot()["works"][0]["id"], saved["id"])

    def test_history_prunes_oldest_files_without_reversing_a_batch(self):
        with patch("gallery.history.LIMIT", 2):
            old = history.record(self.store, [{"raw": png(), "seed": 42}], {})[0]
            history.record(self.store, [{"raw": png(), "seed": n} for n in (9, 10)], {})
        self.assertEqual([entry["fields"]["seed"] for entry in history.recent(self.store)], ["9", "10"])
        self.assertFalse(list((self.store.path / "generation_history").glob(old["id"] + "*")))

    def test_history_write_failure_preserves_preview_and_edited_save(self):
        preview = {"images": [{"raw": png(), "seed": 8}], "metadata": {"positive_prompt": "fox"}}
        with patch("gallery.generator.generate", return_value=preview) as send, \
                patch("gallery.history.record", side_effect=OSError), self.assertLogs("gallery.server", level="WARNING"):
            result = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "fox"}).json()
            send.assert_called_once()
        ticket = result["preview_id"]
        self.assertIsNone(result["previews"][0]["history_id"])
        self.assertEqual(self.app.state.prepare_desktop_exit(), "unsaved")
        self.assertEqual(self.client.get(f"/local/generator/previews/{ticket}", headers=UI).json(), preview["metadata"])
        data = {"preview_id": ticket, "selected_indices": [0], "finish": False, "fields": {"title": " "}}
        self.assertEqual(self.client.post("/local/generator/save", headers=UI, json=data).status_code, 422)
        self.assertEqual(self.store.snapshot()["works"], [])
        data["fields"] = {"title": "小狐狸", "positive_prompt": "red fox", "character_name": "阿橘"}
        for _ in range(2):
            work = self.client.post("/local/generator/save", headers=UI, json=data).json()["works"][0]
            self.assertEqual(work["source"], "generated")
            self.assertEqual(work["title"], "小狐狸")
            self.assertEqual(work["positive_prompt"], "red fox")
        self.assertEqual(len(self.store.snapshot()["works"]), 1)

    def test_library_only_backup_is_supported(self):
        self.store.save_personal_prompt({"name": "Pose", "kind": "pose", "slot": "negative_prompt", "positive_prompt": "looking back"})
        archive = self.store.backup()
        restored_dir = tempfile.TemporaryDirectory()
        self.addCleanup(restored_dir.cleanup)
        restored = Store(restored_dir.name, "hide")
        with archive.open("rb") as stream:
            result = restored.restore(stream)
        self.assertEqual(result["added"], 0)
        self.assertEqual(restored.personal_prompts()[0]["name"], "Pose")
        self.assertEqual(restored.personal_prompts()[0]["slot"], "negative_prompt")

    def test_desktop_exit_blocks_late_paid_submissions(self):
        self.assertIsNone(self.app.state.prepare_desktop_exit())
        with patch("gallery.generator.generate") as send:
            result = self.client.post("/local/generator/generate", headers=UI, json={"positive_prompt": "test"})
            self.assertEqual(result.status_code, 503)
            send.assert_not_called()

    def test_full_backup_preserves_personal_library_and_paired_styles(self):
        image = png()
        self.store.add(image, "sample.png", {"title": "sample"}, "local")
        self.store.save_personal_prompt({"name": "Mina", "kind": "character", "positive_prompt": "silver hair"})
        self.store.save_style({"name": "Soft", "prompt": "soft light", "negative_prompt": "hard shadows"})
        archive = self.store.backup()
        restored_dir = tempfile.TemporaryDirectory()
        self.addCleanup(restored_dir.cleanup)
        restored = Store(restored_dir.name, "hide")
        with archive.open("rb") as stream:
            restored.restore(stream)
        self.assertEqual(restored.personal_prompts()[0]["name"], "Mina")
        self.assertEqual(restored.styles()[0]["negative_prompt"], "hard shadows")

    def test_mcp_tools_use_same_style_and_character_assets(self):
        style = self.store.save_style({"name": "Night", "prompt": "night palette", "negative_prompt": "washed out"})
        self.store.save_personal_prompt({"name": "Ari", "kind": "character", "positive_prompt": "red braid", "negative_prompt": "short hair"})
        self.assertEqual(_dispatch(self.store, None, "list_styles", {})["styles"][0]["name"], style["name"])
        self.assertIn("Ari", _dispatch(self.store, None, "list_characters", {})["characters"])
        with patch("gallery.mcp_stdio.generate", return_value={"works": [], "submitted": True, "automatically_retried": False}) as run:
            _dispatch(self.store, None, "generate_image", {"prompt": "sitting", "style_name": "Night", "character_name": "Ari"})
        data = run.call_args.args[1]
        self.assertEqual(data["style_prompt"], "night palette")
        self.assertEqual(data["negative_prompt"], "short hair, washed out")
        self.assertEqual(data["positive_prompt"], "red braid, sitting")


if __name__ == "__main__":
    unittest.main()
