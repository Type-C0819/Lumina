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
    style_independent: bool = False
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


class NewWorkFields(Fields):
    # Editor-only fallback. Never store it in works, backups or edit patches.
    suggested_style_name: str = Field("", max_length=120)


def validate(obj, model=Fields):
    try:
        return model.model_validate(obj).model_dump()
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
                    ("download_dir", ""),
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
                # Never retain an undo record after a subsequent write.
                conn.execute("DELETE FROM settings WHERE key='style_undo' AND "
                             "json_extract(value, '$.revision') != (SELECT value FROM settings WHERE key='revision')")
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
            return self._style_groups(
                db, self.rows(db) if works is None else works, work_mode
            )

    @staticmethod
    def _style_groups(db, works, work_mode, *, include_trash=False):
        # Only old, unbound works use the historical full-pair grouping. Reading
        # a gallery must not run similarity matching or change its membership.
        groups, pairs, covers, reserved = {}, {}, {}, set()
        for (payload,) in db.execute("SELECT payload FROM style_presets"):
            item = json.loads(payload)
            reserved.add(item["id"])
            if work_mode and hidden(item):
                continue
            key = item["id"]
            pair = style_key(item["prompt"], item.get("negative_prompt", ""))
            pairs[pair] = key if pair not in pairs else None
            covers[key] = item.pop("cover_id", "")
            groups[key] = {**item, "works": []}
        for work in works:
            prompt = work.get("style_prompt", "").strip()
            if (
                (work.get("deleted_at") and not include_trash)
                or work.get("source") == "demo"
                or (work_mode and hidden(work))
            ):
                continue
            negative = work.get("negative_prompt", "").strip()
            pair = style_key(prompt, negative)
            independent = work.get("style_independent", False)
            key = work.get("style_id")
            if key not in groups or independent:
                if not prompt:
                    continue
                key = "solo-" + work["id"] if independent else pairs.get(pair)
                if independent and key in reserved:
                    key = "solo-" + digest(key.encode())[:40]
                if not key:
                    key = "auto-" + digest(encode(pair).encode())[:40]
                    # The original group may since have changed its base recipe.
                    while key in reserved:
                        key = "auto-" + digest(key.encode())[:40]
            if key not in groups:
                groups[key] = {
                    "id": key,
                    "implicit": True,
                    "independent": independent,
                    "name": (
                        work.get("style_name") or work.get("title") or "未命名画风"
                    )[:120],
                    "prompt": prompt,
                    "negative_prompt": negative,
                    "works": [],
                }
            groups[key]["works"].append(work)
        for key, group in groups.items():
            members = group["works"]
            if not members:
                continue
            cover = next((w for w in members if w["id"] == covers.get(key)), None)
            if cover is None:
                cover = min(members, key=lambda w: w["created_at"])
            members.remove(cover)
            members.insert(0, cover)
        return sorted(
            groups.values(), key=lambda item: (item["name"].casefold(), item["prompt"])
        )

    def _catalogue(self, db):
        return self._style_groups(db, self.rows(db), self.work_mode_in(db))

    @staticmethod
    def _put_style(db, item):
        db.execute(
            "INSERT INTO style_presets VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
            (item["id"], encode(item)),
        )

    @staticmethod
    def _bind(db, work, key):
        # An association is not a prompt edit. Leave the original recipe, name,
        # timestamps and image bytes intact, including on merge and undo.
        if work.get("style_id") != key or work.get("style_independent"):
            work.update(style_id=key, style_independent=False)
            db.execute(
                "UPDATE works SET payload=? WHERE id=?", (encode(work), work["id"])
            )

    def _pin_group(self, db, group, *, bind_members=True):
        key = group["id"]
        if group.get("implicit"):
            preset = {k: group[k] for k in ("id", "name", "prompt", "negative_prompt")}
            preset["updated_at"] = now()
            db.execute("INSERT INTO style_presets VALUES (?, ?)", (key, encode(preset)))
        if bind_members:
            for work in group["works"]:
                self._bind(db, work, key)

    def _associate(self, db, fields, previous=None):
        if fields["style_independent"]:
            fields["style_id"] = ""
            return
        key = fields["style_id"]
        if (
            key
            and db.execute("SELECT 1 FROM style_presets WHERE id=?", (key,)).fetchone()
        ):
            return
        if not key and not fields["style_prompt"] and not previous:
            return
        groups = self._catalogue(db)
        group = next((g for g in groups if g["id"] == key), None)
        if not key and previous and not previous.get("style_independent"):
            group = next(
                (
                    g
                    for g in groups
                    if any(w["id"] == previous["id"] for w in g["works"])
                ),
                None,
            )
        if not group and not key:
            from .style_matching import match_style

            match = match_style(
                groups, fields["style_prompt"], fields["negative_prompt"]
            )
            if match and match["auto"]:
                group = next(g for g in groups if g["id"] == match["id"])
        if group:
            if not fields["style_name"]:
                fields["style_name"] = group["name"]
            if group.get("implicit"):
                if (
                    not key
                    and not previous
                    and style_key(group["prompt"], group["negative_prompt"])
                    == style_key(fields["style_prompt"], fields["negative_prompt"])
                ):
                    return  # unchanged recipe: no need to materialize a preset yet
                self._pin_group(db, group, bind_members=bool(key or previous))
            fields["style_id"] = group["id"]
        elif key:
            # A preset can be deleted while a generation is running. Do not
            # attach its results to another, possibly identical preset.
            fields.update(style_id="", style_independent=True)

    def set_style_cover(self, work_id):
        with self.session(True) as db:
            group = next(
                (
                    g
                    for g in self._catalogue(db)
                    if any(w["id"] == work_id for w in g["works"])
                ),
                None,
            )
            if not group:
                row = db.execute(
                    "SELECT payload FROM works WHERE id=?", (work_id,)
                ).fetchone()
                work = decode_work(row[0]) if row else None
                if (
                    not work
                    or work.get("deleted_at")
                    or (self.work_mode_in(db) and hidden(work))
                ):
                    raise HTTPException(404, "作品不可用")
                raise HTTPException(422, "请先为作品填写画风")
            self._pin_group(db, group)
            key = group["id"]
            preset = {k: group[k] for k in ("id", "name", "prompt", "negative_prompt")}
            self._put_style(db, {**preset, "cover_id": work_id, "updated_at": now()})
        return {"id": key, "cover_id": work_id}

    def save_style(self, data, key=None):
        name = str(data.get("name", "")).strip()
        prompt = str(data.get("prompt", "")).strip()
        negative = str(data.get("negative_prompt", "")).strip()
        if not name or len(name) > 120 or len(prompt) > 30000 or len(negative) > 30000:
            raise HTTPException(422, "请检查画风名称和提示词长度")
        if not prompt:
            raise HTTPException(422, "画风正向提示词不能为空")
        item = {
            "id": key or uuid.uuid4().hex,
            "name": name,
            "prompt": prompt,
            "negative_prompt": negative,
            "updated_at": now(),
        }
        with self.session(True) as db:
            groups = self._catalogue(db)
            if key:
                group = next((g for g in groups if g["id"] == key), None)
                if not group:
                    raise HTTPException(404, "画风预设不存在")
                # Include temporarily unavailable members before the base changes;
                # they are never shown in the editor or included in suggestions.
                complete = self._style_groups(
                    db, self.rows(db), False, include_trash=True
                )
                members = next(
                    (g["works"] for g in complete if g["id"] == key), group["works"]
                )
                self._pin_group(db, {**group, "works": members})
                old = db.execute(
                    "SELECT payload FROM style_presets WHERE id=?", (key,)
                ).fetchone()
                if cover := json.loads(old[0]).get("cover_id"):
                    item["cover_id"] = cover
            # Freeze prior membership before adding a second identical preset.
            for group in groups:
                if (
                    group["id"] != key
                    and not group.get("independent")
                    and (not group.get("implicit") or key or data.get("separate"))
                    and style_key(group["prompt"], group["negative_prompt"])
                    == style_key(prompt, negative)
                ):
                    self._pin_group(db, group)
            self._put_style(db, item)
        return item

    def delete_style(self, key):
        with self.session(True) as db:
            if not db.execute("DELETE FROM style_presets WHERE id=?", (key,)).rowcount:
                raise HTTPException(404, "画风预设不存在")
            for work in self.rows(db):
                if work.get("style_id") == key:
                    self._bind(db, work, "")
        return {"ok": True}

    @staticmethod
    def _check_revision(db, revision):
        current = db.execute(
            "SELECT value FROM settings WHERE key='revision'"
        ).fetchone()[0]
        if current != revision:
            raise HTTPException(409, "图库已有变化，请刷新后重新确认")
        if Store.work_mode_in(db):
            raise HTTPException(
                409, "工作模式可能隐藏部分作品，请退出工作模式后整理画风"
            )

    def organize_styles(self, revision, source, target, work_ids, name):
        with self.session(True) as db:
            self._check_revision(db, revision)
            groups = {g["id"]: g for g in self._catalogue(db)}
            src, dest = groups.get(source), groups.get(target)
            if not src or not src["works"] or source == target or (target and not dest):
                raise HTTPException(422, "请选择要整理的画风和作品")
            if dest:
                if work_ids:
                    raise HTTPException(422, "合并画风时不能指定部分作品")
                key = dest["id"]
                # A trashed member must still have a valid parent when restored.
                complete = self._style_groups(
                    db, self.rows(db), False, include_trash=True
                )
                moved = next(g["works"] for g in complete if g["id"] == source)
                affected = moved + dest["works"]
            else:
                wanted = set(work_ids)
                moved = [w for w in src["works"] if w["id"] in wanted]
                if (
                    not name.strip()
                    or not moved
                    or len(moved) != len(wanted)
                    or len(moved) == len(src["works"])
                ):
                    raise HTTPException(
                        422, "请填写新画风名称，并在原画风中保留至少一幅作品"
                    )
                base = next((w for w in moved if w["style_prompt"]), None)
                if not base:
                    raise HTTPException(422, "新画风需要一幅有风格正向词的作品")
                key = uuid.uuid4().hex
                affected = list(src["works"])
                # Pin an unrelated legacy group if it has the new base recipe.
                # Otherwise creating the preset would silently claim its works.
                pair = style_key(base["style_prompt"], base["negative_prompt"])
                collisions = [
                    g
                    for g in groups.values()
                    if g["id"] != source
                    and not g.get("independent")
                    and style_key(g["prompt"], g["negative_prompt"]) == pair
                ]
                for group in collisions:
                    affected.extend(group["works"])
            keys = [source, key]
            if not dest:
                keys.extend(g["id"] for g in collisions if g.get("implicit"))
            undo = {
                "revision": str(int(revision) + 1),
                "token": secrets.token_hex(16),
                "works": [
                    [w["id"], w.get("style_id", ""), w.get("style_independent", False)]
                    for w in affected
                ],
                "keys": keys,
                "presets": list(
                    db.execute(
                        "SELECT id,payload FROM style_presets WHERE id IN (?,?)",
                        (source, key),
                    )
                ),
            }
            if dest:
                self._pin_group(db, dest)
                if dest["works"]:
                    # An older incoming work must not replace the main cover.
                    db.execute(
                        "UPDATE style_presets SET payload=json_insert(payload, '$.cover_id', ?) WHERE id=?",
                        (dest["works"][0]["id"], key),
                    )
                db.execute("DELETE FROM style_presets WHERE id=?", (source,))
            else:
                self._pin_group(db, src)
                for group in collisions:
                    self._pin_group(db, group)
                self._put_style(
                    db,
                    {
                        "id": key,
                        "name": name.strip(),
                        "prompt": base["style_prompt"],
                        "negative_prompt": base["negative_prompt"],
                        "updated_at": now(),
                    },
                )
            for work in moved:
                self._bind(db, work, key)
            db.execute(
                "INSERT OR REPLACE INTO settings VALUES ('style_undo', ?)",
                (encode(undo),),
            )
            return {"id": key, "token": undo["token"]}

    def undo_styles(self, token):
        with self.session(True) as db:
            row = db.execute(
                "SELECT value FROM settings WHERE key='style_undo'"
            ).fetchone()
            undo = json.loads(row[0]) if row else None
            if not undo or undo["token"] != token:
                raise HTTPException(409, "该次整理已无法撤销")
            self._check_revision(db, undo["revision"])
            db.executemany(
                "DELETE FROM style_presets WHERE id=?", [(k,) for k in undo["keys"]]
            )
            db.executemany("INSERT INTO style_presets VALUES (?,?)", undo["presets"])
            works = {w["id"]: w for w in self.rows(db)}
            for work_id, parent, independent in undo["works"]:
                work = works[work_id]
                work.update(style_id=parent, style_independent=independent)
                db.execute(
                    "UPDATE works SET payload=? WHERE id=?", (encode(work), work_id)
                )
            db.execute("DELETE FROM settings WHERE key='style_undo'")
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
            "download_dir": cfg["download_dir"],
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
        fields = validate({**defaults, **data}, Fields if restoring else NewWorkFields)
        if not restoring:
            suggested_name = fields.pop("suggested_style_name")
            self._associate(db, fields)
            if not fields["style_name"]:
                fields["style_name"] = suggested_name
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
                    if any(updated[k] != w.get(k, False if k == "style_independent" else "")
                           for k in ("style_id", "style_independent", "style_prompt", "negative_prompt")):
                        self._associate(db, updated, w)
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
