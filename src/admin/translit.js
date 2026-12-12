/**
 * Ukrainian -> Latin transliteration by Resolution No. 55 of the Cabinet of Ministers of Ukraine (2010),
 * the system used for passports. Output is upper-case (names on certificates are upper-case).
 *
 *   initial letters:  Є Ye, Ї Yi, Й Y, Ю Yu, Я Ya   |   elsewhere: Є ie, Ї i, Й i, Ю iu, Я ia
 *   Зг -> Zgh (to avoid Zh); soft sign and apostrophes are dropped.
 */
const MAP = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", ж: "zh", з: "z", и: "y", і: "i", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
};
const INITIAL = { є: "ye", ї: "yi", й: "y", ю: "yu", я: "ya" };
const MEDIAL = { є: "ie", ї: "i", й: "i", ю: "iu", я: "ia" };
const DROP = new Set(["ь", "'", "’", "ʼ", "`", "ʼ"]);

export function transliterate(input) {
  const s = String(input ?? "").toLowerCase();
  let out = "";
  let wordStart = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (DROP.has(ch)) continue;                       // does not change "word start" state
    if (ch === "з" && s[i + 1] === "г") { out += "zgh"; i++; wordStart = false; continue; }
    if (INITIAL[ch]) { out += wordStart ? INITIAL[ch] : MEDIAL[ch]; wordStart = false; continue; }
    if (MAP[ch]) { out += MAP[ch]; wordStart = false; continue; }
    out += ch;                                        // spaces, hyphens, digits, Latin letters stay
    wordStart = /[\s\-–—.,()/]/.test(ch) ? true : /[0-9a-z]/.test(ch) ? false : wordStart;
  }
  return out.toUpperCase();
}
