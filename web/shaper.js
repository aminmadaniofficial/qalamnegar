/*
 * Pure-JS Persian Contextual Shaper & Rasm/Diacritic Decomposer.
 * Exact 1:1 client-side mirror of shaper_fa.py so GitHub Pages works 100% statically!
 */

(() => {
  "use strict";

  const NORM_MAP = {
    "ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه", "ۀ": "ه",
    "أ": "ا", "إ": "ا", "ؤ": "و",
    "٠": "۰", "١": "۱", "٢": "۲", "٣": "۳", "٤": "۴",
    "٥": "۵", "٦": "۶", "٧": "۷", "٨": "۸", "٩": "۹",
    "0": "۰", "1": "۱", "2": "۲", "3": "۳", "4": "۴",
    "5": "۵", "6": "۶", "7": "۷", "8": "۸", "9": "۹",
  };

  const RIGHT_ONLY = new Set("آادذرزژو");
  const DUAL_JOIN = new Set("بپتثجچحخسشصضطظعغفقکگلمنهیئ");
  const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
  const PUNCT = new Set(".,،؛؟!:-()«»\n ");

  const LETTER_MAP = {
    "آ": ["alef", "madd"], "ا": ["alef", "none"],
    "ب": ["beh", "1b"], "پ": ["beh", "3b"], "ت": ["beh", "2t"], "ث": ["beh", "3t"],
    "ج": ["hah", "1b"], "چ": ["hah", "3b"], "ح": ["hah", "none"], "خ": ["hah", "1t"],
    "د": ["dal", "none"], "ذ": ["dal", "1t"],
    "ر": ["reh", "none"], "ز": ["reh", "1t"], "ژ": ["reh", "3t"],
    "س": ["sin", "none"], "ش": ["sin", "3t"],
    "ص": ["sad", "none"], "ض": ["sad", "1t"],
    "ط": ["tah", "none"], "ظ": ["tah", "1t"],
    "ع": ["ain", "none"], "غ": ["ain", "1t"],
    "ف": ["feh", "1t"], "ق": ["qaf", "2t"],
    "ک": ["kaf", "sarkesh1"], "گ": ["kaf", "sarkesh2"],
    "ل": ["lam", "none"], "م": ["mim", "none"], "ن": ["nun", "1t"],
    "و": ["vav", "none"], "ه": ["heh", "none"], "ی": ["yeh", "none"], "ئ": ["beh", "hamza_t"],
  };

  function isLetter(ch) {
    return RIGHT_ONLY.has(ch) || DUAL_JOIN.has(ch);
  }

  function resolveKey(family, pos) {
    if ((family === "nun" || family === "yeh") && (pos === "init" || pos === "med")) return `beh_${pos}`;
    if (family === "qaf" && (pos === "init" || pos === "med")) return `feh_${pos}`;
    return `${family}_${pos}`;
  }

  function shapePersian(rawText, byKey) {
    const text = Array.from(rawText || "").map((c) => NORM_MAP[c] || c).join("");
    const tokens = [];
    const n = text.length;
    let i = 0;

    while (i < n) {
      const ch = text[i];
      if (ch === "\u200c") { tokens.push({ type: "zwnj", char: ch }); i++; continue; }
      if (ch === "\n") { tokens.push({ type: "newline", char: ch }); i++; continue; }
      if (/\s/.test(ch)) { tokens.push({ type: "space", char: " " }); i++; continue; }

      if (PERSIAN_DIGITS.includes(ch)) {
        let j = i;
        while (j < n && PERSIAN_DIGITS.includes(text[j])) j++;
        const run = text.slice(i, j);
        for (const dCh of Array.from(run).reverse()) {
          const key = `d_${PERSIAN_DIGITS.indexOf(dCh)}`;
          const cls = byKey[key];
          tokens.push({
            type: "glyph", char: dCh, key, class_id: cls.id,
            display: cls.display, form_fa: cls.form_fa,
            mark: "none", join_right: false, join_left: false, is_digit: true,
          });
        }
        i = j;
        continue;
      }

      if (PUNCT.has(ch)) { tokens.push({ type: "punct", char: ch }); i++; continue; }
      if (!isLetter(ch)) { i++; continue; }

      const prevCh = i > 0 ? text[i - 1] : "";
      const nextCh = i + 1 < n ? text[i + 1] : "";

      if (ch === "ل" && (nextCh === "ا" || nextCh === "آ")) {
        const joinR = DUAL_JOIN.has(prevCh);
        const key = joinR ? "la_fin" : "la_iso";
        const cls = byKey[key];
        tokens.push({
          type: "glyph", char: ch + nextCh, key, class_id: cls.id,
          display: cls.display, form_fa: cls.form_fa,
          mark: nextCh === "آ" ? "madd" : "none",
          join_right: joinR, join_left: false, is_digit: false,
        });
        i += 2;
        continue;
      }

      const joinR = DUAL_JOIN.has(prevCh);
      const joinL = DUAL_JOIN.has(ch) && isLetter(nextCh);
      let pos;
      if (RIGHT_ONLY.has(ch)) pos = joinR ? "fin" : "iso";
      else if (joinR && joinL) pos = "med";
      else if (joinR) pos = "fin";
      else if (joinL) pos = "init";
      else pos = "iso";

      let [family, mark] = LETTER_MAP[ch];
      if (ch === "ی" && (pos === "init" || pos === "med")) mark = "2b";

      const key = resolveKey(family, pos);
      const cls = byKey[key];
      tokens.push({
        type: "glyph", char: ch, key, class_id: cls.id,
        display: cls.display, form_fa: cls.form_fa,
        mark, join_right: joinR, join_left: joinL, is_digit: false,
      });
      i++;
    }
    return tokens;
  }

  window.QalamShaper = { shapePersian };
})();
