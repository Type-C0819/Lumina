import base64
import io
import json
import tempfile
import unittest
import urllib.error
import zipfile
from unittest.mock import Mock, patch
from fastapi import HTTPException

from fastapi.testclient import TestClient
from PIL import Image

from gallery import generator
from gallery.mcp_stdio import _dispatch
from gallery.server import create_app
from gallery.store import Store

UI = {"X-Lumina": "gallery"}


def png():
    image = Image.new("RGB", (48, 32), (120, 80, 180))
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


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
        with patch("gallery.generator.urllib.request.build_opener", return_value=opener):
            with self.assertRaises(HTTPException) as caught:
                generator.request("https://relay.example/ai/generate-image", "relay-secret", {"input": "safe"})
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

    def test_library_only_backup_is_supported(self):
        self.store.save_personal_prompt({"name": "Pose", "kind": "pose", "positive_prompt": "looking back"})
        archive = self.store.backup()
        restored_dir = tempfile.TemporaryDirectory()
        self.addCleanup(restored_dir.cleanup)
        restored = Store(restored_dir.name, "hide")
        with archive.open("rb") as stream:
            result = restored.restore(stream)
        self.assertEqual(result["added"], 0)
        self.assertEqual(restored.personal_prompts()[0]["name"], "Pose")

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
        char = self.store.save_personal_prompt({"name": "Ari", "kind": "character", "positive_prompt": "red braid", "negative_prompt": "short hair"})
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
