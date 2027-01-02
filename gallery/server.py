import json
import logging
import os
import secrets
import sys
import threading
import time
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import generator, history, prompt_split
from .characters import character_key, character_names, match_character
from .image_downloads import save_original, validate_directory
from .images import MAX_BYTES, inspect_image
from .lexicon import Lexicon, Lookup
from .store import ROOT, Store, digest
from .style_matching import match_style
from .work_mode import hidden


class Change(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=50000)
    action: Literal["edit", "tag", "trash", "restore", "purge"] = "edit"
    fields: dict = Field(default_factory=dict)
    character_auto: bool = True


class DownloadDirectory(BaseModel):
    path: str = Field(max_length=4096)


class ImageDownload(BaseModel):
    kind: Literal["work", "history", "preview"]
    id: str = Field(min_length=1, max_length=64)
    index: int | None = Field(None, ge=0, le=3)


class CharacterInput(BaseModel):
    name: str = Field(max_length=240)
    auto: bool = True


class CharacterPreview(BaseModel):
    exclude_id: str = ""
    entries: list[CharacterInput] = Field(max_length=100)


class PromptInput(BaseModel):
    positive_prompt: str = Field(max_length=30000)
    negative_prompt: str = Field("", max_length=30000)


class PromptBatch(BaseModel):
    entries: list[PromptInput] = Field(max_length=100)


