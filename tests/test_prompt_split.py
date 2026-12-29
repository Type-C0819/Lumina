import io
import itertools
import json
import tempfile
import unittest

from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from gallery import history
from gallery.images import inspect_image
from gallery.prompt_split import Blocks, analyze
from gallery.server import create_app


def style(prompt, name="风格甲", negative="blur"):
    return {"prompt": prompt, "name": name, "id": name, "negative_prompt": negative}


def split(text, styles=(), negative="", lexicon=None):
    return analyze([(text, negative)], styles, lambda _: lexicon or {})[0]


def before(text, proposal):
    cut = proposal["offsets"][proposal["at"]]
    return text.encode("utf-16-le")[: 2 * cut].decode("utf-16-le")


class SplitTest(unittest.TestCase):
    def test_safe_boundaries_preserve_nested_groups_and_unicode(self):
        parts = [
            "🌙",
            "-1.25::ink, blue, {a, b}::",
            r"hero_\(title\)",
            "(cat, [hat, cap]:1.1)",
            r"a\,b",
            "sky",
        ]
        for separator in [", ", "，", ";", "\r\n", "；\n\t"]:
            text = separator.join(parts)
            offsets = Blocks.parse(text).offsets()
            actual = [
                text.encode("utf-16-le")[a * 2 : b * 2].decode("utf-16-le")
                for a, b in itertools.pairwise(offsets)
            ]
            self.assertEqual(actual, [p + separator for p in parts[:-1]] + [parts[-1]])
        for text in [
            "1.2::watercolor, solo, blue",
            "(mist, (cat,hat), yellow",
            "<style>ink, solo, sky",
        ]:
            self.assertEqual(split(text), {"offsets": [0, len(text)]})

    def test_label_and_tag_formats_both_directions(self):
        tagged = (
            "<artist>1.2::artist:sketch::</artist>, <style>ink,\r\n watercolor</style>"
        )
        for text, prefix, reverse in [
            (tagged + "\nsolo", tagged + "\n", False),
            ("single bird, " + tagged, "single bird, ", True),
        ]:
            result = split(text)
            self.assertTrue(result["auto"])
            self.assertEqual(result["reason"], "tagged")
            self.assertEqual(result["reverse"], reverse)
            self.assertEqual(before(text, result), prefix)
        for text in [
            "画风：厚涂，水彩\n主体：青鸟",
            "Subject: lighthouse\nStyle: ink, wash",
        ]:
            self.assertEqual(split(text)["reason"], "labeled")
        self.assertNotIn("at", split("night, <style>soft</style>, clouds"))

    def test_ordered_edge_not_bag_of_words(self):
        saved = [style("red, blue")]
        for text in ["red, cat, blue", "blue, red, sun", "sun, red, blue, cat"]:
            self.assertNotIn("at", split(text, saved))
        text = "red, cat, red, blue"
        result = split(text, saved, "different")
        self.assertTrue(result["reverse"])
        self.assertEqual(before(text, result), "red, cat, ")
        self.assertEqual(result["style_id"], "风格甲")
        self.assertNotIn("at", split("red, blue, cat, red, blue", saved))

    def test_normalization_never_replaces_source_and_negative_only_breaks_ties(self):
        saved = [
            style("ink wash, blue glow"),
            style("ink_wash, Blue Glow", "风格乙", "fog"),
        ]
        text = "Ink_Wash,\r\n  blue glow,, fox, 1.1::cat, dog::"
        result = split(text, saved, "rain")
        self.assertNotIn("style_id", result)
        self.assertTrue(result["auto"])
        self.assertEqual(before(text, result), "Ink_Wash,\r\n  blue glow,, ")
        self.assertEqual(split(text, saved, "fog")["style_id"], "风格乙")
        self.assertEqual(split(text, saved[:1], "rain")["style_id"], "风格甲")

    def test_changed_weight_does_not_bind_or_invent_missing_text(self):
        saved = [
            style("masterpiece, best quality, 1.4::artist:sunshine1::, 2::ink, light::")
        ]
        text = (
            "masterpiece, best_quality, 1.8::artist:sunshine1::,, hero_(story), 1girl"
        )
        result = split(text, saved)
        self.assertEqual(result["reason"], "similar")
        self.assertTrue(result["auto"])
        self.assertNotIn("style_id", result)
        self.assertEqual(before(text, result), text.split("hero")[0])
        weak = split("2::artist:blue::, pink flower", [style("1::artist:blue::")])
        self.assertEqual(weak["reason"], "similar")
        self.assertFalse(weak["auto"])

    def test_saved_variation_is_evidence_not_a_preset_binding(self):
        preset = style("long wash, grains, old paper")
        preset["works"] = [{"style_prompt": "paper glow, grains", "style_name": "纸纹"}]
        result = split("paper glow, grains, new subject", [preset])
        self.assertEqual(result["style_name"], "纸纹")
        self.assertNotIn("style_id", result)
        self.assertTrue(result["auto"])

    def test_new_style_and_dictionary_character_boundary(self):
        style_text = "masterpiece, best quality, 1.3::clean lineart, ink, shading::"
        subject = "hero, 1.5::1girl, blue eyes::, sky"
        text = style_text + ", " + subject
        result = split(text, lexicon={"hero": "character"})
        self.assertTrue(result["auto"])
        self.assertEqual(before(text, result), style_text + ", ")
        text = "scenery, wide shot, city, " + style_text
        result = split(text)
        self.assertTrue(result["reverse"])
        self.assertEqual(before(text, result), "scenery, wide shot, city, ")
        self.assertNotIn(
            "at", split("hero_(story), 1.2::solo, blue::, lights, best quality")
        )
        self.assertNotIn("at", split("masterpiece, best quality, solo, sky"))
        self.assertFalse(split("watercolor, solo")["auto"])

    def test_batch_requires_different_continuations_and_artistic_evidence(self):
        for prefix, expected in [
            ("painterly, clouds, ", True),
            ("solo, painterly, ", False),
            ("best quality, year 2025, ", False),
        ]:
            rows = [(prefix + x, "") for x in ("tree", "castle", "mountain")]
            res = analyze(rows, [], lambda _: {})
            self.assertEqual([r.get("reason") == "batch" for r in res], [expected] * 3)
            self.assertFalse(any(r.get("auto") for r in res))
            self.assertNotIn("reason", analyze(rows[:1] * 3, [], lambda _: {})[0])


