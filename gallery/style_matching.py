"""Local style comparisons. Never feed subject prompts into this module."""

import re
from collections import defaultdict, deque
from dataclasses import dataclass

from .prompt_split import QUALITY, TECHNIQUE, Blocks


@dataclass
class Part:
    key: str
    plain: str
    text: str


def parts(text):
    blocks = Blocks.parse(text)
    result = []
    for start, end, key, plain in zip(
        blocks.starts, blocks.starts[1:] + [len(text)], blocks.keys, blocks.plain
    ):
        # Keep weighted groups intact, including commas inside parentheses.
        weighted = re.fullmatch(r"\((.+):[-+]?[\d.]+\)", plain)
        if weighted:
            plain = weighted[1].strip()
        plain = re.sub(r"^artist\s*:\s*", "artist:", plain)
        if plain:
            result.append(
                Part(key, plain, text[start:end].strip().rstrip(",，;；").strip())
            )
    return result


class Recipe:
    def __init__(self, prompt, negative):
        self.positive = parts(prompt)
        self.negative = parts(negative)
        self.keys = tuple(p.key for p in self.positive)
        self.neg_keys = tuple(p.key for p in self.negative)
        self.artists, self.techniques, self.other = set(), set(), set()
        for part in self.positive:
            tag = part.plain
            if tag.startswith(("artist:", "<artist>")):
                self.artists.add(tag)
            elif TECHNIQUE.search(tag):
                self.techniques.add(tag)
            elif not QUALITY.fullmatch(tag):
                self.other.add(tag)
        self.exclusions = {p.plain for p in self.negative}

    def compare(self, other):
        score = weight = 0
        for field, importance in (
            ("artists", 45),
            ("techniques", 30),
            ("other", 15),
            ("exclusions", 10),
        ):
            a, b = getattr(self, field), getattr(other, field)
            if a or b:
                score += importance * len(a & b) / len(a | b)
                weight += importance
        return round(100 * score / weight) if weight else 0


def difference(before, after):
    # Cancel exact occurrences first so a reordered duplicate is not a weight change.
    pool = defaultdict(deque)
    for part in before:
        pool[part.key].append(part)
    remaining = []
    for part in after:
        if pool[part.key]:
            pool[part.key].popleft()
        else:
            remaining.append(part)
    plain = defaultdict(deque)
    for queue in pool.values():
        for part in queue:
            plain[part.plain].append(part.text)
    added, changed = [], []
    for part in remaining:
        if plain[part.plain]:
            changed.append(f"{plain[part.plain].popleft()} → {part.text}")
        else:
            added.append(part.text)
    return {
        "added": added,
        "removed": [s for q in plain.values() for s in q],
        "changed": changed,
    }


def match_style(
    groups, prompt, negative_prompt, *, compare_id="", exclude_id="", details=False
):
    """Return a suggestion, never modify the catalogue on read or during restore."""
    current = Recipe(prompt, negative_prompt)
    ranked = []
    # An exact previously used variant is evidence for its parent too. Avoid a
    # fuzzy chain: never apply similarity recursively to historical variations.
    learn = (
        not compare_id
        and not exclude_id
        and bool(current.artists or current.techniques or current.other)
    )
    for group in groups:
        key = group["id"]
        if (compare_id and key != compare_id) or key == exclude_id:
            continue
        if not compare_id and not exclude_id and group.get("independent"):
            continue
        base = Recipe(group["prompt"], group.get("negative_prompt", ""))
        exact = current.keys == base.keys
        paired = exact and current.neg_keys == base.neg_keys
        common = (
            current.artists & base.artists
            or current.techniques & base.techniques
            or current.other & base.other
        )
        variant = (
            learn
            and not paired
            and any(
                w.get("style_prompt") == prompt
                and w.get("negative_prompt", "") == negative_prompt
                for w in group.get("works", ())
            )
        )
        if not compare_id and not common and not variant:
            continue
        score = current.compare(base)
        if not compare_id and not exact and not variant and score < 65:
            continue
        ranked.append((paired or variant, exact, score, group, base, variant))
    if not ranked:
        return None
    ranked.sort(key=lambda item: item[:3], reverse=True)
    paired, exact, score, group, base, variant = ranked[0]
    # A negative match only disambiguates identical positives. A near tie,
    # conflicting artist set or a generic quality prefix must never auto-link.
    second = ranked[1] if len(ranked) > 1 else None
    unique = not second or (not second[0] if paired else not second[1])
    strong = (
        score >= 95
        and current.artists
        and current.artists == base.artists
        and current.techniques & base.techniques
        and (not second or score - second[2] >= 5)
    )
    auto = bool(
        not compare_id
        and not group.get("independent")
        and (unique if exact or paired else strong)
    )
    result = {
        "id": group["id"],
        "name": group["name"],
        "score": score,
        "auto": auto,
        "exact": exact,
        "variant": variant,
    }
    if details:
        result.update(
            positive=difference(base.positive, current.positive),
            negative=difference(base.negative, current.negative),
        )
    return result