class PersonalPromptInput(BaseModel):
    slot: Literal["positive_prompt", "style_prompt", "negative_prompt"] = "positive_prompt"
    name: str = Field(max_length=160)
    kind: str = Field("custom", max_length=24)
    positive_prompt: str = Field("", max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    aliases: str = Field("", max_length=1000)
    notes: str = Field("", max_length=4000)
    id: str = Field("", max_length=64)


class StyleMatch(BaseModel):
    prompt: str = Field(max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    compare_id: str = Field("", max_length=64)
    exclude_id: str = Field("", max_length=64)


class StyleOrganization(BaseModel):
    revision: str
    source: str = Field(max_length=64)
    target: str = Field("", max_length=64)
    work_ids: list[str] = Field(default_factory=list, max_length=50000)
    name: str = Field("", max_length=120)


class StyleInput(BaseModel):
    separate: bool = False
    name: str = Field(max_length=120)
    prompt: str = Field(max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    id: str = Field("", max_length=64)


class GeneratorConfigInput(BaseModel):
    profile_id: str = Field('', max_length=64)
    name: str = Field('', max_length=80)
    models: list[str] = Field(default_factory=list, max_length=1000)
    base_url: str = Field("", max_length=2000)
    model: str = Field("", max_length=256)
    api_key: str = Field("", max_length=4096)
    protocol: Literal["openai", "novelai"] = "openai"
    clear_key: bool = False
    response_format: Literal["auto", "b64_json", "url"] = "auto"


class GeneratorSaveInput(BaseModel):
    preview_id: str = Field(min_length=24, max_length=64)
    selected_indices: list[int] = Field(min_length=1, max_length=4)
    fields: dict | None = None
    finish: bool = True


class GeneratorInput(BaseModel):
    previous_preview: str = Field("", max_length=64)
    profile_id: str = Field('', max_length=64)
    model: str = Field("", max_length=256)
    style_id: str = Field("", max_length=64)
    style_independent: bool = False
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
    # The local studio has one review slot shared across tabs. Keep its state
    # in the service, not the HTTP connection that initiated the paid request.
    studio: dict = {}
    pending_lock = threading.Lock()
    download_lock = threading.Lock()
    shutting_down = False

    def prepare_desktop_exit():
        """Do not abandon a paid request or the only copy of its result."""
        nonlocal shutting_down
        with pending_lock:
            if studio.get("state") == "running":
                return "running"
            if studio.get("state") == "ready" and any(
                i not in studio["saved"] and not image.get("history_id")
                for i, image in enumerate(studio["images"])
            ):
                return "unsaved"
            # Serialize the decision with new submissions from other windows.
            shutting_down = True
            return None

    app.state.prepare_desktop_exit = prepare_desktop_exit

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
            if url.startswith(("/assets/", "/fonts/"))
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
        if data["work_mode"]:
            data["works"] = [w for w in data["works"] if not hidden(w)]
        data["styles"] = db.styles(work_mode=data["work_mode"], works=data["works"])
        return data

    @app.post("/local/work-mode/{mode}")
    def set_work_mode(mode: Literal["on", "off"]):
        db.set("work_mode", mode)
        return snapshot()

    @app.get("/local/revision")
    def revision():
        return db.setting("revision")

    @app.get("/local/lexicon")
    def lexicon():
        return catalog.info(work_mode=db.work_mode)

    @app.get("/local/personal-prompts")
    def personal_prompts(q: str = "", kind: str = ""):
        items = db.personal_prompts(q[:200], kind[:24])
        return [item for item in items if not hidden(item)] if db.work_mode else items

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
        return db.styles(work_mode=db.work_mode)

    @app.post("/local/styles")
    def add_style(data: StyleInput):
        return db.save_style(data.model_dump(exclude={"id"}))

    @app.post("/local/styles/match")
    def match_recipe(data: StyleMatch):
        return match_style(db.styles(work_mode=db.work_mode), **data.model_dump(), details=True)

    @app.post("/local/styles/organize")
    def organize_styles(data: StyleOrganization):
        return db.organize_styles(**data.model_dump())

    @app.post("/local/styles/undo/{token}")
    def undo_styles(token: str):
        return db.undo_styles(token)

    @app.post("/local/styles/cover/{work_id}")
    def set_style_cover(work_id: str):
        return db.set_style_cover(work_id)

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
        return generator.profiles(db)

    @app.post("/local/generator/config")
    def save_generator_config(data: GeneratorConfigInput):
        return generator.save_config(db, data.model_dump())

    @app.post("/local/generator/profiles/{pid}/activate")
    def activate_profile(pid: str):
        return generator.update_profiles(db, 'activate', pid)

    @app.delete("/local/generator/profiles/{pid}")
    def remove_profile(pid: str):
        return generator.update_profiles(db, 'remove', pid)

    @app.post("/local/generator/models")
    def generator_models(data: GeneratorConfigInput | None = None):
        if data is None or not data.model_fields_set:
            return generator.list_models(db)
        return generator.test_profile(db, data.model_dump())

    def expire_studio():
        if studio.get("state") in ("ready", "failed") and time.monotonic() - studio["created"] > 7200:
            studio.clear()

    def preview_hidden():
        if not db.work_mode:
            return False
        if hidden(studio["metadata"]):
            return True
        # Check current tags, not only the fields at the time of generation.
        with db.session() as conn:
            for image in studio["images"]:
                row = conn.execute("SELECT payload FROM works WHERE hash=?", (digest(image["raw"]),)).fetchone()
                if row and hidden(json.loads(row[0])):
                    return True
        return False

    def preview_info():
        return {
            "preview_id": studio["preview_id"],
            "previews": [
                {
                    "index": i, "seed": image.get("seed"), "history_id": image.get("history_id"),
                    "ext": generator.image_ext(image["raw"]), "archived": i in studio["saved"],
                }
                for i, image in enumerate(studio["images"])
            ],
            "submitted": True, "automatically_retried": False,
        }

    @app.get("/local/generator/status")
    def generation_status():
        with pending_lock:
            expire_studio()
            state = studio.get("state", "idle")
            if state == "ready":
                if preview_hidden():
                    return {"state": "hidden", "detail": "工作模式已隐藏待处理的候选图，退出工作模式后可继续处理。"}
                return {"state": state, **preview_info()}
            if state == "running":
                return {"state": state, "elapsed": int(time.monotonic() - studio["created"]), "received": studio["received"]}
            if state == "failed":
                return {"state": state, "detail": studio["detail"]}
            return {"state": state}

    def report_received(received):
        with pending_lock:
            studio["received"] = received

    @app.post("/local/generator/generate")
    def generate_image(data: GeneratorInput):
        if db.work_mode and hidden(data.model_dump()):
            raise HTTPException(422, "工作模式下已拦截成人向提示词，未提交生图请求")
        # Run generation AND publication in the same worker, even if the
        # initiating page disconnects before the upstream response arrives.
        with pending_lock:
            if shutting_down:
                raise HTTPException(503, "画廊正在退出，未提交生图请求")
            expire_studio()
            if studio.get("state") == "running":
                raise HTTPException(409, "已有生图任务，未重复提交")
            # Only replace the exact batch the user saw. A stale tab cannot
            # consume another tab's new batch or replay a paid submission.
            if studio.get("state") == "ready":
                if data.previous_preview != studio["preview_id"] or preview_hidden():
                    raise HTTPException(409, "候选图已变化，请重新查看，未重复提交")
                for i, item in enumerate(studio["images"]):
                    if i not in studio["saved"]:
                        try:
                            history.file(db, item.get("history_id") or "")
                        except HTTPException:
                            raise HTTPException(409, "上批图片尚未存入历史，请先保存或手动结束预览") from None
            elif data.previous_preview:
                raise HTTPException(409, "上批预览已结束，请确认后重新生成")
            studio.clear()
            studio.update(state="running", created=time.monotonic(), received=None)
        try:
            result = generator.generate(db, data.model_dump(), preview_only=True, progress=report_received)
        except Exception as error:
            detail = error.detail if isinstance(error, HTTPException) else "处理生图结果失败；请求没有自动重试"
            with pending_lock:
                studio.update(state="failed", created=time.monotonic(), detail=detail)
            if isinstance(error, HTTPException):
                raise
            raise HTTPException(502, detail) from error
        # History is optional: a full disk must not throw away a paid result.
        try:
            entries = history.record(db, result["images"], result["metadata"])
            for image, entry in zip(result["images"], entries):
                image["history_id"] = entry["id"]
        except Exception:
            logging.getLogger(__name__).warning("Candidate history unavailable; keeping in-memory previews")
        with pending_lock:
            studio.update(result, state="ready", created=time.monotonic(), preview_id=secrets.token_urlsafe(24), saved={})
            return preview_info()

    def require_preview(preview_id):
        expire_studio()
        if studio.get("preview_id") != preview_id or preview_hidden():
            raise HTTPException(404, "候选图已失效或已处理，请刷新工坊查看当前任务")
        return studio

    @app.get("/local/generator/previews/{preview_id}")
    def preview_fields(preview_id: str):
        with pending_lock:
            return require_preview(preview_id)["metadata"]

    def preview_bytes(preview_id, index):
        with pending_lock:
            entry = require_preview(preview_id)
            if index is None or index < 0 or index >= len(entry["images"]):
                raise HTTPException(404, "候选图不存在")
            return entry["images"][index]["raw"]

    @app.get("/local/image/generator-preview/{preview_id}/{index}")
    def generator_preview_image(preview_id: str, index: int):
        raw = preview_bytes(preview_id, index)
        ext = generator.image_ext(raw)
        mime = "image/jpeg" if ext == "jpg" else "image/" + ext
        return Response(raw, media_type=mime, headers={"Cache-Control": "no-store"})

    def archive_edited(raw, fields):
        title = fields.get("title")
        if not isinstance(title, str) or not title.strip():
            raise HTTPException(422, "请填写作品标题")
        return db.add(raw, title.strip() + "." + generator.image_ext(raw), fields, "generated", character_auto=False)

    @app.post("/local/generator/save")
    def save_generator_previews(data: GeneratorSaveInput):
        selected = sorted(set(data.selected_indices))
        if data.fields is not None and len(selected) != 1:
            raise HTTPException(422, "请逐张提交编辑后的作品资料")
        with pending_lock:
            entry = require_preview(data.preview_id)
            if any(index < 0 or index >= len(entry["images"]) for index in selected):
                raise HTTPException(422, "候选图序号无效")
            works = []
            for index in selected:
                work = entry["saved"].get(index)
                if work is None:
                    if data.fields is not None:
                        work = archive_edited(entry["images"][index]["raw"], data.fields)
                    else:
                        work = generator.archive_images(db, entry["images"], entry["metadata"], [index])[0]
                    entry["saved"][index] = work
                works.append(work)
            if data.finish:
                studio.clear()
        return {"works": works}

    @app.delete("/local/generator/previews/{preview_id}")
    def discard_generator_previews(preview_id: str):
        with pending_lock:
            existed = studio.get("preview_id") == preview_id
            if existed:
                studio.clear()
        return {"discarded": existed}

    @app.get("/local/generator/history")
    def generator_history():
        return {"items": history.recent(db), "limit": history.LIMIT}

    @app.get("/local/image/generator-history/{key}/{kind}")
    def history_media(key: str, kind: Literal["thumb", "original"]):
        return FileResponse(history.file(db, key, thumb=kind == "thumb"))

    @app.post("/local/generator/history/{key}/save")
    def archive_from_history(key: str, fields: dict):
        work = archive_edited(history.file(db, key).read_bytes(), fields)
        with pending_lock:
            for index, image in enumerate(studio.get("images", [])):
                if image.get("history_id") == key:
                    studio["saved"][index] = work
        return work

    @app.delete("/local/generator/history/{key}")
    def remove_history_item(key: str):
        with pending_lock:
            history.remove(db, key)
            for image in studio.get("images", []):
                if image.get("history_id") == key:
                    image.pop("history_id")
        return {"removed": True}

    @app.post("/local/lexicon/sync")
    def sync_lexicon():
        catalog.sync()
        return lexicon()

    @app.post("/local/lexicon/search")
    def search_lexicon(data: Lookup):
        return catalog.search(data, work_mode=db.work_mode)

    def prompt_preview(raw):
        fields = inspect_image(raw, preview=True)
        return {"fields": fields, "history": history.original_fields(db, raw)}

    @app.post("/local/preview")
    def preview(file: UploadFile, recognize: bool = False):
        raw = file.file.read(MAX_BYTES + 1)
        return prompt_preview(raw) if recognize else inspect_image(raw, preview=True)

    @app.get("/local/works/{key}/prompt-preview")
    def preview_saved(key: str):
        work = db.one(key, private_only=True)
        if (db.work_mode and hidden(work)) or not db.file(work).is_file():
            raise HTTPException(404, "未找到对应原图")
        return prompt_preview(db.file(work).read_bytes())

    @app.post("/local/prompt-splits")
    def split_prompts(data: PromptBatch):
        work_mode = db.work_mode
        return prompt_split.analyze(
            [(e.positive_prompt, e.negative_prompt) for e in data.entries],
            db.styles(work_mode=work_mode),
            lambda words: catalog.prompt_kinds(words, work_mode),
        )

    @app.post("/local/characters/match")
    def match_characters(data: CharacterPreview):
        with db.session() as conn:
            if db.work_mode_in(conn):
                names = {
                    w["character_name"]: character_key(w["character_name"])
                    for w in db.rows(conn)
                    if w["id"] != data.exclude_id and not w.get("deleted_at")
                    and w["character_name"] and not hidden(w)
                }
            else:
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

    @app.post("/local/download-dir")
    def download_directory(data: DownloadDirectory):
        directory = validate_directory(data.path)
        db.set("download_dir", directory)
        return {"path": directory}

    @app.post("/local/save-image")
    def save_image(data: ImageDownload):
        # Resolve the image again under current work-mode rules. The page never
        # supplies a filename, extension, URL, or destination for this operation.
        if data.kind == "preview":
            source = preview_bytes(data.id, data.index)
            name = f"Lumina-{data.id[:8]}-{data.index + 1}.{generator.image_ext(source)}"
        elif data.kind == "history":
            source, item = history.media(db, data.id)
            if item["work_id"]:
                name = db.download_name(db.one(item["work_id"], check_work_mode=True))
            else:
                name = f"Lumina-{item['id'][:8]}.{item['ext']}"
        else:
            work = db.one(data.id, check_work_mode=True)
            source = db.file(work)
            if not source.is_file():
                raise HTTPException(404, "未找到对应图片文件")
            name = db.download_name(work)
        return {"name": save_original(db.setting("download_dir"), name, source)}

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
        local = request.url.path.startswith("/local/")
        w = db.one(key, private_only=not local, check_work_mode=local)
        path = db.file(w, kind == "thumb")
        # The sync endpoint already runs in a worker. Return small WebP tiles
        # in one read rather than scheduling a separate task per 64 KiB chunk.
        # Keep streaming, Range and download behavior for all other requests.
        if local and kind == "thumb" and "range" not in request.headers:
            try:
                if path.stat().st_size <= 256 * 1024:
                    return Response(path.read_bytes(), media_type="image/webp")
            except FileNotFoundError:
                raise HTTPException(404, "未找到对应图片文件") from None
        if not path.is_file():
            raise HTTPException(404, "未找到对应图片文件")
        return FileResponse(
            path, filename=db.download_name(w) if kind == "download" else None
        )

    @app.get("/api/v1/works/{key}")
    def one(key: str):
        return db.one(key, True)

    @app.get("/api/v1/lexicon")
    def api_lexicon(
        query: str = Query("", max_length=200),
        kind: Literal["", "book", "general", "artist", "series", "character", "meta"] = "",
        limit: int = Query(20, ge=1, le=30),
        offset: int = Query(0, ge=0),
    ):
        return catalog.search(Lookup(query=query, kind=kind, limit=limit, offset=offset))

    @app.get("/api/v1/prompts")
    def api_prompts(
        query: str = Query("", max_length=200),
        kind: Literal["", "character", "pose", "action", "scene", "outfit", "expression", "prop", "custom"] = "",
        limit: int = Query(20, ge=1, le=30),
        offset: int = Query(0, ge=0),
    ):
        items = db.personal_prompts(query, kind)
        return {"total": len(items), "items": items[offset : offset + limit]}

    @app.get("/api/v1/characters")
    def api_characters(
        query: str = Query("", max_length=200),
        limit: int = Query(20, ge=1, le=30),
        offset: int = Query(0, ge=0),
    ):
        with db.session() as conn:
            names = set(character_names(conn))
        names.update(item["name"] for item in db.personal_prompts(kind="character"))
        needle = query.strip().casefold()
        matches = sorted(name for name in names if needle in name.casefold())
        return {"total": len(matches), "items": matches[offset : offset + limit]}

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
            works = [
                {
                    "style_id": group["id"], "style_name": group["name"], "style_prompt": group["prompt"],
                    "negative_prompt": group.get("negative_prompt", ""),
                    "count": len(group["works"]),
                    # The bot API returns the newest match, not the gallery cover.
                    "work_id": max(group["works"], key=lambda w: w["created_at"])["id"] if group["works"] else "",
                    "tags": list(dict.fromkeys(tag for w in group["works"] for tag in w["tags"])),
                }
                for group in db.styles(works=works)
            ]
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
