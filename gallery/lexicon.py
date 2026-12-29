"""Read-only prompt sources, with a replaceable SQLite catalogue separate from the art library."""

import argparse
import gzip
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import threading
import unicodedata
import zlib
from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .store import ROOT, encode
from .work_mode import ADULT_SECTION, ADULT_TEXT, SEXUAL_TERMS

KINDS = {0: "general", 1: "artist", 3: "series", 4: "character", 5: "meta"}
MINOR_TERMS = re.compile(
    r"未成年|儿童|幼女|幼童|婴儿|女童|男童|正太|萝莉|小学生|中学生|小孩|"
    r"\b(?:loli(?:con)?|shota(?:con)?|underage|preteen|child(?:ren)?|minor)\b",
    re.IGNORECASE,
)


def excluded(section, title, body):
    # Adult categories and NSFW labels alone must not remove a recipe.
    text = f"{section} {title} {body}".replace("_", " ")
    return bool(
        MINOR_TERMS.search(text)
        and (ADULT_SECTION.search(section) or SEXUAL_TERMS.search(text))
    )


class Lookup(BaseModel):
    query: str = Field("", max_length=200)
    kind: Literal[
        "", "book", "adult", "general", "artist", "series", "character", "meta"
    ] = ""
    version: str = Field("", max_length=24)
    section: str = Field("", max_length=1000)
    saved: list[str] | None = Field(None, max_length=10000)
    offset: int = Field(0, ge=0)
    limit: int = Field(30, ge=1, le=60)


def normalize(value):
    text = unicodedata.normalize("NFKC", value).casefold()
    spaced = " ".join(text.replace("_", " ").split())
    return spaced or text.strip()


def grimoire(folder, skipped):
    with gzip.open(folder / "grimoire-sfw.json.gz", "rt", encoding="utf-8-sig") as f:
        records = json.load(f)
    if not records:
        raise ValueError("Empty Grimoire")
    seen = set()
    for row in records:
        version, section, title, prompt = row
        if not all(isinstance(s, str) and s.strip() for s in row):
            raise ValueError("Invalid recipe")
        if excluded(section, title, prompt):
            skipped["grimoire"] += 1
            continue
        # Neither title nor prompt alone identifies a recipe.
        key = "g:" + hashlib.sha256(encode(row).encode()).hexdigest()
        if key in seen:
            continue
        seen.add(key)
        yield key, "book", version, section, title, prompt, "", ""


def danbooru(folder, skipped):
    manifest = json.loads((folder / "manifest.json").read_text("utf-8-sig"))
    hashes = manifest["hashes"]
    files = [
        folder / "characters.jsonl",
        folder / "artists.jsonl",
        *sorted((folder / "tags").glob("*.jsonl")),
    ]
    if set(hashes) != {p.relative_to(folder).as_posix() for p in files}:
        raise ValueError("Incomplete Danbooru file set")
    counts = Counter()
    for path in files:
        check = hashlib.sha256()
        with path.open("rb") as f:
            for line in f:
                check.update(line)
                r = json.loads(line)
                category = r.get(
                    "category", 4 if path.name == "characters.jsonl" else None
                )
                kind = KINDS[category]
                counts[str(category)] += 1
                tag, title = r["tag"], r["name_cn"]
                if not tag.strip() or not title.strip():
                    raise ValueError("Invalid tag")
                body = " ".join([tag, r.get("name_en", ""), *r.get("aliases", [])])
                if excluded("", title, body):
                    skipped["danbooru"] += 1
                    continue
                work = " · ".join(
                    dict.fromkeys(filter(None, [r.get("work_cn"), r.get("work_en")]))
                )
                extras = [r.get("name_en"), *r.get("aliases", [])]
                aliases = " · ".join(
                    dict.fromkeys(
                        s
                        for s in extras
                        if s and s not in (title, tag.replace("_", " "))
                    )
                )
                yield "d:" + tag, kind, "", "", title, tag, work, aliases
        if check.hexdigest() != hashes[path.relative_to(folder).as_posix()]:
            raise ValueError("Danbooru file changed")
    if counts != manifest["categories"] or not counts:
        raise ValueError("Danbooru count mismatch")