def png(**comment):
    buf = io.BytesIO()
    tags = PngImagePlugin.PngInfo()
    if comment:
        tags.add_text("Comment", json.dumps(comment))
    Image.new("RGB", (64, 96)).save(buf, "PNG", pnginfo=tags)
    return buf.getvalue()


class PromptImportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        app = create_app(temp.name)
        self.store = app.state.store
        self.client = TestClient(app, headers={"X-Lumina": "gallery"})
        self.addCleanup(self.client.close)

    def preview(self, raw):
        return self.client.post(
            "/local/preview?recognize=true", files={"file": ("a.png", raw)}
        ).json()

    def test_history_by_bytes_respects_visibility_and_conflicting_records(self):
        raw = png()
        fields = {
            "style_prompt": "ink",
            "positive_prompt": "stars",
            "negative_prompt": "text",
            "seed": "0",
        }
        self.assertEqual(self.preview(raw), {"fields": {"focus": 29}, "history": None})
        history.record(self.store, [{"raw": raw}], fields)
        self.assertEqual(self.preview(raw)["history"], fields)
        self.assertIsNone(self.preview(png(prompt="other"))["history"])
        w = self.store.add(raw, "test.png", {"tags": ["nsfw"]}, "local")
        route = "/local/works/" + w["id"] + "/prompt-preview"
        self.assertEqual(self.client.get(route).json()["history"], fields)
        self.store.set("work_mode", "on")
        self.assertIsNone(self.preview(raw)["history"])
        self.assertEqual(self.client.get(route).status_code, 404)
        self.store.set("work_mode", "off")
        history.record(
            self.store, [{"raw": raw}], {**fields, "style_prompt": "watercolor"}
        )
        self.assertIsNone(self.preview(raw)["history"])

    def test_api_hidden_styles_and_input_limits(self):
        self.store.save_style({"name": "nsfw", "prompt": "secret, template"})
        route = "/local/prompt-splits"
        entry = {"positive_prompt": "secret, template, duck"}
        self.assertEqual(
            self.client.post(route, json={"entries": [entry]}).json()[0]["reason"],
            "known",
        )
        self.store.set("work_mode", "on")
        self.assertNotIn(
            "reason", self.client.post(route, json={"entries": [entry]}).json()[0]
        )
        self.assertEqual(
            self.client.post(route, json={"entries": [entry] * 101}).status_code, 422
        )
        self.assertEqual(
            self.client.post(
                route, json={"entries": [{"positive_prompt": "a" * 30001}]}
            ).status_code,
            422,
        )

    def test_v4_base_caption_fallback_never_doubles_prompts(self):
        tags = {
            "v4_prompt": {"caption": {"base_caption": "base"}},
            "v4_negative_prompt": {"caption": {"base_caption": "neg"}},
        }
        fields = inspect_image(png(**tags), True)
        self.assertEqual(
            (fields["positive_prompt"], fields["negative_prompt"]), ("base", "neg")
        )
        fields = inspect_image(png(prompt="actual", uc="original", **tags), True)
        self.assertEqual(
            (fields["positive_prompt"], fields["negative_prompt"]),
            ("actual", "original"),
        )
