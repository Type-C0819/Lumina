"""Find *boundaries* in generated prompts. Never reconstruct text from normalized tags."""

import re
from collections import defaultdict
from dataclasses import dataclass

from .lexicon import normalize

SEP = ",，;；\r\n"
PAIRS = {"(": ")", "[": "]", "{": "}", "（": "）"}
TAG = re.compile(r"<(/?)(style|artist)>", re.IGNORECASE)
WEIGHT = re.compile(r"[-+]?(?:\d{1,8}(?:\.\d{0,10})?|\.\d{1,10})::")
LABEL = re.compile(
    r"^(style(?: prompt)?|artists?|画风|风格(?:提示词)?|positive(?: prompt)?|subject|主体(?:提示词)?|正[向面](?:提示词)?)\s*[:：]",
    re.IGNORECASE,
)
QUALITY = re.compile(
    r"^(?:masterpiece|(?:best|high|amazing|great) quality|very aesthetic|absurdres|highres|newest|year 20\d\d|high complexity|杰作|最佳质量)$"
)
TECHNIQUE = re.compile(
    r"\b(?:line ?art|watercolou?r|oil painting|illustration|painterly|brush(?:work| strokes?)|cel shading|shading|rendering|anime style|digital painting|ink wash|pastels?|sketch|art style|impasto|gouache)\b|水彩|厚涂|油画|赛璐璐|线稿|插画"
)
PERSON = re.compile(
    r"^(?:\d+\s*(?:girls?|boys?|women|men|others?)|solo|no humans|group of people|portrait|full body|upper body|close[ -]up|(?:wide|medium|full|long) shot|scenery|landscape|still life|单人|双人|风景|全身|半身|特写)$"
)
ROLE = re.compile(r"^[^,()]{1,100}\s*\([^()]{1,100}\)(?:\s*\([^()]{1,100}\))*$")


def _starts(text):
    """Top-level blocks only. Unclosed groups protect everything to their right."""
    starts, stack = [], []
    i, new = 0, True
    while i < len(text):
        ch = text[i]
        if not stack and ch in SEP:
            new = True
        elif new and ch.isspace():
            pass
        else:
            if new:
                starts.append(i)
                new = False
            if ch == "\\":
                i += 2
                continue
            if ch == "<" and (tag := TAG.match(text, i)):
                name = tag[2].lower()
                if not tag[1]:
                    stack.append(name)
                elif stack and stack[-1] == name:
                    stack.pop()
                    if not stack:
                        new = True
                i = tag.end()
                continue
            if ch in PAIRS:
                stack.append(PAIRS[ch])
            elif stack and stack[-1] == ch:
                stack.pop()
            elif text.startswith("::", i) and stack and stack[-1] == "::":
                stack.pop()
                i += 2
                continue
            elif (i == 0 or text[i - 1] in SEP + " \t{[(") and (
                m := WEIGHT.match(text, i)
            ):
                stack.append("::")
                i = m.end()
                continue
        i += 1
    return starts


def _key(text):
    return re.sub(
        r"\s*[,，;；\r\n]+\s*", ",", normalize(text.strip().rstrip(SEP).strip())
    )


def _plain(key):
    # This view is used for hints only, never for exact identity or output.
    key = key.strip("{}[]")
    if m := WEIGHT.match(key):
        key = key[m.end() :].removesuffix("::")
    return key.replace("\\(", "(").replace("\\)", ")").strip()