def snapshot_rows(path, skipped):
    source = path.name.split(".")[0]
    with gzip.open(path, "rt", encoding="utf-8") as archive:
        header = json.loads(archive.readline())
        if header["version"] != 1 or header["source"] != source:
            raise ValueError(f"Invalid snapshot header: {path.name}")
        if header["excluded"]:
            skipped[source] = header["excluded"]
        count = 0
        for line in archive:
            kind, version, section, title, prompt, work, aliases = json.loads(line)
            if source == "grimoire" and kind == "book":
                row = [version, section, title, prompt]
                uid = "g:" + hashlib.sha256(encode(row).encode()).hexdigest()
            elif source == "danbooru" and kind in KINDS.values():
                uid = "d:" + prompt
            else:
                raise ValueError(f"Invalid entry in {path.name}")
            yield uid, kind, version, section, title, prompt, work, aliases
            count += 1
        if not count or count != header["total"]:
            raise ValueError(f"Incomplete snapshot: {path.name}")


def snapshots(directory, include_danbooru=None):
    files = [directory / "grimoire.jsonl.gz"]
    tags = directory / "danbooru.jsonl.gz"
    if include_danbooru or (include_danbooru is None and tags.is_file()):
        files.append(tags)
    return files


def build_snapshot(path, files):
    skipped = Counter()
    return _index(path, [snapshot_rows(f, skipped) for f in files], skipped)


def build(path, books, tags):
    skipped = Counter()
    return _index(path, [grimoire(books, skipped), danbooru(tags, skipped)], skipped)


def _index(path, sources, skipped):
    counts, sections, versions = Counter(), Counter(), Counter()
    with closing(sqlite3.connect(path)) as db:
        # Only the unpublished temporary file is written here. Keep the frequently
        # scanned search columns apart from the (occasionally very long) originals.
        db.executescript("""
            PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF;
            PRAGMA temp_store=MEMORY;
            CREATE TABLE terms (id INTEGER PRIMARY KEY, kind TEXT, version TEXT, section TEXT,
                                name TEXT, tag TEXT, words TEXT, adult INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE entries (id INTEGER PRIMARY KEY, uid TEXT UNIQUE, title TEXT, prompt TEXT,
                                  work TEXT, aliases TEXT);
            CREATE TABLE metadata (info TEXT);
        """)
        i = 0
        adult_sections = Counter()
        for source in sources:
            for uid, kind, version, section, title, prompt, work, aliases in source:
                i += 1
                counts[kind] += 1
                adult = False
                if version:
                    versions[version] += 1
                    sections[section] += 1
                    root = section.split(" > ", 1)[0]
                    adult = bool(ADULT_SECTION.search(root))
                    if adult:
                        adult_sections[root] += 1
                name, tag = normalize(title), normalize(prompt)
                words = " ".join(
                    dict.fromkeys([name, tag, normalize(f"{section} {work} {aliases}")])
                )
                db.execute(
                    "INSERT INTO terms VALUES (?,?,?,?,?,?,?,?)",
                    (
                        i,
                        kind,
                        version,
                        section,
                        name,
                        "" if version else tag,
                        words,
                        int(adult),
                    ),
                )
                db.execute(
                    "INSERT INTO entries VALUES (?,?,?,?,?,?)",
                    (i, uid, title, prompt, work, aliases),
                )
        info = {
            "total": i,
            "counts": counts,
            "sections": sections,
            "adult_sections": adult_sections,
            "versions": versions,
            "excluded": skipped,
            "updated": datetime.now().isoformat(timespec="seconds"),
        }
        db.execute("INSERT INTO metadata VALUES (?)", (encode(info),))
        db.execute("CREATE INDEX source ON terms(kind)")
        db.execute("CREATE INDEX adult_source ON terms(id) WHERE adult=1")
        db.commit()
        return info


