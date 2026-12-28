"""Resolve explicit character names at entry time, never from work titles."""

import re
import unicodedata


def character_key(name):
    text = unicodedata.normalize("NFKC", name).casefold()
    return re.sub(r"[\s_·・\-]+", "", text)


def character_names(db, exclude_id=""):
    rows = db.execute(
        """
        SELECT DISTINCT json_extract(payload, '$.character_name') AS name
        FROM works WHERE id != ? AND json_extract(payload, '$.deleted_at') IS NULL
        AND name != '' ORDER BY name
        """,
        (exclude_id,),
    )
    return {name: character_key(name) for (name,) in rows}


def _one_typo(a, b):
    """One inserted, deleted, replaced or transposed character."""
    if len(a) > len(b):
        a, b = b, a
    if len(b) - len(a) > 1 or len(a) < 3:
        return False
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            if len(a) != len(b):
                return a[i:] == b[i + 1 :]
            return a[i + 1 :] == b[i + 1 :] or (
                a[i : i + 2] == b[i : i + 2][::-1] and a[i + 2 :] == b[i + 2 :]
            )
    return len(a) != len(b)


def match_character(name, names):
    """Count distinct candidates before limiting suggestions. Never guess on ties."""
    name = name.strip()
    key = character_key(name)
    if not key or name in names:
        return {"name": name, "suggestions": []}
    exact, partial, similar = [], [], []
    for candidate, other in names.items():
        if key == other:
            exact.append(candidate)
        elif key in other:
            partial.append(candidate)
        elif _one_typo(key, other):
            similar.append(candidate)
    choices = exact or partial or similar
    if len(choices) == 1:
        other = names[choices[0]]
        # Do not guess from a single letter or silently replace a different
        # surname/suffix just because the rest of a long name is similar.
        safe_typo = (
            min(len(key), len(other)) >= 5
            and key[0] == other[0]
            and key[-1] == other[-1]
        )
        if exact or (partial and len(key) >= 2) or safe_typo:
            return {"name": choices[0], "suggestions": []}
    return {"name": name, "suggestions": choices[:6]}
