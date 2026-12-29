"""Validate and index a picture without ever rewriting its original bytes."""

import io
import json
import re

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_BYTES = 50 * 1024 * 1024
FORMATS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp", "GIF": "gif"}


def _webui(text):
    parts = re.split(r"\n(?=Steps:\s*\d+)", text, maxsplit=1)
    prompts = re.split(r"(?:^|\n)Negative prompt:\s*", parts[0], maxsplit=1)
    result = {"positive_prompt": prompts[0].strip()}
    if len(prompts) > 1:
        result["negative_prompt"] = prompts[1].strip()
    if len(parts) == 2:
        result["params"] = parts[1].strip()
        for k, v in re.findall(r"(?:^|, )([\w ]+): ([^,\n]+)", parts[1]):
            if k in ("Model", "Seed"):
                result[k.lower()] = v.strip()
    return result


def _comfy(nodes):
    # Only traverse links to the sampler; ignore unrelated text like workflow notes.
    def follow(link, key, left=12):
        if isinstance(link, (str, int, float)):
            return str(link)
        if not left or not isinstance(link, list) or not link:
            return ""
        node = nodes.get(str(link[0]), {}).get("inputs", {})
        for name in (key, "conditioning", "model", "value", "text_g", "text_l"):
            if name in node:
                return follow(node[name], key, left - 1)
        return ""

    for node in nodes.values():
        inp = node.get("inputs", {})
        if "positive" in inp and "negative" in inp:
            params = [
                f"{k}: {inp[k]}"
                for k in ("steps", "cfg", "sampler_name", "scheduler", "denoise")
                if k in inp
            ]
            return {
                "positive_prompt": follow(inp["positive"], "text"),
                "negative_prompt": follow(inp["negative"], "text"),
                "model": follow(inp.get("model"), "ckpt_name"),
                "seed": follow(inp.get("seed", inp.get("noise_seed")), "seed"),
                "params": ", ".join(params),
            }
    return {}


def metadata(img):
    info = img.info
    try:
        if info.get("parameters"):
            return _webui(info["parameters"])
        if info.get("prompt"):
            return _comfy(json.loads(info["prompt"]))
        if info.get("Comment"):
            data = json.loads(info["Comment"])

            def base_caption(key):
                block = data.get(key)
                caption = block.get("caption") if isinstance(block, dict) else None
                return caption.get("base_caption", "") if isinstance(caption, dict) else ""

            return {
                "positive_prompt": data.get("prompt") or base_caption("v4_prompt") or info.get("Description", ""),
                "negative_prompt": data.get("uc", base_caption("v4_negative_prompt")),
                "seed": str(data.get("seed", "")),
                "model": info.get("Source", ""),
                "params": ", ".join(
                    f"{k}: {data[k]}"
                    for k in ("steps", "scale", "sampler")
                    if k in data
                ),
            }
        comment = img.getexif().get_ifd(34665).get(37510, b"")
        if isinstance(comment, bytes) and comment:
            text = comment[8:].decode(
                "utf-16-be" if comment.startswith(b"UNICODE") else "utf-8", "ignore"
            )
            if "Steps:" in text:
                return _webui(text)
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        IndexError,
        OSError,
        SyntaxError,
    ):
        pass  # malformed optional metadata must not prevent normal imports
    return {}


def inspect_image(raw, preview=False):
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "单张图片不能超过 50 MB")
    try:
        with Image.open(io.BytesIO(raw), formats=list(FORMATS)) as img:
            if img.width * img.height > 50_000_000 or max(img.size) > 32000:
                raise HTTPException(413, "图片过大，请使用 5000 万像素以内的图片")
            fields = {
                k: v[
                    : 30000
                    if k.endswith("prompt")
                    else (16000 if k == "params" else 240)
                ]
                for k, v in metadata(img).items()
                if isinstance(v, str) and v
            }
            if img.height > img.width * 1.05:
                fields["focus"] = 29
            if preview:
                return fields
            ext = FORMATS[img.format]
            img.load()
            pic = ImageOps.exif_transpose(img)
            w, h = pic.size
            pic.thumbnail((800, 1080), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            pic.save(buf, "WEBP", quality=87, method=4)
            tiny = pic.convert("RGB").resize((80, 80)).quantize(7)
            rgb = tiny.getpalette()
            colors = [
                "#{:02x}{:02x}{:02x}".format(*tuple(rgb[i * 3 : i * 3 + 3]))
                for _, i in sorted(tiny.getcolors(), reverse=True)
            ]
            return (
                {
                    "width": w,
                    "height": h,
                    "size": len(raw),
                    "ext": ext,
                    "colors": colors,
                },
                buf.getvalue(),
                fields,
            )
    except (
        Image.DecompressionBombError,
        UnidentifiedImageError,
        OSError,
        ValueError,
        SyntaxError,
        OverflowError,
        EOFError,
    ) as e:
        raise HTTPException(
            422, "图片损坏或格式不支持，请使用 PNG、JPEG、WebP 或 GIF"
        ) from e
