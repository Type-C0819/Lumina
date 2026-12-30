import io
import tempfile
import unittest

from fastapi.testclient import TestClient
from PIL import Image

from gallery.server import create_app
from gallery.store import Store
from gallery.style_matching import match_style


class StyleVariants(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        app = create_app(directory.name, "hide")
        self.store = app.state.store
        self.client = TestClient(app, headers={"X-Lumina": "gallery"})
        self.addCleanup(self.client.close)
        self.n = 0

    def add(self, prompt, negative="", **extra):
        buf = io.BytesIO()
        self.n += 1
        Image.new("RGB", (64, 64), (self.n, 80, 170)).save(buf, "PNG")
        return self.store.add(
            buf.getvalue(),
            f"{self.n}.png",
            {
                "style_prompt": prompt,
                "negative_prompt": negative,
                **extra,
            },
            "local",
        )

    def preset(self, name, prompt, negative=""):
        return self.store.save_style(
            {"name": name, "prompt": prompt, "negative_prompt": negative}
        )["id"]

    def groups(self):
        return {g["id"]: g for g in self.store.styles()}

    def organize(self, source, **data):
        return self.client.post(
            "/local/styles/organize",
            json={
                "revision": self.store.setting("revision"),
                "source": source,
                **data,
            },
        )

    def test_first_edit_freezes_whole_legacy_group_and_history(self):
        a = self.add("paper, ink", "noise")
        b = self.add("paper, ink", "noise")
        before = self.store.setting("revision")
        (group,) = self.store.styles()
        self.assertTrue(group["implicit"])
        self.assertEqual(self.store.setting("revision"), before)
        self.store.change(
            [a["id"]],
            "edit",
            {"style_prompt": "paper, blue", "negative_prompt": "text"},
        )
        self.assertEqual(self.store.one(b["id"])["style_id"], group["id"])
        self.store.save_style(
            {"name": "新基础", "prompt": "pen", "negative_prompt": "blur"}, group["id"]
        )
        (after,) = self.store.styles()
        self.assertEqual(after["prompt"], "pen")
        self.assertCountEqual(
            [(w["style_prompt"], w["negative_prompt"]) for w in after["works"]],
            [("paper, ink", "noise"), ("paper, blue", "text")],
        )

    def test_new_import_unique_positive_and_multiple_presets(self):
        first = self.add("Watercolor, paper texture", "blur")
        (previous,) = self.store.styles()
        second = self.add(
            "watercolor，\n PAPER_texture,", "text, noise", positive_prompt="unrelated"
        )
        self.assertEqual(second["style_id"], previous["id"])
        self.assertEqual(len(self.groups()[previous["id"]]["works"]), 2)
        self.assertEqual(self.store.one(first["id"])["negative_prompt"], "blur")
        other = self.preset("另一个", "watercolor, paper texture", "flat")
        self.assertEqual(
            self.add("Watercolor, paper texture", "flat")["style_id"], other
        )
        self.assertFalse(self.add("Watercolor, paper texture", "unknown")["style_id"])
        twin = self.preset("同配方", "watercolor, paper texture", "flat")
        self.assertIn(other, self.groups())
        self.assertIn(twin, self.groups())
        self.assertEqual(self.add("oils", "flat", style_id=twin)["style_id"], twin)
        self.assertFalse(self.add("watercolor, paper texture", "flat")["style_id"])

    def test_upload_name_priority_and_temporary_names_never_persist_as_fields(self):
        base = "1.2::artist:willow::, watercolor, soft edges"
        variant = base.replace("1.2", "1.5")
        key = self.preset("柳岸", base, "noise")
        fallback = {"suggested_style_name": "Artist · willow"}
        auto = self.add(variant, "noise", **fallback)
        self.assertEqual((auto["style_id"], auto["style_name"]), (key, "柳岸"))
        self.assertNotIn("suggested_style_name", self.store.one(auto["id"]))
        manual = self.add(base, "text", style_name="自定名称", **fallback)
        self.assertEqual((manual["style_id"], manual["style_name"]), (key, "自定名称"))
        for work in (
            self.add(base, "noise", style_independent=True, **fallback),
            self.add(variant + ", sky", "noise", **fallback),
        ):
            self.assertEqual(work["style_name"], "Artist · willow")
            self.assertFalse(work["style_id"])

    def test_implicit_group_lends_its_name_without_creating_a_preset(self):
        self.add("ink wash, dry brush", style_name="枯笔")
        other = self.add("ink wash, dry brush", suggested_style_name="ink wash · dry brush")
        self.assertEqual(other["style_name"], "枯笔")
        self.assertFalse(other["style_id"])
        (group,) = self.store.styles()
        self.assertTrue(group["implicit"])
        self.assertEqual(group["name"], "枯笔")

    def test_detach_does_not_rebind_even_when_identical_and_after_restore(self):
        key = self.preset("墨", "ink")
        work = self.add("ink", style_id=key)
        self.store.change(
            [work["id"]], "edit", {"style_independent": True, "style_id": ""}
        )
        self.assertFalse(self.groups()[key]["works"])
        self.assertEqual(len(self.groups()), 2)
        self.store.change([work["id"]], "edit", {"negative_prompt": "text"})
        self.assertFalse(self.groups()[key]["works"])
        with tempfile.TemporaryDirectory() as temp:
            restored = Store(temp)
            with self.store.backup().open("rb") as archive:
                restored.restore(archive)
            self.assertEqual(len(restored.styles()), 2)
            self.assertTrue(restored.snapshot()["works"][0]["style_independent"])

    def test_suggestions_ignore_generic_words_and_explain_weight_and_negative(self):
        base = "1.2::artist:mist::, watercolor, soft edges, best quality"
        key = self.preset("薄雾", base, "text, blur")
        data = {
            "prompt": "1.4::artist:mist::, watercolor, soft edges, glow",
            "negative_prompt": "text, logo",
        }
        response = self.client.post("/local/styles/match", json=data)
        self.assertEqual(response.status_code, 200)
        match = response.json()
        self.assertEqual(match["id"], key)
        self.assertFalse(match["auto"])
        self.assertGreaterEqual(match["score"], 80)
        self.assertEqual(match["positive"]["added"], ["glow"])
        self.assertEqual(
            match["positive"]["changed"], ["1.2::artist:mist:: → 1.4::artist:mist::"]
        )
        self.assertEqual(match["negative"]["removed"], ["blur"])
        self.assertEqual(match["negative"]["added"], ["logo"])
        self.assertIsNone(
            match_style(self.store.styles(), "best quality", "text, blur")
        )
        self.assertIsNone(
            match_style(self.store.styles(), base.replace("mist", "fog"), "text, blur")
        )
        self.assertTrue(
            match_style(self.store.styles(), base.replace("1.2", "1.3"), "text, blur")[
                "auto"
            ]
        )
        self.preset("并列", base.replace("1.2", "1.1"), "text, blur")
        self.assertFalse(
            match_style(self.store.styles(), base.replace("1.2", "1.3"), "text, blur")[
                "auto"
            ]
        )

    def test_merge_and_split_are_atomic_reversible_and_preserve_recipes(self):
        main = self.preset("基础", "watercolor", "blur")
        second = self.preset("另一组", "gouache", "dust")
        b = self.add(
            "blue, mist",
            "noise",
            style_id=second,
            params="original",
            positive_prompt="a lake",
        )
        a = self.add("watercolor", "blur", style_id=main)
        self.store.set_style_cover(b["id"])
        before = self.store.styles()
        merged = self.organize(second, target=main).json()
        self.assertEqual(len(self.groups()), 1)
        self.assertEqual(self.store.one(b["id"]), {**b, "style_id": main})
        self.assertEqual(self.groups()[main]["works"][0]["id"], a["id"])
        self.assertEqual(
            self.client.post("/local/styles/undo/" + merged["token"]).status_code, 200
        )
        self.assertEqual(before, self.store.styles())
        self.assertEqual(
            self.organize(second, work_ids=[a["id"]], name="不应拆分").status_code, 422
        )
        self.assertEqual(before, self.store.styles())
        self.organize(second, target=main).raise_for_status()
        result = self.organize(main, work_ids=[b["id"]], name="新组").json()
        self.assertEqual(self.groups()[result["id"]]["prompt"], "blue, mist")
        self.assertEqual(self.store.one(b["id"]), {**b, "style_id": result["id"]})
        self.store.change([b["id"]], "edit", {"favorite": True})
        self.assertEqual(
            self.client.post("/local/styles/undo/" + result["token"]).status_code, 409
        )
        self.assertTrue(self.store.one(b["id"])["favorite"])
        self.store.set("work_mode", "on")
        self.assertEqual(self.organize(result["id"], target=main).status_code, 409)

    def test_only_exact_historical_variants_bind_and_never_break_a_tie(self):
        first = self.preset("春", "spring")
        second = self.preset("秋", "autumn")
        self.add("orange, pen", "dust", style_id=first)
        self.assertEqual(self.add("orange, pen", "dust")["style_id"], first)
        self.add("orange, pen", "dust", style_id=second)
        tied = match_style(self.store.styles(), "orange, pen", "dust")
        self.assertFalse(tied["auto"])
        self.assertIsNone(match_style(self.store.styles(), "orange, pen, red", "dust"))

    def test_split_does_not_claim_an_unrelated_implicit_group(self):
        main = self.preset("手绘", "sketch")
        self.add("sketch", style_id=main)
        unrelated = self.add("comic")
        variant = self.add("comic", style_id=main)
        original = self.store.styles()
        result = self.organize(main, work_ids=[variant["id"]], name="新漫画").json()
        self.assertEqual(len(self.groups()), 3)
        self.assertNotEqual(self.store.one(unrelated["id"])["style_id"], result["id"])
        self.client.post("/local/styles/undo/" + result["token"]).raise_for_status()
        self.assertEqual(self.store.styles(), original)

    def test_trashed_legacy_member_follows_merge_when_restored(self):
        main = self.preset("手绘", "sketch")
        self.add("wash")
        trashed = self.add("wash")
        self.store.change([trashed["id"]], "trash", {})
        group = next(g for g in self.store.styles() if g.get("implicit"))
        self.organize(group["id"], target=main).raise_for_status()
        self.store.change([trashed["id"]], "restore", {})
        self.assertEqual(len(self.groups()[main]["works"]), 2)

    def test_hidden_groups_never_appear_in_suggestions(self):
        key = self.preset("NSFW", "watercolor")
        self.store.set("work_mode", "on")
        response = self.client.post(
            "/local/styles/match", json={"prompt": "watercolor", "compare_id": key}
        )
        self.assertIsNone(response.json())
