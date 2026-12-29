import gzip
import hashlib
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from gallery.lexicon import Lexicon, Lookup
from gallery.server import create_app
from tools.export_lexicon import export


class LexiconTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.books = self.root / "法典"
        self.tags = self.root / "标签"
        self.books.mkdir()
        (self.tags / "tags").mkdir(parents=True)
        (self.books / "LICENSE.grimoire").write_text("local test", "utf8")
        self.catalog = Lexicon(self.root / "词典", self.books, self.tags)
        self.raw = "NSFW, 1.15::studio light::,\n  blue_silk,"
        self.entries = [
            ["4.5", "成人向 > 灯光", "同名", self.raw],
            ["4.5", "成人向 > 灯光", "同名", self.raw],
            ["5", "成人向 > 灯光", "同名", "evening light"],
            ["5", "其他", "同名", "NSFW, violet"],
            ["5", "普通", "儿童插画", "flowers"],
        ]
        self.recipes = self.books / "grimoire-sfw.json.gz"
        self.recipes.write_bytes(gzip.compress(json.dumps(self.entries).encode()))
        hashes = {}
        for filename, row in [
            (
                "characters.jsonl",
                {
                    "tag": "fictional_hero",
                    "name_cn": "小星",
                    "aliases": ["星辰"],
                    "work_cn": "星空",
                },
            ),
            ("artists.jsonl", {"tag": "artist_a", "name_cn": "画师甲", "category": 1}),
            ("tags/a.jsonl", {"tag": "blue_eyes", "name_cn": "蓝瞳", "category": 0}),
        ]:
            data = json.dumps(row).encode() + b"\n"
            (self.tags / filename).write_bytes(data)
            hashes[filename] = hashlib.sha256(data).hexdigest()
        (self.tags / "manifest.json").write_text(
            json.dumps(
                {
                    "hashes": hashes,
                    "categories": {"4": 1, "1": 1, "0": 1},
                }
            ),
            "utf8",
        )

    def search(self, **query):
        return self.catalog.search(Lookup(**query))

    def test_prompt_lookup_uses_exact_tags_and_does_not_build_missing_catalogue(self):
        tags = {"fictional hero", "artist a", "blue eyes", "artist"}
        self.assertEqual(self.catalog.prompt_kinds(tags), {})
        self.assertFalse(self.catalog.path.exists())
        self.catalog.sync()
        self.assertEqual(self.catalog.prompt_kinds(tags, work_mode=True),
                         {"fictional hero": "character", "artist a": "artist"})

    def test_work_mode_applies_before_paging_and_preserves_bookmarks(self):
        books = self.search(kind="book")["items"]
        saved = [item["uid"] for item in books]
        info = self.catalog.info(work_mode=True)
        self.assertEqual(info["total"], 4)
        self.assertEqual(info["adult_sections"], {})
        self.assertEqual(info["sections"], {"普通": 1})
        self.assertEqual(info["versions"], {"5": 1})
        first = self.catalog.search(Lookup(saved=saved, limit=1), work_mode=True)
        self.assertEqual(first, {"total": 1, "items": [books[-1]]})
        for criteria in ({"kind": "adult"}, {"query": "nsfw"}, {"section": "成人向"}):
            self.assertEqual(self.catalog.search(Lookup(**criteria), work_mode=True)["total"], 0)
        self.assertEqual(self.search(saved=saved)["items"], books)
        self.entries.append(["5", "普通", "风景", "hills"])
        self.recipes.write_bytes(gzip.compress(json.dumps(self.entries).encode()))
        self.catalog.sync()
        self.assertEqual(self.catalog.info(work_mode=True)["total"], 5)

    def test_local_adult_category_raw_text_and_bookmarks_survive_sync(self):
        original = self.recipes.read_bytes()
        info = self.catalog.info()
        self.assertEqual(info["total"], 7)
        self.assertEqual(info["adult_sections"], {"成人向": 2})
        result = self.search(
            kind="adult", section="成人向", version="4.5", query="nsfw"
        )
        self.assertEqual(result["total"], 1)
        recipe = result["items"][0]
        self.assertEqual(recipe["prompt"], self.raw)
        self.assertEqual(self.search(query="NSFW")["total"], 2)
        self.assertEqual(self.search(query="同名")["total"], 3)
        self.assertEqual(self.search(kind="adult", section="其他")["total"], 0)
        self.assertEqual(
            self.search(kind="adult", offset=1, limit=1)["items"][0]["version"], "5"
        )
        self.assertEqual(self.search(kind="adult", query="同名", offset=5)["total"], 2)
        self.assertEqual(self.search(query="blue eyes")["items"][0]["title"], "蓝瞳")
        self.assertEqual(self.search(query="星辰 星空")["items"][0]["title"], "小星")
        self.assertEqual(self.search(query="儿童插画")["total"], 1)
        self.assertEqual(self.search(saved=[])["total"], 0)
        self.catalog.sync()
        self.assertEqual(self.search(saved=[recipe["uid"]])["items"], [recipe])
        self.assertEqual(self.recipes.read_bytes(), original)

    def test_readonly_index_and_failed_sync_keep_previous_catalogue(self):
        info = self.catalog.sync()
        before = self.catalog.path.read_bytes()
        with self.catalog.reader() as db, self.assertRaises(sqlite3.OperationalError):
            db.execute("DELETE FROM metadata")
        with self.catalog.writer:
            with self.assertRaises(HTTPException) as exc:
                self.catalog.sync()
            self.assertEqual(exc.exception.status_code, 409)
            self.assertEqual(self.catalog.info(), info)
        with (self.tags / "tags/a.jsonl").open("ab") as f:
            f.write(b" ")
        with self.assertRaises(HTTPException) as exc:
            self.catalog.sync()
        self.assertEqual(exc.exception.status_code, 422)
        self.assertEqual(self.catalog.path.read_bytes(), before)
        self.assertEqual(self.search(kind="adult")["total"], 2)

    def test_snapshot_first_search_cache_and_optional_tags(self):
        self.catalog.sync()
        original = self.search()
        directory = self.root / "lexicon"
        directory.mkdir()
        export(directory, source_dir=self.catalog.directory)
        self.assertFalse((directory / "catalog.sqlite3").exists())
        tags = directory / "danbooru.jsonl.gz"
        archive = tags.read_bytes()
        tags.unlink()
        cache = self.root / "new-checkout"
        with (
            patch("gallery.lexicon.ROOT", self.root),
            patch.dict(os.environ, {}, clear=True),
        ):
            recipes = Lexicon(cache)
            self.assertFalse(recipes.path.exists())
            # MCP calls search directly, without requesting the UI metadata first.
            self.assertEqual(recipes.search(Lookup())["items"], original["items"][:4])
            self.assertTrue(recipes.path.is_file())
            self.assertEqual(recipes.info()["total"], 4)
            with patch("gallery.lexicon.build_snapshot", side_effect=AssertionError):
                self.assertEqual(Lexicon(cache).info(), recipes.info())
            tags.write_bytes(archive)
            full = Lexicon(cache)
            self.assertNotEqual(full.path, recipes.path)
            self.assertEqual(full.search(Lookup()), original)
            self.assertFalse((cache / "catalog.sqlite3").exists())
            # A manually installed catalogue is not a disposable snapshot cache.
            manual = Lexicon(self.catalog.directory)
            self.assertEqual(manual.path, self.catalog.path)
            with self.assertRaises(HTTPException):
                manual.sync()
            self.assertEqual(manual.search(Lookup()), original)

    def test_broken_snapshot_does_not_replace_working_cache(self):
        self.catalog.sync()
        export(self.catalog.directory)
        with (
            patch("gallery.lexicon.ROOT", self.root),
            patch.dict(os.environ, {}, clear=True),
        ):
            directory = self.root / "lexicon"
            directory.mkdir()
            archive = directory / "grimoire.jsonl.gz"
            archive.write_bytes((self.catalog.directory / archive.name).read_bytes())
            catalog = Lexicon()
            self.assertEqual(catalog.info()["total"], 4)
            before = catalog.path.read_bytes()
            archive.write_bytes(archive.read_bytes()[:-10])
            with self.assertRaises(HTTPException) as error:
                catalog.sync()
            self.assertEqual(error.exception.status_code, 422)
            self.assertEqual(catalog.path.read_bytes(), before)
            self.assertEqual(catalog.info()["total"], 4)
            fresh = Lexicon()
            with self.assertRaises(HTTPException):
                fresh.info()
            self.assertFalse(fresh.path.exists())

    def test_bot_dictionary_search_is_separate_from_artworks(self):
        self.catalog.sync()
        with patch.dict(os.environ, {"LUMINA_LEXICON": str(self.catalog.directory)}):
            app = create_app(self.root / "gallery")
        ui = {"X-Lumina": "gallery"}
        with TestClient(app) as client:
            token = client.post("/local/bot/rotate", headers=ui).json()["token"]
            bot = {"Authorization": f"Bearer {token}"}
            url = "/api/v1/lexicon"
            self.assertEqual(client.get(url).status_code, 401)
            result = client.get(url, headers=bot, params={"query": "蓝瞳", "kind": "general"}).json()
            self.assertEqual(result["total"], 1)
            self.assertEqual(result["items"][0]["prompt"], "blue_eyes")
            self.assertEqual(client.get(url + "?limit=31", headers=bot).status_code, 422)
            self.assertEqual(client.get("/local/lexicon", headers=bot).status_code, 403)
            self.assertEqual(
                client.get("/api/v1/styles", headers=bot).json()["total"], 0
            )
            result = client.post(
                "/local/lexicon/search", headers=ui, json={"kind": "adult"}
            )
            self.assertEqual(result.json()["total"], 2)
            self.assertEqual(result.headers["Cache-Control"], "no-store")
            self.assertEqual(
                client.get(
                    "/local/lexicon", headers={**ui, "Origin": "https://example.org"}
                ).status_code,
                403,
            )
