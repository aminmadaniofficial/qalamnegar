"""Pure-Python Persian Contextual Shaper & Rasm/Diacritic Decomposer.

Converts any Persian Unicode string into a sequence of renderable tokens, where
each letter is decomposed into:
  - class_id / class_key (one of the 70 canonical rasms/digits in spec_fa.py)
  - mark: dots / sarkesh / madd / hamza to draw around the glyph's anchor
  - join_right / join_left: whether this glyph physically connects to neighbors

Zero external dependencies (no arabic-reshaper / python-bidi needed).
"""

from __future__ import annotations
from spec_fa import BY_KEY

# Normalize Arabic variants to standard Persian codepoints
NORM_MAP = str.maketrans({
    "ي": "ی",
    "ى": "ی",
    "ك": "ک",
    "ة": "ه",
    "ۀ": "ه",
    "أ": "ا",
    "إ": "ا",
    "ؤ": "و",
    "٠": "۰", "١": "۱", "٢": "۲", "٣": "۳", "٤": "۴",
    "٥": "۵", "٦": "۶", "٧": "۷", "٨": "۸", "٩": "۹",
    "0": "۰", "1": "۱", "2": "۲", "3": "۳", "4": "۴",
    "5": "۵", "6": "۶", "7": "۷", "8": "۸", "9": "۹",
})

# Letters that connect ONLY to the right (never to the left)
RIGHT_ONLY = set("آادذرزژو")

# Letters that connect to BOTH right and left
DUAL_JOIN = set("بپتثجچحخسشصضطظعغفقکگلمنهیئ")

PERSIAN_LETTERS = RIGHT_ONLY | DUAL_JOIN
PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹"
PUNCTUATION = set(".,،؛؟!:-()«»\n ")

# Map each Persian letter -> (rasm_family, mark_code)
# mark_code encodes dots/diacritics:
#   "none", "madd", "1b", "3b", "2t", "3t", "1t", "1m", "3m",
#   "sarkesh1", "sarkesh2", "hamza_t", "2b_init"
LETTER_MAP: dict[str, tuple[str, str]] = {
    "آ": ("alef", "madd"),
    "ا": ("alef", "none"),
    "ب": ("beh", "1b"),
    "پ": ("beh", "3b"),
    "ت": ("beh", "2t"),
    "ث": ("beh", "3t"),
    "ج": ("hah", "1b"),
    "چ": ("hah", "3b"),
    "ح": ("hah", "none"),
    "خ": ("hah", "1t"),
    "د": ("dal", "none"),
    "ذ": ("dal", "1t"),
    "ر": ("reh", "none"),
    "ز": ("reh", "1t"),
    "ژ": ("reh", "3t"),
    "س": ("sin", "none"),
    "ش": ("sin", "3t"),
    "ص": ("sad", "none"),
    "ض": ("sad", "1t"),
    "ط": ("tah", "none"),
    "ظ": ("tah", "1t"),
    "ع": ("ain", "none"),
    "غ": ("ain", "1t"),
    "ف": ("feh", "1t"),
    "ق": ("qaf", "2t"),
    "ک": ("kaf", "sarkesh1"),
    "گ": ("kaf", "sarkesh2"),
    "ل": ("lam", "none"),
    "م": ("mim", "none"),
    "ن": ("nun", "1t"),
    "و": ("vav", "none"),
    "ه": ("heh", "none"),
    "ی": ("yeh", "none"),
    "ئ": ("beh", "hamza_t"),
}


def _resolve_class_key(family: str, pos: str) -> str:
    """Map (family, positional form) -> canonical key in spec_fa.CLASSES."""
    # Shared initial/medial tooth for ن and ی -> beh_init / beh_med
    if family in ("nun", "yeh") and pos in ("init", "med"):
        return f"beh_{pos}"
    # Shared initial/medial loop for ق -> feh_init / feh_med
    if family == "qaf" and pos in ("init", "med"):
        return f"feh_{pos}"
    return f"{family}_{pos}"


