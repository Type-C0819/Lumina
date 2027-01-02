import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from gallery.images import inspect_image
from gallery.server import create_app
from gallery.store import ROOT

UI = {"X-Lumina": "gallery"}


def picture(name="demo-1457.webp", **meta):
    pic = Image.open(ROOT / "samples" / name)
    pic.thumbnail((640, 640))
    buf = io.BytesIO()
    tags = PngImagePlugin.PngInfo()
    for k, v in meta.items():
        tags.add_text(k, v)
    pic.save(buf, format="PNG", pnginfo=tags)
    return buf.getvalue()


class GalleryTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.app = create_app(self.directory.name)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.raw = picture(
            parameters="moonlight, stars\nNegative prompt: text, noisy\nSteps: 28, Sampler: DPM++, Seed: 0, Model: Luna"
        )

    def local(self, route, **kwargs):
        return self.client.post("/local/" + route, headers=UI, **kwargs)

    def add(self, raw=None, **fields):
        return self.local(
            "works", files={"file": ("画作一.png", raw or self.raw)}, data=fields
        )

    def bot(self):
        return {"Authorization": "Bearer " + self.local("bot/rotate").json()["token"]}

    def state(self):
        return self.client.get("/local/snapshot", headers=UI).json()

    def test_image_download_directory_persists_and_reset_restores_normal_downloads(self):
        work = self.add(title="山间月色").json()
        image = {"kind": "work", "id": work["id"]}
        self.assertEqual(self.state()["download_dir"], "")
        self.assertEqual(self.local("save-image", json=image).status_code, 409)
        folder = Path(self.directory.name).resolve() / "原图 导出"
        folder.mkdir()
        setting = {"path": f'"{folder}"'}
        self.assertEqual(self.client.post("/local/download-dir", json=setting).status_code, 403)
        self.assertEqual(self.local("download-dir", json=setting).json()["path"], str(folder))
        self.assertEqual(list(folder.iterdir()), [])
        for path in ("relative", str(folder / "missing"), str(folder.parent / "gallery.sqlite3")):
            self.assertEqual(self.local("download-dir", json={"path": path}).status_code, 422)
        with TestClient(create_app(self.directory.name)) as other:
            self.assertEqual(other.get("/local/snapshot", headers=UI).json()["download_dir"], str(folder))
            self.assertEqual(other.post("/local/save-image", json=image).status_code, 403)
            for name in ("山间月色.png", "山间月色 (1).png"):
                response = other.post("/local/save-image", headers=UI, json=image)
                self.assertEqual(response.json(), {"name": name})
                self.assertEqual((folder / name).read_bytes(), self.raw)
        self.assertEqual(self.local("download-dir", json={"path": ""}).status_code, 200)
        self.assertEqual(self.state()["download_dir"], "")
        self.assertEqual(self.local("save-image", json=image).status_code, 409)
        self.assertEqual(self.client.get(f"/local/image/{work['id']}/download").content, self.raw)

    def test_image_download_handles_unsafe_titles_visibility_and_unavailable_folder(self):
        folder = Path(self.directory.name) / "downloads"
        folder.mkdir()
        self.local("download-dir", json={"path": str(folder)})
        work = self.add(title="../CON", tags="NSFW").json()
        image = {"kind": "work", "id": work["id"]}
        self.local("work-mode/on")
        self.assertEqual(self.local("save-image", json=image).status_code, 404)
        self.assertEqual(list(folder.iterdir()), [])
        self.local("work-mode/off")
        existing = folder / "_CON.png"
        existing.write_bytes(b"keep")
        self.assertEqual(self.local("save-image", json=image).json()["name"], "_CON (1).png")
        self.assertEqual(existing.read_bytes(), b"keep")
        self.assertEqual((folder / "_CON (1).png").read_bytes(), self.raw)
        folder.rename(folder.with_name("renamed"))
        self.assertEqual(self.local("save-image", json=image).status_code, 507)
        self.assertFalse(folder.exists())

    def test_work_mode_persists_filters_local_views_and_restores_originals(self):
        safe = self.add(title="海边", negative_prompt="NSFW, nude", style_prompt="ink").json()
        private = self.add(picture(index="1"), title="夜色", tags="ＮＳＦＷ", favorite=True,
                           featured=True, style_prompt="ink", character_name="暗夜旅人").json()
        trash = self.add(picture(index="2"), positive_prompt="1.1::R-18::").json()
        self.local("change", json={"action": "trash", "ids": [trash["id"]]})
        self.local("styles", json={"name": "私藏", "prompt": "rating:explicit"})
        self.local("personal-prompts", json={"name": "隐藏", "positive_prompt": "adult_content"})
        self.local("personal-prompts", json={"name": "保留", "positive_prompt": "sky", "negative_prompt": "nsfw"})
        original = self.state()
        self.assertFalse(original["work_mode"])
        filtered = self.local("work-mode/on").json()
        self.assertTrue(filtered["work_mode"])
        self.assertEqual(filtered["works"], [safe])
        self.assertEqual(len(filtered["styles"]), 1)
        self.assertEqual(filtered["styles"][0]["works"], [safe])
        self.assertEqual(self.client.get("/local/styles", headers=UI).json(), filtered["styles"])
        terms = self.client.get("/local/personal-prompts", headers=UI).json()
        self.assertEqual([t["name"] for t in terms], ["保留"])
        for kind in ("thumb", "original", "download"):
            self.assertEqual(self.client.get(f"/local/image/{private['id']}/{kind}").status_code, 404)
        self.assertEqual(self.client.get(f"/local/image/{safe['id']}/original").content, self.raw)
        with TestClient(create_app(self.directory.name)) as other:
            self.assertEqual(other.get("/local/snapshot", headers=UI).json(), filtered)
        self.assertEqual(self.local("work-mode/off").json()["works"], original["works"])
        self.assertEqual(self.state()["styles"], original["styles"])
        self.assertEqual(len(self.client.get("/local/personal-prompts", headers=UI).json()), 2)

    def test_wall_thumbnail_preserves_bytes_privacy_and_range_requests(self):
        work = self.add(title="缩略图").json()
        url = f"/local/image/{work['id']}/thumb"
        path = Path(self.directory.name) / "thumbnails" / (work["id"] + ".webp")
        expected = path.read_bytes()
        response = self.client.get(url)
        self.assertEqual(response.content, expected)
        self.assertEqual(response.headers["content-type"], "image/webp")
        self.assertEqual(response.headers["cache-control"], "no-store")
        partial = self.client.get(url, headers={"Range": "bytes=0-9"})
        self.assertEqual((partial.status_code, partial.content), (206, expected[:10]))
        path.unlink()
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_metadata_and_persistence(self):
        self.assertEqual(len(self.state()["works"]), 24)
        preview = self.local("preview", files={"file": ("flower.png", self.raw)}).json()
        self.assertEqual(preview["positive_prompt"], "moonlight, stars")
        self.assertEqual(preview["negative_prompt"], "text, noisy")
        self.assertEqual(preview["seed"], "0")
        self.assertEqual(preview["model"], "Luna")
        item = self.add(
            style_prompt="流光, vivid",
            positive_prompt="完整覆盖",
            tags='["远方", "远方", "暗夜"]',
            favorite=True,
        ).json()
        self.assertEqual(item["positive_prompt"], "完整覆盖")
        self.assertEqual(item["tags"], ["远方", "暗夜"])
        self.assertTrue(item["favorite"])
        self.assertEqual(item["title"], "画作一")
        self.assertIn("#", item["colors"][0])
        self.assertEqual(self.state()["works"], [item])
        self.assertEqual(self.add().status_code, 409)
        new = create_app(self.directory.name).state.store
        self.assertEqual(new.one(item["id"]), item)
        self.assertEqual(new.file(item).read_bytes(), self.raw)
        with Image.open(new.file(item, True)) as thumb:
            self.assertEqual(thumb.format, "WEBP")

    def test_style_groups_ignore_line_endings_but_keep_prompt_content(self):
        pairs = [
            ("ink\nwash", "blur\ntext"),
            ("ink\r\nwash", "blur\r\ntext"),
            ("ink\nwash", "blur\nlogo"),
            ("ink\n1.2::wash::", "blur\ntext"),
        ]
        # Simulate a pre-upgrade library: restoring it must NOT apply the new
        # import matcher to existing groups, including negative-only variants.
        store = self.app.state.store
        with store.session(True) as db:
            for i, (positive, negative) in enumerate(pairs):
                store._add(db, picture(index=str(i)), "old.png", {
                    "style_name": "墨绘", "style_prompt": positive, "negative_prompt": negative,
                }, "local", restoring=True)
        preset = self.local("styles", json={
            "name": "墨绘预设", "prompt": "ink\rwash", "negative_prompt": "blur\rtext",
        }).json()
        snapshot = self.state()
        self.assertCountEqual(
            [(w["style_prompt"], w["negative_prompt"]) for w in snapshot["works"]], pairs
        )
        styles = snapshot["styles"]
        self.assertEqual(len(styles), 3)
        group = next(s for s in styles if s["id"] == preset["id"])
        self.assertEqual(len(group["works"]), 2)
        items = self.client.get("/api/v1/styles", headers=self.bot()).json()["items"]
        self.assertCountEqual(
            [(s["style_name"], s["count"]) for s in items],
            [("墨绘预设", 2), ("墨绘", 1), ("墨绘", 1)],
        )

    def test_style_cover_uses_binding_survives_restore_and_skips_hidden_or_deleted_works(self):
        preset = self.local("styles", json={"name": "墨绘", "prompt": "ink", "negative_prompt": "blur"}).json()
        self.assertFalse(self.state()["styles"][0]["works"])
        first = self.add(style_prompt="ink", negative_prompt="blur").json()
        other = self.add(picture(index="other"), style_id=preset["id"], style_prompt="ink, pastel",
                         negative_prompt="blur, noise", title="纸上", tags="NSFW").json()
        def cover():
            styles = self.state()["styles"]
            self.assertEqual(len(styles), 1)
            return styles[0]["works"][0]["id"] if styles[0]["works"] else None

        self.assertEqual(cover(), first["id"])
        pin = "styles/cover/" + other["id"]
        self.assertEqual(self.local(pin).status_code, 200)
        self.assertEqual(cover(), other["id"])
        self.client.put("/local/styles/" + preset["id"], headers=UI, json={**preset, "name": "墨绘二"})
        self.assertEqual(cover(), other["id"])
        response = self.client.get("/api/v1/styles", headers=self.bot()).json()
        self.assertEqual(response["items"][0]["work_id"], other["id"])
        self.assertEqual(response["items"][0]["count"], 2)
        self.local("work-mode/on")
        self.assertEqual(cover(), first["id"])
        self.assertEqual(self.local(pin).status_code, 404)
        self.local("work-mode/off")
        self.assertEqual(cover(), other["id"])
        with tempfile.TemporaryDirectory() as temp:
            restored = create_app(temp).state.store
            with self.app.state.store.backup().open("rb") as archive:
                restored.restore(archive)
            copy = restored.styles()[0]["works"][0]
            self.assertNotEqual(copy["id"], other["id"])
            self.assertEqual(copy["title"], "纸上")
        self.local("change", json={"action": "trash", "ids": [other["id"]]})
        self.assertEqual(cover(), first["id"])
        self.assertEqual(self.local(pin).status_code, 404)
        self.local("change", json={"action": "trash", "ids": [first["id"]]})
        self.assertIsNone(cover())
        self.local("change", json={"action": "restore", "ids": [other["id"]]})
        self.assertEqual(cover(), other["id"])

    def test_cover_can_promote_an_implicit_group_but_requires_a_real_style(self):
        work = self.add(style_prompt="oils").json()
        response = self.local("styles/cover/" + work["id"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.state()["styles"][0]["id"], response.json()["id"])
        self.assertEqual(self.local("styles/cover/demo-1034").status_code, 404)
        empty = self.add(picture(index="empty")).json()
        self.assertEqual(self.local("styles/cover/" + empty["id"]).status_code, 422)

    def test_same_title_is_not_identity(self):
        title = "月见"
        first = self.add(
            title=f" {title} ", style_prompt="ink", style_name="墨绘"
        ).json()
        raw = picture("demo-1554.webp")
        headers = self.bot()
        second = self.client.post(
            "/api/v1/works",
            headers=headers,
            files={"file": ("画作一.png", raw)},
            data={"title": title, "style_prompt": "pastel", "style_name": "粉彩"},
        ).json()
        ids = [first["id"], second["id"]]
        self.assertNotEqual(*ids)
        store = create_app(self.directory.name).state.store
        self.assertEqual(len(store.snapshot()["works"]), 2)
        self.assertEqual(store.file(first).read_bytes(), self.raw)
        self.assertEqual(store.file(second).read_bytes(), raw)
        names = [
            self.client.get(f"/local/image/{key}/download").headers[
                "content-disposition"
            ]
            for key in ids
        ]
        self.assertNotEqual(*names)
        works = self.client.get(
            "/api/v1/works", params={"q": title}, headers=headers
        ).json()["items"]
        self.assertCountEqual([w["style_prompt"] for w in works], ["ink", "pastel"])
        self.assertEqual(
            self.client.get("/api/v1/styles", headers=headers).json()["total"], 2
        )
        self.assertEqual(self.add(title="不同名字").status_code, 409)
        for name in ["另一个角色", title]:
            self.local(
                "change", json={"ids": [second["id"]], "fields": {"title": name}}
            )
            self.assertEqual(store.one(first["id"]), first)
            self.assertEqual(store.one(second["id"])["title"], name)
        ticket = self.local("backup").json()["ticket"]
        archive = self.client.get("/local/download/" + ticket).content
        with tempfile.TemporaryDirectory() as tmp:
            restored = create_app(tmp).state.store
            self.assertEqual(restored.restore(io.BytesIO(archive))["added"], 2)
            self.assertCountEqual(
                [(w["title"], w["style_prompt"]) for w in restored.snapshot()["works"]],
                [(title, "ink"), (title, "pastel")],
            )

    def test_legacy_title_is_not_a_character(self):
        old = self.add(title="旧角色标题").json()
        store = self.app.state.store
        with store.session(True) as db:
            db.execute(
                "UPDATE works SET payload=json_remove(payload,'$.character_name')"
            )
        self.assertEqual(self.state()["works"][0]["character_name"], "")
        self.assertEqual(store.one(old["id"]), old)
        headers = self.bot()
        item = self.client.get("/api/v1/works/" + old["id"], headers=headers).json()
        self.assertEqual(item["character_name"], "")
        self.assertEqual(item["title"], old["title"])
        self.assertTrue(all(not w["character_name"] for w in store.samples.values()))
        with store.session() as db:
            raw = db.execute("SELECT payload FROM works").fetchone()[0]
            self.assertNotIn("character_name", json.loads(raw))
        self.assertEqual(
            self.add(picture("demo-1063.webp"), character_name="角色").json()[
                "character_name"
            ],
            "角色",
        )
        store.change([old["id"]], "edit", {"title": "新标题"})
        self.assertEqual(store.one(old["id"])["character_name"], "")

    def test_character_matching_and_bot(self):
        first = self.add(title="午后", character_name="  望月千夏  ").json()
        headers = self.bot()
        self.assertEqual(first["character_name"], "望月千夏")

        def upload(sample, name, **fields):
            return self.client.post(
                "/api/v1/works",
                headers=headers,
                files={
                    "file": (
                        "bot.webp",
                        (ROOT / f"samples/demo-{sample}.webp").read_bytes(),
                    )
                },
                data={"title": "夜晚", "character_name": name, **fields},
            )

        work = upload(1063, "千夏").json()
        self.assertEqual((work["title"], work["character_name"]), ("夜晚", "望月千夏"))
        self.assertEqual(upload(1094, "神谷千夏").json()["character_name"], "神谷千夏")
        self.assertEqual(upload(1139, "千夏").json()["character_name"], "千夏")
        self.assertEqual(
            upload(1145, "望月", character_auto="false").json()["character_name"],
            "望月",
        )
        self.assertEqual(upload(1155, "星" * 241).status_code, 422)
        self.assertEqual(upload(1155, "星", character_auto="nope").status_code, 422)
        for query, count in [
            ({"q": "千夏"}, 4),
            ({"character_name": "望月 千夏"}, 2),
            ({"character_name": "千夏"}, 4),
        ]:
            listing = self.client.get(
                "/api/v1/works", headers=headers, params=query
            ).json()
            self.assertEqual(listing["total"], count)
        store = self.app.state.store
        store.change([work["id"]], "edit", {"character_name": "神谷"})
        self.assertEqual(store.one(work["id"])["character_name"], "神谷千夏")
        store.change([work["id"]], "edit", {"character_name": "   "})
        self.assertEqual(store.one(work["id"])["character_name"], "")
        store.change([first["id"]], "trash", {})
        self.assertEqual(upload(1155, "月千").json()["character_name"], "月千")
        store.change([first["id"]], "restore", {})
        # Restoring an explicitly short name must never reinterpret it.
        archive = store.backup()
        with tempfile.TemporaryDirectory() as tmp:
            restored = create_app(tmp).state.store
            with archive.open("rb") as stream:
                restored.restore(stream)

            def names(db):
                return sorted(
                    (w["title"], w["character_name"]) for w in db.snapshot()["works"]
                )

            self.assertEqual(names(store), names(restored))

    def test_character_preview(self):
        def match(*names):
            res = self.local(
                "characters/match", json={"entries": [{"name": s} for s in names]}
            )
            self.assertEqual(res.status_code, 200)
            return res.json()

        self.add(character_name="Alice · Winter")
        for value in ["ｗｉＮＴＥＲ", "alice_winter", "Alice Wniter", "ALICE WINTR"]:
            self.assertEqual(match(value)[0]["name"], "Alice · Winter")
        self.assertEqual(
            match("w")[0], {"name": "w", "suggestions": ["Alice · Winter"]}
        )
        self.assertEqual(
            [m["name"] for m in match("千夏", "望月千夏")], ["望月千夏"] * 2
        )
        result = match("千夏", "望月千夏", "神谷千夏")[0]
        self.assertEqual(result["name"], "千夏")
        self.assertCountEqual(result["suggestions"], ["望月千夏", "神谷千夏"])
        self.assertEqual(match("望月千霞", "望月千夏")[0]["name"], "望月千霞")

        result = match("春野明日香", "冬野明日香", "明日香")
        self.assertEqual(
            [item["name"] for item in result], ["春野明日香", "冬野明日香", "明日香"]
        )
        self.assertEqual(len(result[-1]["suggestions"]), 2)

    def test_metadata_formats(self):
        nodes = {
            "a": {
                "inputs": {
                    "positive": ["b", 0],
                    "negative": ["c", 0],
                    "seed": 0,
                    "steps": 20,
                    "model": ["m", 0],
                }
            },
            "b": {"inputs": {"text": "waterfall"}},
            "c": {"inputs": {"text": "blurry"}},
            "m": {"inputs": {"ckpt_name": "Base.safetensors"}},
        }
        a = inspect_image(picture(prompt=json.dumps(nodes)), True)
        self.assertEqual(a["positive_prompt"], "waterfall")
        self.assertEqual(a["negative_prompt"], "blurry")
        self.assertEqual(a["model"], "Base.safetensors")
        b = inspect_image(
            picture(Comment=json.dumps({"prompt": "castle", "uc": "blur", "seed": 72})),
            True,
        )
        self.assertEqual(b["negative_prompt"], "blur")
        self.assertEqual(b["seed"], "72")
        self.assertEqual(inspect_image(picture(prompt="{"), True), {"focus": 29})

    def test_edit_and_trash(self):
        first = self.add().json()
        second = self.add((ROOT / "samples/demo-1063.webp").read_bytes()).json()
        ids = [first["id"], second["id"]]

        def change(action, fields=None):
            return self.local(
                "change", json={"ids": ids, "action": action, "fields": fields or {}}
            )

        self.assertEqual(change("purge").status_code, 400)
        self.assertEqual(
            change("edit", {"featured": True, "style_name": "夜色"}).status_code, 200
        )
        self.assertEqual(change("tag", {"tags": ["水彩", "夜色"]}).status_code, 200)
        self.assertTrue(
            all(
                w["tags"] == ["水彩", "夜色"] and w["featured"]
                for w in self.state()["works"]
            )
        )
        self.assertEqual(change("trash").status_code, 200)
        self.assertEqual(self.add().status_code, 409)
        self.assertEqual(change("restore").status_code, 200)
        self.assertFalse(any(w.get("deleted_at") for w in self.state()["works"]))
        change("trash")
        change("purge")
        self.assertFalse(list(self.app.state.store.originals.iterdir()))
        self.local("demo/hide")
        self.assertEqual(self.state()["works"], [])

    def test_bot_prompt_and_character_search(self):
        headers = self.bot()
        for route in ("prompts", "characters"):
            self.assertEqual(self.client.get("/api/v1/" + route).status_code, 401)
        self.add(character_name="Alice")
        for name, kind in [("Alice", "character"), ("Alina", "character"), ("Alps", "scene")]:
            self.local("personal-prompts", json={"name": name, "kind": kind, "positive_prompt": "sky"})
        data = self.client.get("/api/v1/characters?query=AL&offset=1&limit=1", headers=headers).json()
        self.assertEqual(data, {"total": 2, "items": ["Alina"]})
        data = self.client.get("/api/v1/prompts?query=sky&kind=scene", headers=headers).json()
        self.assertEqual([item["name"] for item in data["items"]], ["Alps"])

    def test_bot_contract(self):
        api = "/api/v1/"
        c = self.client
        self.assertEqual(c.get(api + "styles").status_code, 401)
        headers = self.bot()
        self.assertEqual(c.get(api + "styles", headers=headers).json()["items"], [])
        for i, raw in enumerate(
            [self.raw, (ROOT / "samples/demo-1063.webp").read_bytes()]
        ):
            response = c.post(
                api + "works",
                headers=headers,
                files={"file": ("星空.png", raw)},
                data={
                    "style_prompt": "blue ink",
                    "style_name": "青蓝",
                    "negative_prompt": "bad anatomy, low quality",
                    "title": str(i),
                    "tags": "夜景, 星空",
                },
            )
            self.assertEqual(response.status_code, 201, response.text)
            item = response.json()
            self.assertEqual(item["source"], "bot")
            endpoint = api + "works/" + item["id"]
            self.assertEqual(
                c.get(endpoint + "/original", headers=headers).content, raw
            )
            self.assertEqual(c.get(endpoint, headers=headers).json()["title"], str(i))
        self.assertEqual(
            c.get(api + "styles?q=青蓝", headers=headers).json()["items"][0]["count"], 2
        )
        self.assertEqual(
            c.get(api + "works?limit=1&offset=1&tag=星空", headers=headers).json()[
                "items"
            ][0]["title"],
            "0",
        )
        self.local("change", json={"ids": [item["id"]], "action": "trash"})
        self.assertEqual(c.get(endpoint, headers=headers).status_code, 404)
        self.assertEqual(
            c.get(api + "styles", headers=headers).json()["items"][0]["count"], 1
        )
        latest = self.bot()
        self.assertEqual(c.get(api + "works", headers=headers).status_code, 401)
        self.local("bot/disable")
        self.assertEqual(c.get(api + "styles", headers=latest).status_code, 401)
        self.assertFalse(self.state()["bot"])

    def test_invalid_files_and_fields(self):
        self.assertEqual(self.add(b"invalid image").status_code, 422)
        self.assertEqual(self.add(title="a" * 300).status_code, 422)
        self.assertEqual(self.add(tags="[").status_code, 422)
        self.assertEqual(self.add(tags="a" * 70).status_code, 422)
        self.assertEqual(
            self.local(
                "restore", files={"file": ("bad.zip", b"bad backup")}
            ).status_code,
            400,
        )
        self.assertEqual(self.local("backup").status_code, 400)

    def test_backup_roundtrip(self):
        self.bot()
        a = self.add(
            title="山川",
            negative_prompt="光栅",
            notes="暮色🌸",
            style_prompt="ink",
            featured=True,
        ).json()
        b = self.add((ROOT / "samples/demo-1063.webp").read_bytes(), title="春").json()
        self.local("demo/show")
        self.assertEqual(len(self.state()["works"]), 26)
        ticket = self.local("backup", json=[a["id"]]).json()["ticket"]
        backup = self.client.get("/local/download/" + ticket).content
        self.assertEqual(self.client.get("/local/download/" + ticket).status_code, 404)
        with zipfile.ZipFile(io.BytesIO(backup)) as z:
            self.assertEqual(len(z.namelist()), 2)
            info = json.loads(z.read("lumina.json"))
            self.assertNotIn("token", info)
            self.assertEqual(z.read(info["works"][0]["file"]), self.raw)
        with tempfile.TemporaryDirectory() as tmp, TestClient(create_app(tmp)) as other:

            def restore(raw):
                return other.post(
                    "/local/restore", headers=UI, files={"file": ("a.zip", raw)}
                )

            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as bad:
                bad.writestr(info["works"][0]["file"], self.raw)
                info["works"].append({"file": "missing"})
                bad.writestr("lumina.json", json.dumps(info))
            self.assertEqual(restore(buf.getvalue()).status_code, 400)
            self.assertEqual(len(list((Path(tmp) / "originals").iterdir())), 0)
            self.assertEqual(restore(backup).json(), {"added": 1, "skipped": 0})
            self.assertEqual(restore(backup).json(), {"added": 0, "skipped": 1})
            new = other.get("/local/snapshot", headers=UI).json()["works"][0]
            for k in (
                "title",
                "created_at",
                "notes",
                "style_prompt",
                "negative_prompt",
                "featured",
                "seed",
                "model",
            ):
                self.assertEqual(a[k], new[k])
        self.assertEqual(self.state()["works"][0]["id"], b["id"])


if __name__ == "__main__":
    unittest.main()
