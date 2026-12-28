"""Export only the public dictionary rows, never the personal gallery database."""

import argparse
import gzip
import json
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "lexicon"


def export(directory=ROOT, *, source_dir=None):
    index = (source_dir or directory) / "catalog.sqlite3"
    uri = index.resolve().as_uri() + "?mode=ro"
    with (
        closing(sqlite3.connect(uri, uri=True)) as db,
        tempfile.TemporaryDirectory(dir=directory) as stage,
    ):
        db.execute("BEGIN")
        info = json.loads(db.execute("SELECT info FROM metadata").fetchone()[0])
        counts = {"grimoire": info["counts"]["book"]}
        counts["danbooru"] = info["total"] - counts["grimoire"]
        for source, total in counts.items():
            destination = Path(stage) / f"{source}.jsonl.gz"
            header = {
                "version": 1,
                "source": source,
                "total": total,
                "excluded": info["excluded"].get(source, 0),
            }
            rows = db.execute(
                """SELECT kind,version,section,title,prompt,work,aliases
                FROM terms JOIN entries USING(id) WHERE (kind='book')=? ORDER BY id""",
                (source == "grimoire",),
            )
            # Fixed gzip metadata keeps unchanged snapshots byte-identical.
            with (
                destination.open("wb") as raw,
                gzip.GzipFile(
                    filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=6
                ) as archive,
            ):
                archive.write((json.dumps(header) + "\n").encode())
                count = 0
                for row in rows:
                    line = json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                    archive.write((line + "\n").encode())
                    count += 1
            if not count or count != total:
                raise ValueError(
                    f"Unexpected {source} row count: {count}, expected {total}"
                )
        for path in Path(stage).glob("*.jsonl.gz"):
            path.replace(directory / path.name)
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source-dir",
        type=Path,
        default=ROOT,
        help="Directory containing catalog.sqlite3",
    )
    args = parser.parse_args()
    for name, count in export(source_dir=args.source_dir).items():
        path = ROOT / f"{name}.jsonl.gz"
        print(path.name, count, "entries,", path.stat().st_size, "bytes")
