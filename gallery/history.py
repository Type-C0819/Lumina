"""Bounded local candidate history, independent of works and their backups."""

import json
import logging
import uuid

from fastapi import HTTPException

from .images import inspect_image
from .store import Store, digest, encode, now
from .work_mode import hidden

LIMIT = 100


def _path(store, entry, thumb=False):
    suffix = "-thumb.webp" if thumb else "." + entry["ext"]
    return store.path / "generation_history" / (entry["id"] + suffix)


def _unlink(store, entries):
    for entry in entries:
        for thumb in (False, True):
            try:
                _path(store, entry, thumb).unlink(missing_ok=True)
            except OSError:
                logging.getLogger(__name__).warning("Could not remove a candidate history file")


def record(store, images, metadata):
    """Publish the whole batch together. Never alter the upstream image bytes."""
    (store.path / "generation_history").mkdir(exist_ok=True)
    entries = []
    created = now()
    try:
        for image in images:
            raw = image["raw"]
            info, thumb, _ = inspect_image(raw)
            fields = dict(metadata)
            if image.get("seed") is not None:
                fields["seed"] = str(image["seed"])
            item = dict(info, id=uuid.uuid4().hex, created_at=created, fields=fields)
            entries.append(item)
            _path(store, item).write_bytes(raw)
            _path(store, item, True).write_bytes(thumb)
        with store.session(True) as db:
            # Show candidate 1 first, then 2, etc. within the newest batch.
            for item, image in reversed(list(zip(entries, images))):
                db.execute("INSERT INTO generation_history VALUES (?, ?, ?)",
                           (item["id"], digest(image["raw"]), encode(item)))
            expired = [json.loads(row[0]) for row in db.execute(
                "SELECT payload FROM generation_history ORDER BY rowid DESC LIMIT -1 OFFSET ?", (LIMIT,)
            )]
            db.executemany("DELETE FROM generation_history WHERE id=?", [(item["id"],) for item in expired])
    except Exception:
        _unlink(store, entries)
        raise
    _unlink(store, expired)
    return entries


def _visible(db, key=None, fingerprint=None):
    # An archived candidate can acquire an NSFW tag later. Match the original
    # bytes even if the work is now in the trash.
    work_mode = Store.work_mode_in(db)
    rows = db.execute(
        """SELECT h.payload, w.payload FROM generation_history h
           LEFT JOIN works w ON w.hash=h.hash WHERE (? IS NULL OR h.id=?)
           AND (? IS NULL OR h.hash=?) ORDER BY h.rowid DESC""",
        (key, key, fingerprint, fingerprint)
    )
    for payload, linked in rows:
        item = json.loads(payload)
        work = json.loads(linked) if linked else {}
        if work_mode and (hidden(item["fields"]) or hidden(work)):
            continue
        item["work_id"] = None if work.get("deleted_at") else work.get("id")
        yield item


def original_fields(store, raw):
    # Consult the same visibility rules as the history page. A repeated byte stream
    # with conflicting generation records cannot identify a unique set of prompts.
    with store.session() as db:
        fields = [item["fields"] for item in _visible(db, fingerprint=digest(raw))]
    if fields and all(f == fields[0] for f in fields):
        return fields[0]
    return None


def recent(store):
    with store.session() as db:
        return list(_visible(db))


def _lookup(db, key):
    row = db.execute("SELECT payload FROM generation_history WHERE id=?", (key,)).fetchone()
    if not row:
        raise HTTPException(404, "这张图已不在生图历史中")
    return json.loads(row[0])


def media(store, key, thumb=False):
    with store.session() as db:
        item = next(_visible(db, key), None)
        if not item:
            raise HTTPException(404, "这张图已不在生图历史中")
        path = _path(store, item, thumb)
    if not path.is_file():
        raise HTTPException(404, "生图历史文件未找到")
    return path, item


def file(store, key, thumb=False):
    return media(store, key, thumb)[0]


def remove(store, key):
    with store.session(True) as db:
        entry = _lookup(db, key)
        db.execute("DELETE FROM generation_history WHERE id=?", (key,))
    _unlink(store, [entry])