class Lexicon:
    def __init__(self, directory=None, books=None, tags=None):
        # A packaged app carries a read-only starting catalogue inside its bundle.
        # A catalogue saved next to the executable (for example after a refresh)
        # takes precedence; newly built catalogues are always written there.
        frozen = getattr(sys, "frozen", False)
        home = Path(sys.executable).parent if frozen else ROOT
        bundle = Path(getattr(sys, "_MEIPASS", ROOT)) / "lexicon"
        explicit = directory or os.getenv("LUMINA_LEXICON")
        self.writable = Path(explicit) if explicit else home / "lexicon"
        if explicit or not frozen or (self.writable / "catalog.sqlite3").is_file():
            self.directory = self.writable
        elif (bundle / "catalog.sqlite3").is_file():
            self.directory = bundle
        else:
            self.directory = self.writable
        books = books or os.getenv("LUMINA_GRIMOIRE")
        tags = tags or os.getenv("LUMINA_DANBOORU")
        self.books = Path(books) if books else None
        self.tags = Path(tags) if tags else None
        self.path = self.directory / "catalog.sqlite3"
        self.snapshots = []
        if not frozen and not (books or tags) and not self.path.is_file():
            # A cache is disposable. A user-supplied catalog.sqlite3 always wins.
            self.snapshots = snapshots(ROOT / "lexicon")
            digest = hashlib.sha256(b"lumina-index-v1")
            for file in self.snapshots:
                if file.is_file():
                    with file.open("rb") as stream:
                        digest.update(hashlib.file_digest(stream, "sha256").digest())
            self.path = self.writable / ".cache" / (digest.hexdigest() + ".sqlite3")
        self.writer = threading.Lock()
        self.readers = threading.Lock()
        self._work_view = None

    def sync(self, *, only_missing=False):
        # Two first lookups (UI and MCP) must never see a half-built index.
        if not self.writer.acquire(blocking=only_missing):
            raise HTTPException(409, "提示词典正在同步，请稍后再试")
        try:
            if only_missing and self.path.is_file():
                return
            if not self.snapshots and not (self.books and self.tags):
                raise HTTPException(
                    422,
                    "更新外部词典需同时设置 LUMINA_GRIMOIRE 和 LUMINA_DANBOORU。已有词典可直接使用。",
                )
            target = self.path if self.snapshots else self.writable / "catalog.sqlite3"
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=target.parent) as stage:
                temp = Path(stage) / "next.sqlite3"
                if self.snapshots:
                    info = build_snapshot(temp, self.snapshots)
                else:
                    license_file = Path(stage) / "LICENSE.grimoire"
                    license_file.write_bytes(
                        (self.books / "LICENSE.grimoire").read_bytes()
                    )
                    info = build(temp, self.books, self.tags)
                # Windows won't replace a file with open SQLite readers.
                with self.readers:
                    if not self.snapshots:
                        license_file.replace(self.writable / license_file.name)
                    temp.replace(target)
                    self.directory = self.writable
                    self.path = target
                    self._work_view = None
                return info
        except (
            OSError,
            EOFError,
            zlib.error,
            sqlite3.Error,
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
        ) as exc:
            raise HTTPException(
                422,
                "同步失败，请检查词典快照或外部源目录、分片清单与磁盘空间。现有词典未被覆盖。",
            ) from exc
        finally:
            self.writer.release()

    @contextmanager
    def reader(self):
        if not self.path.is_file():
            self.sync(only_missing=True)
        try:
            uri = self.path.resolve().as_uri() + "?mode=ro"
            with self.readers, closing(sqlite3.connect(uri, uri=True)) as db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA mmap_size=134217728")
                yield db
        except (sqlite3.Error, ValueError, TypeError) as exc:
            raise HTTPException(503, "无法读取本地词典，请重新同步") from exc

    def prompt_kinds(self, words, work_mode=False):
        """Optional exact lookups via the existing UID index, without a catalogue rebuild."""
        if not self.path.is_file():
            return {}
        tags = {"d:" + w.replace(" ", "_"): w for w in words if 1 <= len(w) <= 150}
        ids = list(tags)
        result = {}
        try:
            with self.reader() as db:
                for start in range(0, len(ids), 500):
                    chunk = ids[start:start + 500]
                    placeholders = ",".join("?" for _ in chunk)
                    for row in db.execute(
                        f"SELECT uid, kind, adult, words FROM entries JOIN terms USING(id) "
                        f"WHERE uid IN ({placeholders})", chunk,
                    ):
                        if row["kind"] not in ("artist", "character"):
                            continue
                        if work_mode and (row["adult"] or ADULT_TEXT.search(row["words"])):
                            continue
                        result[tags[row["uid"]]] = row["kind"]
        except (HTTPException, OSError):
            return {}
        return result

    def _filtered(self, db):
        # Called under the reader lock. Keep old and embedded read-only catalogues
        # usable without a schema migration. Scan once, not on every keystroke.
        stamp = self.path.stat().st_mtime_ns
        if self._work_view is not None and self._work_view[0] == stamp:
            return self._work_view[1:]
        info = json.loads(db.execute("SELECT info FROM metadata").fetchone()[0])
        blocked = []
        counts, versions, sections = Counter(), Counter(), Counter()
        for key, kind, version, section, words in db.execute(
            "SELECT id,kind,version,section,words FROM terms WHERE adult=0"
        ):
            if ADULT_TEXT.search(words):
                blocked.append(key)
                continue
            counts[kind] += 1
            if version:
                versions[version] += 1
                sections[section] += 1
        counts.setdefault("book", 0)
        info.update(
            total=sum(counts.values()), counts=counts, versions=versions,
            sections=sections, adult_sections={},
        )
        self._work_view = stamp, info, encode(blocked)
        return self._work_view[1:]

    def info(self, work_mode=False):
        with self.reader() as db:
            if work_mode:
                return self._filtered(db)[0]
            return json.loads(db.execute("SELECT info FROM metadata").fetchone()[0])

    def search(self, data: Lookup, work_mode=False):
        conditions, args = [], []
        if data.kind == "adult":
            conditions.append("adult=1")
        elif data.kind:
            conditions.append("kind=?")
            args.append(data.kind)
        if data.version:
            conditions.append("version=?")
            args.append(data.version)
        if data.section:
            conditions.append("(section=? OR instr(section, ? || ' > ')=1)")
            args.extend([data.section, data.section])
        if data.saved is not None:
            conditions.append(
                "id IN (SELECT id FROM entries WHERE uid IN (SELECT value FROM json_each(?)))"
            )
            args.append(encode(data.saved))
        q = normalize(data.query)
        for word in dict.fromkeys(q.split()):
            conditions.append("instr(words,?)>0")
            args.append(word)
        with self.reader() as db:
            if work_mode:
                conditions.append("adult=0 AND id NOT IN (SELECT value FROM json_each(?))")
                args.append(self._filtered(db)[1])
            where = " WHERE " + " AND ".join(conditions) if conditions else ""
            if q:
                # Literal substring search works for single Han characters, punctuation,
                # and underscore-separated names; don't interpret SQL/FTS syntax.
                rows = db.execute(
                    """SELECT id, count(*) OVER () AS total FROM terms """
                    + where
                    + """
                    ORDER BY CASE WHEN name=? OR tag=? THEN 0
                        WHEN instr(name,?)=1 OR instr(tag,?)=1 THEN 1
                        WHEN instr(name,?) OR instr(tag,?) THEN 2
                        WHEN kind!='book' THEN 3 ELSE 4 END, id LIMIT ? OFFSET ?""",
                    [*args, *([q] * 6), data.limit, data.offset],
                ).fetchall()
                total = rows[0]["total"] if rows else 0
            else:
                rows = db.execute(
                    "SELECT id FROM terms" + where + " ORDER BY id LIMIT ? OFFSET ?",
                    [*args, data.limit, data.offset],
                ).fetchall()
            if not q or (not rows and data.offset):
                total = db.execute(
                    "SELECT count(*) FROM terms" + where, args
                ).fetchone()[0]
            items = [
                dict(
                    db.execute(
                        """SELECT uid, kind, version, section, title, prompt, work, aliases
                   FROM entries JOIN terms USING(id) WHERE id=?""",
                        (row["id"],),
                    ).fetchone()
                )
                for row in rows
            ]
            return {"total": total, "items": items}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build a Lumina dictionary index")
    parser.add_argument(
        "--bundle", type=Path, help="Build a clean release index from snapshots"
    )
    parser.add_argument("--include-danbooru", action="store_true")
    args = parser.parse_args()
    if args.bundle:
        files = snapshots(ROOT / "lexicon", args.include_danbooru)
        args.bundle.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=args.bundle) as stage:
            temp = Path(stage) / "catalog.sqlite3"
            info = build_snapshot(temp, files)
            temp.replace(args.bundle / "catalog.sqlite3")
    else:
        if args.include_danbooru:
            parser.error("--include-danbooru requires --bundle")
        catalog = Lexicon()
        info = catalog.sync() if catalog.books or catalog.tags else catalog.info()
    print("Indexed", info["total"], "entries")