@dataclass
class Blocks:
    text: str
    starts: list[int]
    keys: tuple[str, ...]
    plain: tuple[str, ...]

    @classmethod
    def parse(cls, text):
        starts = _starts(text)
        keys = tuple(_key(text[a:b]) for a, b in zip(starts, starts[1:] + [len(text)]))
        return cls(text, starts, keys, tuple(map(_plain, keys)))

    def offsets(self):
        # JavaScript slices in UTF-16 code units. Include both end stops for manual edits.
        offsets = [0]
        for a, b in zip([0] + self.starts[1:], self.starts[1:] + [len(self.text)]):
            offsets.append(offsets[-1] + len(self.text[a:b].encode("utf-16-le")) // 2)
        return offsets


def _kind(key, labels):
    first = key.partition(",")[0].strip()
    if (
        first.startswith(("artist:", "artist：", "<artist>", "<style>"))
        or labels.get(first) == "artist"
    ):
        return "artist"
    if QUALITY.fullmatch(first):
        return "quality"
    if PERSON.fullmatch(first) or labels.get(first) == "character":
        return "subject"
    if re.fullmatch(
        r"(?:long|short|black|white|red|blue|brown|green|silver|blonde|blond|pink|purple|school) (?:hair|eyes|dress|shirt|skirt|jacket|uniform)",
        key,
    ) or first in ("standing", "sitting", "walking", "smiling", "looking at viewer"):
        return "subject"
    if TECHNIQUE.search(key):
        return "art"
    if ROLE.fullmatch(first):
        return "subject"
    return ""


def _proposal(at, reason, *, reverse=False, auto=True, **extra):
    return dict(at=at, reason=reason, reverse=reverse, auto=auto, **extra)


def _explicit(keys):
    tagged = [
        bool(re.fullmatch(r"<(artist|style)>.*</\1>", k, re.DOTALL)) for k in keys
    ]
    if any(tagged):
        if tagged[0]:
            i = next((i for i, yes in enumerate(tagged) if not yes), len(keys))
            if not any(tagged[i:]):
                return _proposal(i, "tagged")
        elif tagged[-1]:
            i = tagged.index(True)
            if all(tagged[i:]):
                return _proposal(i, "tagged", reverse=True)
        # Do not flatten a style embedded between two subject fragments.
        return {}
    markers = [
        (i, bool(re.match(r"style|artists?|风格|画风", k)))
        for i, k in enumerate(keys)
        if LABEL.match(k)
    ]
    if len(markers) == 2 and markers[0][0] == 0 and markers[0][1] != markers[1][1]:
        return _proposal(markers[1][0], "labeled", reverse=markers[1][1])
    return None


class Library:
    """A per-request snapshot, shared across the batch. Only saved, visible styles."""

    def __init__(self, styles):
        self.by_edge = defaultdict(list)
        self.variants = defaultdict(set)
        self.relaxed = defaultdict(set)
        for index, style in enumerate(self.saved_examples(styles)):
            b = Blocks.parse(style["prompt"])
            if not b.keys:
                continue
            for key in {b.keys[0], b.keys[-1]}:
                self.by_edge[key].append((b.keys, style))
            for key in {b.plain[0], b.plain[-1]}:
                self.relaxed[key].add(b.plain)
            for word in b.plain:
                if len(word) >= 8 and not QUALITY.fullmatch(word):
                    self.variants[word].add(index)

    @staticmethod
    def saved_examples(styles):
        # Editing an associated work can leave it with a different, reusable variant.
        # Learn only from saved examples, without treating variants as the preset itself.
        seen = {style["prompt"] for style in styles}
        yield from (s for s in styles if not s.get("independent"))
        for style in styles:
            for work in style.get("works", ()):
                prompt = work["style_prompt"]
                if prompt not in seen:
                    seen.add(prompt)
                    yield {
                        "prompt": prompt,
                        "name": work.get("style_name", ""),
                        "negative_prompt": work.get("negative_prompt", ""),
                    }

    def match(self, b, negative, kinds, explicit):
        found = defaultdict(list)
        for reverse in (False, True):
            for keys, style in self.by_edge[b.keys[-1 if reverse else 0]]:
                n = len(keys)
                if reverse and n == len(b.keys):
                    continue
                if (b.keys[-n:] if reverse else b.keys[:n]) != keys:
                    continue
                at = len(b.keys) - n if reverse else n
                if explicit is not None and (
                    at != explicit.get("at") or reverse != explicit["reverse"]
                ):
                    continue
                found[n, reverse].append(style)
        if not found:
            return explicit
        (n, reverse) = max(found, key=lambda item: item[0])
        if (n, not reverse) in found:
            return {}
        candidates = found[n, reverse]
        negative_key = _key(negative)
        pair = [
            s for s in candidates if _key(s.get("negative_prompt", "")) == negative_key
        ]
        chosen = (
            pair[0]
            if len(pair) == 1
            else candidates[0]
            if len(candidates) == 1
            else None
        )
        at = len(b.keys) - n if reverse else n
        group = kinds[-n:] if reverse else kinds[:n]
        # A generic quality prefix alone is not proof of an independent style.
        weak = all(k == "quality" for k in group) or (n == 1 and group[0] == "subject")
        result = _proposal(at, "known", reverse=reverse, auto=not weak)
        if chosen and not weak:
            result["style_name"] = chosen["name"][:120]
            # Do not silently bind a preset whose actual text differs (e.g. a changed weight).
            if chosen.get("id"):
                result["style_id"] = chosen["id"]
        return result

    def relaxed_match(self, b, kinds):
        # Same ordered groups with altered weights. Suggest, but never bind a preset.
        edges = set()
        for reverse in (False, True):
            for template in self.relaxed[b.plain[-1 if reverse else 0]]:
                n = len(template)
                if n >= len(b.plain):
                    continue
                if (b.plain[-n:] if reverse else b.plain[:n]) != template:
                    continue
                flags = kinds[-n:] if reverse else kinds[:n]
                if any(k in ("art", "artist") for k in flags):
                    edges.add((n, reverse))
        if len(edges) == 1:
            n, reverse = edges.pop()
            at = len(kinds) - n if reverse else n
            return _proposal(at, "similar", reverse=reverse, auto=False)
        return {}

    def similar(self, words):
        # Weighted groups count as a unit; common quality boilerplate earns no votes.
        seen = set()
        for word in set(words):
            ids = self.variants.get(word)
            if not ids:
                continue
            if (
                len(word) >= 35
                or word.startswith("artist:")
                or not seen.isdisjoint(ids)
            ):
                return True
            seen.update(ids)
        return False


def _infer(b, kinds, library, negative):
    if not b.keys:
        return {}
    if any(
        ("<style>" in k or "<artist>" in k)
        and not re.fullmatch(r"<(artist|style)>.*</\1>", k, re.DOTALL)
        for k in b.keys
    ):
        return {}
    exact = library.match(b, negative, kinds, _explicit(b.keys))
    if exact is not None:
        return exact
    if "subject" not in kinds:
        return library.relaxed_match(b, kinds)
    at = kinds.index("subject")
    reverse = at == 0
    if reverse:
        # A trailing quality tag on its own is common in subject prompts.
        at = next(
            (i for i in range(1, len(kinds)) if kinds[i] in ("quality", "artist")), 0
        )
        if not at or "subject" in kinds[at:]:
            return {}
    style = kinds[at:] if reverse else kinds[:at]
    words = b.plain[at:] if reverse else b.plain[:at]
    art = style.count("art") + style.count("artist")
    quality = style.count("quality")
    if not style[0] or (not art and quality < 2):
        return {}
    similar = library.similar(words)
    # A small number of weak layout cues should not move a block automatically.
    strong = art and (quality >= 2 or "artist" in style or art >= 2)
    if not art and not similar:
        return {}
    if style[-1] == "" and not similar:
        # Unknown material adjacent to the boundary could already be the subject.
        strong = False
    return _proposal(
        at,
        "similar" if similar else "structure",
        reverse=reverse,
        auto=bool(strong and style.count("") <= max(2, art + quality)),
    )


def _batch_hints(blocks, kinds, results):
    # A shared edge is only a suggestion. Require three distinct continuations and
    # some artistic evidence; a repeated character or generic quality list is not a style.
    for reverse in (False, True):
        edges = defaultdict(set)
        for b, roles in zip(blocks, kinds):
            keys = b.keys[::-1] if reverse else b.keys
            flags = roles[::-1] if reverse else roles
            art = False
            for i, flag in enumerate(flags[: min(len(flags) - 1, 64)]):
                if flag == "subject":
                    break
                art |= flag in ("artist", "art")
                if art and i >= 1:
                    edges[keys[: i + 1]].add(keys[i + 1])
        for b, result in zip(blocks, results):
            if result.get("reason"):
                continue
            keys = b.keys[::-1] if reverse else b.keys
            for n in range(min(len(keys) - 1, 64), 1, -1):
                if len(edges.get(keys[:n], ())) >= 3:
                    result.update(
                        _proposal(
                            len(keys) - n if reverse else n,
                            "batch",
                            reverse=reverse,
                            auto=False,
                        )
                    )
                    break


def analyze(entries, styles, lookup):
    blocks = [Blocks.parse(text) for text, _ in entries]
    library = Library(styles)
    labels = lookup(
        {word.partition(",")[0].strip() for b in blocks for word in b.plain}
    )
    kinds = [[_kind(word, labels) for word in b.plain] for b in blocks]
    results = [
        dict(offsets=b.offsets(), **_infer(b, roles, library, negative))
        for b, roles, (_, negative) in zip(blocks, kinds, entries)
    ]
    if len(blocks) >= 3:
        _batch_hints(blocks, kinds, results)
    return results