def shape_persian(text: str) -> list[dict]:
    """Shape Persian text into ordered RTL layout tokens (with LTR digit runs preserved).

    Each token dict has:
      - type: "glyph" | "space" | "newline" | "punct"
      - char: original character (or "لا")
      - key / class_id / display / form_fa (for type == "glyph")
      - mark: dot/diacritic code to render relative to glyph anchor
      - join_right / join_left: booleans for spline stitching
    """
    text = text.translate(NORM_MAP)
    tokens: list[dict] = []
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]

        if ch == "\u200c":  # ZWNJ (نیم‌فاصله): breaks joining without adding full space
            tokens.append({"type": "zwnj", "char": ch})
            i += 1
            continue

        if ch == "\n":
            tokens.append({"type": "newline", "char": ch})
            i += 1
            continue

        if ch.isspace():
            tokens.append({"type": "space", "char": " "})
            i += 1
            continue

        # Handle contiguous digit runs (rendered LTR inside an RTL line)
        if ch in PERSIAN_DIGITS:
            j = i
            while j < n and text[j] in PERSIAN_DIGITS:
                j += 1
            run = text[i:j]
            # Emit digit run in visual RTL order (rightmost digit first so RTL layout reads LTR!)
            for d_ch in reversed(run):
                d_val = PERSIAN_DIGITS.index(d_ch)
                key = f"d_{d_val}"
                cls = BY_KEY[key]
                tokens.append({
                    "type": "glyph",
                    "char": d_ch,
                    "key": key,
                    "class_id": cls["id"],
                    "display": cls["display"],
                    "form_fa": cls["form_fa"],
                    "mark": "none",
                    "join_right": False,
                    "join_left": False,
                    "is_digit": True,
                })
            i = j
            continue

        # Handle punctuation
        if ch in PUNCTUATION:
            tokens.append({"type": "punct", "char": ch})
            i += 1
            continue

        if ch not in PERSIAN_LETTERS:
            i += 1
            continue

        prev_ch = text[i - 1] if i > 0 else ""
        next_ch = text[i + 1] if i + 1 < n else ""

        # Check mandatory Lam-Alef ligature (ل + ا or آ)
        if ch == "ل" and next_ch in ("ا", "آ"):
            join_r = prev_ch in DUAL_JOIN
            key = "la_fin" if join_r else "la_iso"
            cls = BY_KEY[key]
            tokens.append({
                "type": "glyph",
                "char": ch + next_ch,
                "key": key,
                "class_id": cls["id"],
                "display": cls["display"],
                "form_fa": cls["form_fa"],
                "mark": "madd" if next_ch == "آ" else "none",
                "join_right": join_r,
                "join_left": False,
                "is_digit": False,
            })
            i += 2
            continue

        join_r = prev_ch in DUAL_JOIN
        join_l = (ch in DUAL_JOIN) and (next_ch in PERSIAN_LETTERS)

        if ch in RIGHT_ONLY:
            pos = "fin" if join_r else "iso"
        else:
            if join_r and join_l:
                pos = "med"
            elif join_r:
                pos = "fin"
            elif join_l:
                pos = "init"
            else:
                pos = "iso"

        family, mark = LETTER_MAP[ch]
        # Initial/medial ی gets 2 bottom dots in Persian; isolated/final ی has no dots!
        if ch == "ی" and pos in ("init", "med"):
            mark = "2b"

        key = _resolve_class_key(family, pos)
        cls = BY_KEY[key]
        tokens.append({
            "type": "glyph",
            "char": ch,
            "key": key,
            "class_id": cls["id"],
            "display": cls["display"],
            "form_fa": cls["form_fa"],
            "mark": mark,
            "join_right": join_r,
            "join_left": join_l,
            "is_digit": False,
        })
        i += 1

    return tokens


if __name__ == "__main__":
    for sample in ["سلام دنیا ۱۴۰۵", "می‌خواهم گنجشک بنویسم", "آزادی و زندگی"]:
        toks = shape_persian(sample)
        summary = " | ".join(
            f"{t['char']}->{t['key']}({t['mark']})" if t["type"] == "glyph" else t["type"]
            for t in toks
        )
        print(sample, "\n  ", summary)
