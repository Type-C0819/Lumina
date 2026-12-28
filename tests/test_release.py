import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from gallery.lexicon import Lexicon
from gallery.server import create_app
from gallery.store import Store


class ReleaseTest(unittest.TestCase):
    def test_fresh_friend_gallery_is_empty_and_existing_choice_is_kept(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            data = root / "data"
            store = Store(data, default_demo="hide")
            snapshot = store.snapshot()
            self.assertEqual(snapshot["works"], [])
            self.assertEqual(snapshot["demo"], "hide")
            self.assertEqual(list((data / "originals").iterdir()), [])
            self.assertEqual(list((data / "thumbnails").iterdir()), [])

            store.set("demo", "show")
            self.assertEqual(Store(data, default_demo="hide").setting("demo"), "show")
            self.assertEqual(Store(root / "source-data").snapshot()["demo"], "auto")
            self.assertEqual(len(Store(root / "source-data").snapshot()["works"]), 24)

            app = create_app(root / "api-data", default_demo="hide")
            with TestClient(app) as client:
                response = client.get(
                    "/local/snapshot", headers={"x-lumina": "gallery"}
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["works"], [])
                self.assertEqual(response.json()["demo"], "hide")

    def test_packaged_lexicon_prefers_local_override_and_reads_embedded_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            exe_dir = root / "app"
            bundle = root / "bundle"
            embedded = bundle / "lexicon"
            embedded.mkdir(parents=True)
            exe_dir.mkdir()
            (embedded / "catalog.sqlite3").write_bytes(b"embedded-catalogue")
            env = {k: v for k, v in os.environ.items() if k != "LUMINA_LEXICON"}
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(sys, "frozen", True, create=True),
                patch.object(sys, "_MEIPASS", str(bundle), create=True),
                patch.object(sys, "executable", str(exe_dir / "Lumina.exe")),
            ):
                catalog = Lexicon()
                self.assertEqual(catalog.directory.resolve(), embedded.resolve())
                self.assertEqual(
                    catalog.writable.resolve(), (exe_dir / "lexicon").resolve()
                )
                self.assertEqual(catalog.path.read_bytes(), b"embedded-catalogue")

                # A catalogue refreshed or installed beside the EXE takes precedence.
                local = exe_dir / "lexicon"
                local.mkdir()
                (local / "catalog.sqlite3").write_bytes(b"local-catalogue")
                self.assertEqual(Lexicon().path.read_bytes(), b"local-catalogue")
                self.assertEqual(Lexicon().directory.resolve(), local.resolve())

                # An explicit directory always wins, even before it exists.
                named = root / "named"
                chosen = Lexicon(named)
                self.assertEqual(chosen.directory, named)
                self.assertEqual(chosen.writable, named)

            with patch.dict(os.environ, {"LUMINA_LEXICON": str(root / "env-dict")}):
                self.assertEqual(Lexicon().directory, root / "env-dict")


if __name__ == "__main__":
    unittest.main()
