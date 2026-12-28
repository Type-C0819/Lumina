import json
import os
import secrets
import sys
import threading
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from .characters import character_key, character_names, match_character
from .images import MAX_BYTES, inspect_image
from . import generator
from .lexicon import Lexicon, Lookup
from .store import ROOT, Store, digest


class Change(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=50000)
    action: Literal["edit", "tag", "trash", "restore", "purge"] = "edit"
    fields: dict = Field(default_factory=dict)
    character_auto: bool = True


class CharacterInput(BaseModel):
    name: str = Field(max_length=240)
    auto: bool = True


class CharacterPreview(BaseModel):
    exclude_id: str = ""
    entries: list[CharacterInput] = Field(max_length=100)


class PersonalPromptInput(BaseModel):
    name: str = Field(max_length=160)
    kind: str = Field("custom", max_length=24)
    positive_prompt: str = Field("", max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    aliases: str = Field("", max_length=1000)
    notes: str = Field("", max_length=4000)
    id: str = Field("", max_length=64)


class StyleInput(BaseModel):
    name: str = Field(max_length=120)
    prompt: str = Field(max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    id: str = Field("", max_length=64)


class GeneratorConfigInput(BaseModel):
    base_url: str = Field("", max_length=2000)
    model: str = Field("", max_length=256)
    api_key: str = Field("", max_length=4096)
    protocol: Literal["openai", "novelai"] = "openai"
    clear_key: bool = False
    response_format: Literal["auto", "b64_json", "url"] = "auto"


class GeneratorSaveInput(BaseModel):
    preview_id: str = Field(min_length=24, max_length=64)
    selected_indices: list[int] = Field(min_length=1, max_length=4)


class GeneratorInput(BaseModel):
    model: str = Field("", max_length=256)
    style_name: str = Field("", max_length=120)
    style_prompt: str = Field("", max_length=30000)
    positive_prompt: str = Field("", max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    character_name: str = Field("", max_length=240)
    size: str = Field("1024x1024", max_length=32)
    n: int = Field(1, ge=1, le=4)
    seed: str = Field("", max_length=32)
    steps: int | None = Field(None, ge=1, le=200)
    scale: float | None = Field(None, ge=0, le=100)


def create_app(path=None, default_demo="auto"):
    db = Store(path or os.getenv("LUMINA_DATA") or ROOT / "data", default_demo)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = db
    catalog = Lexicon()
    downloads: dict[str, Path] = {}
    pending_generations: dict[str, dict] = {}
    pending_lock = threading.RLock()
    download_lock = threading.Lock()

    def release(ticket):
        with download_lock:
            return downloads.pop(ticket, None)

    def expire(ticket):
        path = release(ticket)
        if path:
            path.unlink(missing_ok=True)

    @app.middleware("http")
    async def protect(req: Request, call_next):
        host = req.headers.get("host", "")
        url = req.url.path
        if host.split(":")[0] not in ("127.0.0.1", "localhost", "testserver"):
            return JSONResponse({"detail": "仅限本机访问"}, 403)
        if (
            req.headers.get("origin", "http://" + host) != "http://" + host
            or req.headers.get("sec-fetch-site") == "cross-site"
        ):
            return JSONResponse({"detail": "不允许跨站访问"}, 403)
        if url.startswith("/api/"):
            auth = req.headers.get("authorization", "")
            expected = db.setting("token")
            if (
                not expected
                or not auth.startswith("Bearer ")
                or not secrets.compare_digest(expected, digest(auth[7:].encode()))
            ):
                return JSONResponse(
                    {"detail": "请启用接口并提供有效的 Bearer 密钥"}, 401
                )
        elif url.startswith("/local/") and not url.startswith(
            ("/local/image/", "/local/download/")
        ):
            if req.headers.get("x-lumina") != "gallery":
                return JSONResponse({"detail": "仅供画廊页面使用"}, 403)
        result = await call_next(req)
        result.headers["X-Content-Type-Options"] = "nosniff"
        result.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        result.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
        )
        result.headers["Cache-Control"] = (
            "private, max-age=86400"
            if url.startswith(("/assets/", "/fonts/", "/local/image/"))
            and not url.startswith("/local/image/generator-preview/")
            else "no-store"
        )
        return result

    @app.exception_handler(OSError)
    async def file_error(request: Request, error: OSError):
        return JSONResponse(
            {"detail": "存储失败，请检查画廊目录的写入权限和可用磁盘空间"}, 507
        )

    @app.get("/health")
    def health():
        return {"service": "lumina-gallery", "version": 1}

    @app.get("/local/snapshot")
    def snapshot():
        data = db.snapshot()
        data["styles"] = db.styles()
        return data

    @app.get("/local/revision")
    def revision():
        return db.setting("revision")

    @app.get("/local/lexicon")
    def lexicon():
        return catalog.info()

    @app.get("/local/personal-prompts")
    def personal_prompts(q: str = "", kind: str = ""):
        return db.personal_prompts(q[:200], kind[:24])

    @app.post("/local/personal-prompts")
    def add_personal_prompt(data: PersonalPromptInput):
        return db.save_personal_prompt(data.model_dump(exclude={"id"}))

    @app.put("/local/personal-prompts/{key}")
    def update_personal_prompt(key: str, data: PersonalPromptInput):
        return db.save_personal_prompt(data.model_dump(exclude={"id"}), key)

    @app.delete("/local/personal-prompts/{key}")
    def delete_personal_prompt(key: str):
        return db.delete_personal_prompt(key)

    @app.get("/local/styles")
    def styles():
        return db.styles()

    @app.post("/local/styles")
    def add_style(data: StyleInput):
        return db.save_style(data.model_dump(exclude={"id"}))

    @app.put("/local/styles/{key}")
    def update_style(key: str, data: StyleInput):
        return db.save_style(data.model_dump(exclude={"id"}), key)

    @app.delete("/local/styles/{key}")
    def delete_style(key: str):
        return db.delete_style(key)

    @app.get("/local/mcp/info")
    def mcp_info():
        if getattr(sys, "frozen", False):
            command = str(Path(sys.executable).resolve())
            args = ["--mcp"]
            cwd = str(Path(sys.executable).resolve().parent)
        else:
            command = sys.executable
            args = [str(ROOT / "start.py"), "--mcp"]
            cwd = str(ROOT)
        return {"command": command, "args": args, "cwd": cwd}

    @app.get("/local/generator/config")
    def generator_config():
        return generator.public_config(generator.config_of(db))

    @app.post("/local/generator/config")
    def save_generator_config(data: GeneratorConfigInput):
        return generator.save_config(db, data.model_dump())

    @app.post("/local/generator/models")
    async def generator_models(data: dict | None = None):
        body = data or {}
        base = str(body.get("base_url", ""))[:2000]
        protocol = str(body.get("protocol", ""))[:24] or None
        return await run_in_threadpool(generator.list_models, db, base, protocol)

    @app.post("/local/generator/generate")
    async def generate_image(data: GeneratorInput):
        result = await run_in_threadpool(generator.generate, db, data.model_dump(), True)
        preview_id = secrets.token_urlsafe(24)
        entry = {**result, "created": __import__("time").monotonic(), "saved": {}}
        with pending_lock:
            now = __import__("time").monotonic()
            for key in [key for key, value in pending_generations.items() if now - value["created"] > 7200]:
                pending_generations.pop(key, None)
            pending_generations[preview_id] = entry
            total = sum(sum(len(item["raw"]) for item in value["images"]) for value in pending_generations.values())
            while total > 256 * 1024 * 1024 and len(pending_generations) > 1:
                oldest = min(pending_generations, key=lambda key: pending_generations[key]["created"])
                removed = pending_generations.pop(oldest)
                total -= sum(len(item["raw"]) for item in removed["images"])
        return {"preview_id": preview_id, "previews": [{"index": i, "seed": image.get("seed")} for i, image in enumerate(result["images"])], "submitted": True, "automatically_retried": False}

    @app.get("/local/image/generator-preview/{preview_id}/{index}")
    def generator_preview_image(preview_id: str, index: int):
        with pending_lock:
            entry = pending_generations.get(preview_id)
            if not entry or __import__("time").monotonic() - entry["created"] > 7200:
                pending_generations.pop(preview_id, None)
                raise HTTPException(404, "候选图已失效，请重新生成")
            if index < 0 or index >= len(entry["images"]):
                raise HTTPException(404, "候选图不存在")
            raw = entry["images"][index]["raw"]
        mime = "image/png" if raw.startswith(b"\x89PNG\r\n\x1a\n") else "image/webp" if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP" else "image/jpeg"
        return Response(raw, media_type=mime, headers={"Cache-Control": "no-store"})

    @app.post("/local/generator/save")
    def save_generator_previews(data: GeneratorSaveInput):
        selected = sorted(set(data.selected_indices))
        with pending_lock:
            entry = pending_generations.get(data.preview_id)
            if not entry or __import__("time").monotonic() - entry["created"] > 7200:
                pending_generations.pop(data.preview_id, None)
                raise HTTPException(404, "候选图已失效，请重新生成")
            if any(index < 0 or index >= len(entry["images"]) for index in selected):
                raise HTTPException(422, "候选图序号无效")
            works = []
            for index in selected:
                work = entry["saved"].get(index)
                if work is None:
                    work = generator.archive_images(db, entry["images"], entry["metadata"], [index])[0]
                    entry["saved"][index] = work
                works.append(work)
            pending_generations.pop(data.preview_id, None)
        return {"works": works}

    @app.delete("/local/generator/previews/{preview_id}")
    def discard_generator_previews(preview_id: str):
        with pending_lock:
            existed = pending_generations.pop(preview_id, None) is not None
        return {"discarded": existed}

    @app.post("/local/lexicon/sync")
    def sync_lexicon():
        return catalog.sync()

    @app.post("/local/lexicon/search")
    def search_lexicon(data: Lookup):
        return catalog.search(data)

    @app.post("/local/preview")
    def preview(file: UploadFile):
        return inspect_image(file.file.read(MAX_BYTES + 1), preview=True)

    @app.post("/local/characters/match")
    def match_characters(data: CharacterPreview):
        with db.session() as conn:
            names = character_names(conn, data.exclude_id)
        # Full names in the same batch can complete shorter entries in any order.
        result = [None] * len(data.entries)
        order = sorted(
            range(len(data.entries)),
            key=lambda i: -len(character_key(data.entries[i].name)),
        )
        for index in order:
            item = data.entries[index]
            name = item.name.strip()
            match = (
                match_character(name, names)
                if item.auto
                else {"name": name, "suggestions": []}
            )
            if match["name"]:
                names[match["name"]] = character_key(match["name"])
            result[index] = match
        return result

    @app.post("/local/works", status_code=201)
    @app.post("/api/v1/works", status_code=201)
    async def upload(request: Request):
        async with request.form(max_files=1, max_fields=30) as form:
            file = form.get("file")
            if not hasattr(file, "read"):
                raise HTTPException(422, "请在 file 字段上传一张图片")
            raw = await file.read(MAX_BYTES + 1)
            fields = {k: v for k, v in form.items() if k != "file"}
            auto = str(fields.pop("character_auto", "true")).strip().lower()
            if auto not in ("true", "false", "1", "0"):
                raise HTTPException(422, "character_auto 应为 true 或 false")
            source = "bot" if request.url.path.startswith("/api/") else "local"
            return await run_in_threadpool(
                db.add,
                raw,
                file.filename or "未命名",
                fields,
                source,
                character_auto=auto in ("true", "1"),
            )

    @app.post("/local/change")
    def change(data: Change):
        db.change(data.ids, data.action, data.fields, data.character_auto)
        return {"ok": True}

    @app.post("/local/demo/{mode}")
    def demo(mode: Literal["auto", "show", "hide"]):
        db.set("demo", mode)
        return {"ok": True}

    @app.post("/local/bot/{action}")
    def token(action: Literal["rotate", "disable"]):
        return db.rotate(action == "rotate")

    @app.post("/local/backup")
    def backup(ids: list[str] | None = None):
        path = db.backup(set(ids) if ids else None)
        ticket = secrets.token_urlsafe(24)
        with download_lock:
            downloads[ticket] = path
        timer = threading.Timer(300, expire, args=[ticket])
        timer.daemon = True
        timer.start()
        return {"ticket": ticket}

    @app.get("/local/download/{ticket}")
    def download(ticket: str):
        path = release(ticket)
        if not path:
            raise HTTPException(404, "下载链接已失效，请重新导出")
        return FileResponse(
            path,
            filename=f"Lumina-{date.today()}.zip",
            background=BackgroundTask(path.unlink, missing_ok=True),
        )

    @app.post("/local/restore")
    def restore(file: UploadFile):
        return db.restore(file.file)

    @app.get("/local/image/{key}/{kind}")
    @app.get("/api/v1/works/{key}/{kind}")
    def media(
        request: Request, key: str, kind: Literal["original", "thumb", "download"]
    ):
        w = db.one(key, request.url.path.startswith("/api/"))
        path = db.file(w, kind == "thumb")
        if not path.is_file():
            raise HTTPException(404, "未找到对应图片文件")
        return FileResponse(
            path, filename=db.download_name(w) if kind == "download" else None
        )

    @app.get("/api/v1/works/{key}")
    def one(key: str):
        return db.one(key, True)

    @app.get("/api/v1/works")
    @app.get("/api/v1/styles")
    def api_list(
        request: Request,
        q: str = "",
        tag: str = "",
        character_name: str = Query("", max_length=240),
        favorite: bool | None = None,
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
    ):
        with db.session() as conn:
            works = db.rows(conn)
        character = character_key(character_name)
        works = [
            w
            for w in works
            if not w.get("deleted_at")
            and (favorite is None or w["favorite"] == favorite)
            and (not tag or tag in w["tags"])
            and (not character or character in character_key(w["character_name"]))
        ]
        if request.url.path.endswith("styles"):
            groups = {}
            for w in works:
                if not w["style_prompt"]:
                    continue
                positive = w["style_prompt"].strip()
                negative = w["negative_prompt"].strip()
                k = (positive, negative)
                g = groups.setdefault(
                    k,
                    {
                        "style_name": w["style_name"] or w["title"],
                        "style_prompt": positive,
                        "negative_prompt": negative,
                        "count": 0,
                        "work_id": w["id"],
                        "tags": [],
                    },
                )
                g["count"] += 1
                g["tags"] = list(dict.fromkeys(g["tags"] + w["tags"]))
            for style in db.styles():
                if not style.get("id"):
                    continue
                k = (style["prompt"].strip(), style.get("negative_prompt", "").strip())
                if k in groups:
                    groups[k]["style_name"] = style["name"]
                    continue
                groups[k] = {
                    "style_name": style["name"],
                    "style_prompt": style["prompt"],
                    "negative_prompt": style.get("negative_prompt", ""),
                    "count": 0,
                    "work_id": "",
                    "tags": [],
                }
            works = list(groups.values())
        if q.strip():
            works = [
                w
                for w in works
                if q.strip().casefold() in json.dumps(w, ensure_ascii=False).casefold()
            ]
        return {
            "items": works[offset : offset + limit],
            "total": len(works),
            "offset": offset,
            "limit": limit,
        }

    if (ROOT / "dist").exists():
        app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="web")
    return app
