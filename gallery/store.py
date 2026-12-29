"""SQLite index, original files and portable, additive backups."""

import hashlib
import json
import re
import secrets
import sqlite3
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .characters import character_names, match_character
from .images import MAX_BYTES, inspect_image
from .work_mode import hidden

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = ROOT / "samples"


def now():
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


class Fields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field("", max_length=240)
    character_name: str = Field("", max_length=240)
    style_id: str = Field("", max_length=64)
    style_name: str = Field("", max_length=120)
    style_prompt: str = Field("", max_length=30000)
    positive_prompt: str = Field("", max_length=30000)
    negative_prompt: str = Field("", max_length=30000)
    tags: list[str] = Field(default_factory=list, max_length=40)
    model: str = Field("", max_length=240)
    seed: str = Field("", max_length=240)
    params: str = Field("", max_length=16000)
    notes: str = Field("", max_length=16000)
    favorite: bool = False
    featured: bool = False
    focus: int = Field(50, ge=0, le=100)

    @field_validator("tags", mode="before")
    @classmethod
    def normalize_tags(cls, tags):
        if isinstance(tags, str):
            tags = (
                json.loads(tags)
                if tags.lstrip().startswith("[")
                else re.split(r"[,，\n]+", tags)
            )
        if not isinstance(tags, list) or not all(
            isinstance(t, str) and len(t.strip()) <= 60 for t in tags
        ):
            raise ValueError("每个标签最多 60 个字符")
        return list(dict.fromkeys(t.strip() for t in tags if t.strip()))


def validate(obj):
    try:
        return Fields.model_validate(obj).model_dump()
    except ValidationError as e:
        first = e.errors()[0]
        raise HTTPException(422, f"请检查 {first['loc'][0]}：{first['msg']}") from e


def decode_work(payload):
    # Older galleries have no character metadata. Do not infer it from titles.
    work = json.loads(payload)
    work.setdefault("character_name", "")
    return work


def metadata_of(work):
    return {k: work[k] for k in Fields.model_fields if k in work}


def style_key(prompt: str, negative: str) -> tuple[str, str]:
    # Match src/core.tsx without rewriting prompt text in works or presets.
    def normalize(text):
        return text.strip().replace("\r\n", "\n").replace("\r", "\n")

    return normalize(prompt), normalize(negative)


