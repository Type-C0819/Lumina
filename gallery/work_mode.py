"""Non-destructive display rules. Never classify a work by its negative prompt."""

import re
import unicodedata

# These two expressions also define the original dictionary import rules.
SEXUAL_TERMS = re.compile(
    r"色情|裸露|裸体|乳头|阴茎|阴道|性交|性爱|交媾|做爱|口交|肛交|自慰|淫|"
    r"\b(?:nsfw|r18g?|hentai|nude|naked|sex(?:ual)?|porn(?:ography)?|fetish|"
    r"lewd|rape|molest|masturbat(?:e|ion)|orgasm|ejaculat(?:e|ion)|penis|vagina|"
    r"vulva|pussy|cock|dick|cum|nipple|areola)\b",
    re.IGNORECASE,
)
ADULT_SECTION = re.compile(r"涩涩|色色|r[\W_]*18|成人向|nsfw", re.IGNORECASE)


# Dictionary words are already NFKC-normalized, case-folded and de-underscored.
# ASCII boundaries also match English tags next to Chinese text.
ADULT_TEXT = re.compile(
    SEXUAL_TERMS.pattern
    + r"|涩涩|(?<![黑白红黄蓝绿紫粉橙灰棕金银])色色|成人向|(?<![生变])成人(?!物)|nsfw|r[ ._‐‑–—-]*18(?![0-9])"
    + r"|限制级|十八禁|18\s*(?:禁|\+)|性行为|性欲|性暗示|全裸|半裸|裸女|裸男|露点|露乳|裸身|裸照|乳房|乳首|性器|情趣"
    + r"|精液|强奸|无修正|エロ|\brating\s*[:= ]\s*[eq]\b"
    + r"|\b(?:adult(?! (?:woman|man|male|female|person)\b)|explicit|questionable|erotic(?:a)?|xxx|nudity|topless|bottomless|uncensored|"
    + r"nipples?|areolae|breasts?|genitals?|buttocks|anus|anal|blowjob|fellatio|cunnilingus|"
    + r"intercourse|penetration|bondage|bdsm|dildo|semen|cumshot|creampie|masturbating|orgasms?)\b",
    re.ASCII,
)


def hidden(item):
    fields = (
        "title", "original_name", "character_name", "style_name", "style_prompt",
        "positive_prompt", "name", "prompt", "aliases", "notes", "kind",
    )
    values = [item.get(key, "") for key in fields]
    text = " ".join(values + item.get("tags", []))
    text = unicodedata.normalize("NFKC", text).casefold().replace("_", " ")
    return bool(ADULT_TEXT.search(text))