def clean_name(name):
    return (
        re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", name.replace("\\", "/").split("/")[-1])[
            :245
        ]
        or "未命名"
    )


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class Store:
    def __init__(self, directory, default_demo="auto"):
        if default_demo not in ("auto", "show", "hide"):
            raise ValueError(f"Unknown demo mode: {default_demo}")
        self.path = Path(directory).resolve()
        self.originals = self.path / "originals"
        self.thumbs = self.path / "thumbnails"
        for p in (self.originals, self.thumbs):
            p.mkdir(parents=True, exist_ok=True)
        self.samples = {
            row["id"]: {**row, "character_name": ""}
            for row in json.loads((SAMPLES / "index.json").read_text("utf8"))
        }
        with self.session() as db:
            db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS personal_prompts(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS style_presets(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS generation_history(id TEXT PRIMARY KEY, hash TEXT NOT NULL, payload TEXT NOT NULL);
            """)
            # Only fill missing settings: an existing gallery keeps the owner's choices.
            db.executemany(
                "INSERT OR IGNORE INTO settings VALUES (?, ?)",
                (
                    ("revision", "0"),
                    ("token", ""),
                    ("demo", default_demo),
                    ("work_mode", "off"),
                    ("likes", "{}"),
                    ("generator_config", "{}"),
                ),
            )

    @contextmanager
    def session(self, write=False):
        conn = sqlite3.connect(self.path / "gallery.sqlite3", timeout=45)
        try:
            if write:
                conn.execute("BEGIN IMMEDIATE")
            yield conn
            if write:
                conn.execute(
                    "UPDATE settings SET value=CAST(value AS INTEGER)+1 WHERE key='revision'"
                )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def setting(self, key):
        with self.session() as db:
            return db.execute(
                "SELECT value FROM settings WHERE key=?", (key,)
            ).fetchone()[0]

    def set(self, key, value):
        with self.session(True) as db:
            db.execute("UPDATE settings SET value=? WHERE key=?", (value, key))

    @staticmethod
    def work_mode_in(db):
        return db.execute("SELECT value FROM settings WHERE key='work_mode'").fetchone()[0] == "on"

    @property
    def work_mode(self):
        with self.session() as db:
            return self.work_mode_in(db)

    def rotate(self, enable):
        token = "lm_" + secrets.token_urlsafe(32) if enable else ""
        self.set("token", digest(token.encode()) if enable else "")
        return {"token": token}

    @staticmethod
    def rows(db):
        return sorted(
            (decode_work(p) for (p,) in db.execute("SELECT payload FROM works")),
            key=lambda x: x["created_at"],
            reverse=True,
        )

    def personal_prompts(self, query="", kind=""):
        with self.session() as db:
            rows = db.execute("SELECT payload FROM personal_prompts ORDER BY json_extract(payload, '$.updated_at') DESC, json_extract(payload, '$.name') COLLATE NOCASE").fetchall()
        items = [json.loads(row[0]) for row in rows]
        if kind:
            items = [item for item in items if item.get("kind") == kind]
        if query.strip():
            q = query.casefold().strip()
            items = [item for item in items if q in json.dumps(item, ensure_ascii=False).casefold()]
        return items

    def save_personal_prompt(self, data, key=None):
        updating = bool(key)
        name = str(data.get("name", "")).strip()
        kind = str(data.get("kind", "custom")).strip() or "custom"
        positive = str(data.get("positive_prompt", "")).strip()
        negative = str(data.get("negative_prompt", "")).strip()
        aliases = str(data.get("aliases", "")).strip()
        notes = str(data.get("notes", "")).strip()
        if data.get("slot", "positive_prompt") not in ("positive_prompt", "style_prompt", "negative_prompt"):
            raise HTTPException(422, "默认组装位置无效")
        allowed = {"character", "pose", "action", "scene", "outfit", "expression", "prop", "custom"}
        if not name or len(name) > 160 or kind not in allowed or len(positive) > 30000 or len(negative) > 30000 or len(aliases) > 1000 or len(notes) > 4000:
            raise HTTPException(422, "请检查词条名称、分类和提示词长度")
        if not positive and not negative:
            raise HTTPException(422, "请填写正向或反向提示词")
        key = key or uuid.uuid4().hex
        item = {"id": key, "name": name, "slot": data.get("slot", "positive_prompt"), "kind": kind, "positive_prompt": positive, "negative_prompt": negative, "aliases": aliases, "notes": notes, "updated_at": now()}
        with self.session(True) as db:
            exists = db.execute("SELECT 1 FROM personal_prompts WHERE id=?", (key,)).fetchone()
            if updating and exists is None:
                raise HTTPException(404, "词条不存在")
            db.execute("INSERT INTO personal_prompts VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload", (key, encode(item)))
        return item

    def delete_personal_prompt(self, key):
        with self.session(True) as db:
            if not db.execute("DELETE FROM personal_prompts WHERE id=?", (key,)).rowcount:
                raise HTTPException(404, "词条不存在")
        return {"ok": True}

    def styles(self, *, work_mode=False, works=None):
        with self.session() as db:
            return self._style_groups(db, self.rows(db) if works is None else works, work_mode)

    @staticmethod
    def _style_groups(db, works, work_mode):
        # An explicitly chosen preset survives prompt tweaks. Older works continue
        # to match by the complete normalized pair, never by a non-unique name.
        groups, identities, covers = {}, {}, {}
        for (payload,) in db.execute("SELECT payload FROM style_presets"):
            item = json.loads(payload)
            if work_mode and hidden(item):
                continue
            key = style_key(item["prompt"], item.get("negative_prompt", ""))
            identities[item["id"]] = key
            covers[key] = item.pop("cover_id", "")
            groups[key] = {**item, "works": []}
        for work in works:
            prompt = work.get("style_prompt", "").strip()
            if not prompt or work.get("deleted_at") or work.get("source") == "demo":
                continue
            if work_mode and hidden(work):
                continue
            negative = work.get("negative_prompt", "").strip()
            key = identities.get(work.get("style_id")) or style_key(prompt, negative)
            if key not in groups:
                groups[key] = {
                    "id": "", "name": work.get("style_name") or work.get("title") or "未命名画风",
                    "prompt": prompt, "negative_prompt": negative, "works": [],
                }
            groups[key]["works"].append(work)
        for key, group in groups.items():
            members = group["works"]
            if not members:
                continue
            # Never expose an unavailable cover (trash, hidden or reassigned).
            # Put the cover first for every consumer, then keep newest-first order.
            cover = next((w for w in members if w["id"] == covers.get(key)), None)
            if cover is None:
                cover = min(members, key=lambda w: w["created_at"])
            members.remove(cover)
            members.insert(0, cover)
        return sorted(groups.values(), key=lambda item: (item["name"].casefold(), item["prompt"]))

    def set_style_cover(self, work_id):
        with self.session(True) as db:
            row = db.execute("SELECT payload FROM works WHERE id=?", (work_id,)).fetchone()
            work = decode_work(row[0]) if row else None
            if not work or work.get("deleted_at") or (self.work_mode_in(db) and hidden(work)):
                raise HTTPException(404, "作品不可用")
            if not work.get("style_prompt", "").strip():
                raise HTTPException(422, "请先为作品填写画风")
            # A work-only group becomes a saved preset when the user pins its cover.
            group = next(g for g in self._style_groups(db, [work], self.work_mode_in(db)) if g["works"])
            key = group["id"] or uuid.uuid4().hex
            preset = {
                "id": key, "name": group["name"][:120], "prompt": group["prompt"],
                "negative_prompt": group.get("negative_prompt", ""),
                "cover_id": work_id, "updated_at": now(),
            }
            db.execute("INSERT INTO style_presets VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload", (key, encode(preset)))
            if work.get("style_id") != key:
                work["style_id"] = key
                self.save(db, work)
        return {"id": key, "cover_id": work_id}

    def save_style(self, data, key=None):
        updating = bool(key)
        name = str(data.get("name", "")).strip()
        prompt = str(data.get("prompt", "")).strip()
        negative = str(data.get("negative_prompt", "")).strip()
        if not name or len(name) > 120 or len(prompt) > 30000 or len(negative) > 30000:
            raise HTTPException(422, "请检查画风名称和提示词长度")
        if not prompt:
            raise HTTPException(422, "画风正向提示词不能为空")
        key = key or uuid.uuid4().hex
        item = {"id": key, "name": name, "prompt": prompt, "negative_prompt": negative, "updated_at": now()}
        with self.session(True) as db:
            exists = db.execute("SELECT payload FROM style_presets WHERE id=?", (key,)).fetchone()
            if updating and exists is None:
                raise HTTPException(404, "画风预设不存在")
            if exists and (cover := json.loads(exists[0]).get("cover_id")):
                item["cover_id"] = cover
            db.execute("INSERT INTO style_presets VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload", (key, encode(item)))
        return item

    def delete_style(self, key):
        with self.session(True) as db:
            if not db.execute("DELETE FROM style_presets WHERE id=?", (key,)).rowcount:
                raise HTTPException(404, "画风预设不存在")
        return {"ok": True}

    def snapshot(self):
        with self.session() as db:
            db.execute("BEGIN")
            cfg = dict(db.execute("SELECT * FROM settings"))
            items = self.rows(db)
        likes = json.loads(cfg["likes"])
        show = cfg["demo"] == "show" or (cfg["demo"] == "auto" and not items)
        if show:
            items.extend(
                {**w, "favorite": likes.get(k, w["favorite"])}
                for k, w in self.samples.items()
            )
        return {
            "works": items,
            "demo": cfg["demo"],
            "work_mode": cfg["work_mode"] == "on",
            "revision": cfg["revision"],
            "bot": bool(cfg["token"]),
            "path": str(self.path),
        }

    def one(self, key, private_only=False, *, check_work_mode=False):
        work = None if private_only else self.samples.get(key)
        if work and not check_work_mode:
            return work
        # Use the same SQLite connection for the work and its visibility check.
        # Check every local read, even when the thumbnail was already displayed.
        with self.session() as db:
            if not work:
                row = db.execute("SELECT payload FROM works WHERE id=?", (key,)).fetchone()
                work = row and decode_work(row[0])
            if not work or (private_only and work.get("deleted_at")):
                raise HTTPException(404, "作品不存在或已移入回收站")
            if check_work_mode and self.work_mode_in(db) and hidden(work):
                raise HTTPException(404, "作品不存在")
        return work

    def file(self, work, thumb=False):
        key = work["id"]
        if key in self.samples:
            return SAMPLES / (key + ("-thumb.webp" if thumb else ".webp"))
        return (
            self.thumbs / (key + ".webp")
            if thumb
            else self.originals / (key + "." + work["ext"])
        )

    def download_name(self, work):
        title = work["title"]
        if work["source"] != "demo":
            with self.session() as db:
                duplicate = db.execute(
                    "SELECT 1 FROM works WHERE id != ? AND json_extract(payload, '$.title') = ? "
                    "AND json_extract(payload, '$.deleted_at') IS NULL LIMIT 1",
                    (work["id"], title),
                ).fetchone()
            if duplicate:
                style = work["style_name"]
                suffix = f" - {style[:40]}" if style else ""
                title = f"{title[:150]}{suffix} - {work['id'][:8]}"
        return f"{clean_name(title)}.{work['ext']}"

    def _add(
        self,
        db,
        raw,
        name,
        data,
        source,
        created=None,
        restoring=False,
        character_auto=True,
    ):
        fingerprint = digest(raw)
        row = db.execute(
            "SELECT payload FROM works WHERE hash=?", (fingerprint,)
        ).fetchone()
        if row:
            prev = decode_work(row[0])
            if restoring:
                if prev.get("deleted_at"):
                    prev.pop("deleted_at")
                    self.save(db, prev)
                    return prev
                return None
            if source != "bot" and self.work_mode_in(db) and hidden(prev):
                raise HTTPException(409, "文件已存在，工作模式下已隐藏")
            msg = (
                "已在回收站，可在设置中恢复" if prev.get("deleted_at") else "已在画廊中"
            )
            raise HTTPException(409, f"文件内容完全相同：《{prev['title']}》{msg}")
        info, thumb, defaults = inspect_image(raw)
        fields = validate({**defaults, **data})
        if fields["character_name"] and character_auto and not restoring:
            fields["character_name"] = match_character(
                fields["character_name"], character_names(db)
            )["name"]
        name = clean_name(name)
        fields["title"] = fields["title"] or Path(name).stem[:240] or "未命名"
        work = dict(
            **fields,
            **info,
            id=uuid.uuid4().hex,
            original_name=name,
            source=source,
            created_at=created or now(),
            updated_at=now(),
        )
        try:
            self.file(work).write_bytes(raw)
            self.file(work, True).write_bytes(thumb)
            db.execute(
                "INSERT INTO works VALUES (?,?,?)",
                (work["id"], fingerprint, encode(work)),
            )
        except Exception:
            for small in (True, False):
                self.file(work, small).unlink(missing_ok=True)
            raise
        return work

    def add(self, raw, name, data, source, character_auto=True):
        with self.session(True) as db:
            return self._add(db, raw, name, data, source, character_auto=character_auto)

    @staticmethod
    def save(db, w):
        w["updated_at"] = now()
        db.execute("UPDATE works SET payload=? WHERE id=?", (encode(w), w["id"]))

    def change(self, ids, action, fields, character_auto=True):
        removed = []
        with self.session(True) as db:
            likes = json.loads(
                db.execute("SELECT value FROM settings WHERE key='likes'").fetchone()[0]
            )
            for key in dict.fromkeys(ids):
                if key in self.samples:
                    if action != "edit" or set(fields) != {"favorite"}:
                        raise HTTPException(400, "示例只支持收藏，可在设置中隐藏")
                    likes[key] = validate(fields)["favorite"]
                    continue
                row = db.execute(
                    "SELECT payload FROM works WHERE id=?", (key,)
                ).fetchone()
                if not row:
                    raise HTTPException(404, "作品不存在，请刷新后重试")
                w = decode_work(row[0])
                if action == "purge":
                    if not w.get("deleted_at"):
                        raise HTTPException(400, "只能彻底删除回收站中的作品")
                    db.execute("DELETE FROM works WHERE id=?", (key,))
                    removed.append(w)
                    continue
                if action == "trash":
                    w["deleted_at"] = now()
                elif action == "restore":
                    w.pop("deleted_at", None)
                else:
                    if action == "tag":
                        patch = {"tags": w["tags"] + validate(fields)["tags"]}
                    else:
                        patch = fields
                    updated = validate({**metadata_of(w), **patch})
                    character = updated["character_name"]
                    if (
                        character_auto
                        and character
                        and character != w["character_name"]
                    ):
                        updated["character_name"] = match_character(
                            character, character_names(db, key)
                        )["name"]
                    w.update(updated)
                    w["title"] = w["title"] or Path(w["original_name"]).stem[:240]
                self.save(db, w)
            db.execute(
                "UPDATE settings SET value=? WHERE key='likes'", (encode(likes),)
            )
        for w in removed:
            for thumb in (True, False):
                self.file(w, thumb).unlink(missing_ok=True)

    def backup(self, ids=None):
        # Only personal active items. No secrets, preferences or demo assets in an export.
        with tempfile.NamedTemporaryFile(
            suffix=".zip", delete=False, dir=self.path
        ) as temp:
            path = Path(temp.name)
        try:
            with self.session() as db, zipfile.ZipFile(path, "w") as z:
                db.execute("BEGIN")
                works = self.rows(db)
                hashes = dict(db.execute("SELECT id,hash FROM works"))
                items = []
                for w in works:
                    if w.get("deleted_at") or (ids is not None and w["id"] not in ids):
                        continue
                    name = "originals/" + self.file(w).name
                    z.write(self.file(w), name)
                    items.append({**w, "file": name, "sha256": hashes[w["id"]]})
                prompts = [] if ids is not None else [json.loads(row[0]) for row in db.execute("SELECT payload FROM personal_prompts")]
                styles = [] if ids is not None else [json.loads(row[0]) for row in db.execute("SELECT payload FROM style_presets")]
                if not items and not prompts and not styles:
                    raise HTTPException(400, "还没有可导出的作品、我的词条或画风预设")
                z.writestr(
                    "lumina.json",
                    json.dumps(
                        {"version": 1, "works": items, "personal_prompts": prompts, "style_presets": styles}, ensure_ascii=False, indent=2
                    ),
                )
            return path
        except Exception:
            path.unlink(missing_ok=True)
            raise

    def restore(self, stream):
        new = []
        try:
            with zipfile.ZipFile(stream, "r") as z, self.session(True) as db:
                meta = z.getinfo("lumina.json")
                if meta.file_size > 128 * 1024**2:
                    raise ValueError
                manifest = json.loads(z.read(meta))
                items = manifest["works"]
                if manifest["version"] != 1 or not isinstance(items, list):
                    raise ValueError
                restored_ids = {}
                for item in items:
                    entry = z.getinfo(item["file"])
                    if (
                        entry.file_size > MAX_BYTES
                        or entry.compress_type != zipfile.ZIP_STORED
                    ):
                        raise ValueError
                    raw = z.read(entry)
                    if item["sha256"] != digest(raw):
                        raise HTTPException(400, "备份中的图片校验失败，已取消恢复")
                    date = (
                        datetime.fromisoformat(item["created_at"])
                        .astimezone(UTC)
                        .isoformat(timespec="milliseconds")
                    )
                    source = item.get("source") if item.get("source") in ("bot", "generated") else "local"
                    work = self._add(
                        db,
                        raw,
                        item["original_name"],
                        metadata_of(item),
                        source,
                        date,
                        True,
                    )
                    if work:
                        new.append(work)
                    if item.get("id"):
                        # Additive restores assign fresh IDs and may reuse existing images.
                        restored_ids[str(item["id"])] = work["id"] if work else db.execute(
                            "SELECT id FROM works WHERE hash=?", (item["sha256"],)
                        ).fetchone()[0]
                prompts = manifest.get("personal_prompts", [])
                styles = manifest.get("style_presets", [])
                if not isinstance(prompts, list) or len(prompts) > 10000 or not isinstance(styles, list) or len(styles) > 5000:
                    raise ValueError
                for item in prompts:
                    if not isinstance(item, dict) or not item.get("id") or not item.get("name") or item.get("kind") not in {"character", "pose", "action", "scene", "outfit", "expression", "prop", "custom"}:
                        continue
                    if any(len(str(item.get(key, ""))) > limit for key, limit in (("name", 160), ("positive_prompt", 30000), ("negative_prompt", 30000), ("aliases", 1000), ("notes", 4000))):
                        continue
                    fields = ("id", "name", "kind", "positive_prompt", "negative_prompt", "aliases", "notes", "updated_at")
                    prompt = {key: item.get(key, "") for key in fields}
                    slot = item.get("slot")
                    prompt["slot"] = slot if slot in ("style_prompt", "negative_prompt") else "positive_prompt"
                    db.execute("INSERT OR IGNORE INTO personal_prompts VALUES (?, ?)", (str(item["id"])[:64], encode(prompt)))
                for item in styles:
                    if not isinstance(item, dict) or not item.get("id") or not item.get("name") or not item.get("prompt"):
                        continue
                    if any(len(str(item.get(key, ""))) > limit for key, limit in (("name", 120), ("prompt", 30000), ("negative_prompt", 30000))):
                        continue
                    style = {key: str(item.get(key, "")) for key in ("name", "prompt", "negative_prompt", "updated_at")}
                    style["id"] = str(item["id"])[:64]
                    if cover := restored_ids.get(str(item.get("cover_id", ""))):
                        style["cover_id"] = cover
                    db.execute("INSERT OR IGNORE INTO style_presets VALUES (?, ?)", (style["id"], encode(style)))
                return {"added": len(new), "skipped": len(items) - len(new)}
        except Exception as e:
            # A failed transaction must leave pre-existing originals intact.
            for w in new:
                try:
                    self.one(w["id"])
                except HTTPException:
                    for thumb in (True, False):
                        self.file(w, thumb).unlink(missing_ok=True)
            if isinstance(
                e,
                (
                    ValueError,
                    KeyError,
                    AttributeError,
                    TypeError,
                    RuntimeError,
                    zipfile.BadZipFile,
                    OverflowError,
                ),
            ):
                raise HTTPException(
                    400, "无法读取备份，请选择完整的 Lumina ZIP 文件"
                ) from e
            raise
