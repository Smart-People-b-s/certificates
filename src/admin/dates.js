/** Period texts for certificates, generated from structured dates (rules: docs/SPEC.md, section 5). */

const NOM_UK = ["СІЧЕНЬ", "ЛЮТИЙ", "БЕРЕЗЕНЬ", "КВІТЕНЬ", "ТРАВЕНЬ", "ЧЕРВЕНЬ", "ЛИПЕНЬ", "СЕРПЕНЬ", "ВЕРЕСЕНЬ", "ЖОВТЕНЬ", "ЛИСТОПАД", "ГРУДЕНЬ"];
const GEN_UK = ["СІЧНЯ", "ЛЮТОГО", "БЕРЕЗНЯ", "КВІТНЯ", "ТРАВНЯ", "ЧЕРВНЯ", "ЛИПНЯ", "СЕРПНЯ", "ВЕРЕСНЯ", "ЖОВТНЯ", "ЛИСТОПАДА", "ГРУДНЯ"];
const EN = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const EN_DASH = "–";

export const daysInMonth = (year, month1) => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/** "2-3, 30-31" / "4" -> [[2,3],[30,31]] ; throws Error with a Ukrainian message on bad input. */
export function parseDayRanges(text, year, month1) {
  const max = daysInMonth(year, month1);
  const parts = String(text ?? "").split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error("Вкажіть дні, наприклад 4-5 або 2-3, 30-31");
  const out = parts.map((p) => {
    const m = /^(\d{1,2})\s*(?:[-–—]\s*(\d{1,2}))?$/.exec(p);
    if (!m) throw new Error(`Не вдалося розібрати «${p}»`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < 1 || a > max || b > max) throw new Error(`День поза межами місяця (1–${max}): «${p}»`);
    if (b < a) throw new Error(`Кінець діапазону раніше початку: «${p}»`);
    return [a, b];
  });
  out.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < out.length; i++) if (out[i][0] <= out[i - 1][1]) throw new Error("Діапазони днів перетинаються");
  return out;
}

const rng = (r, dash) => (r[0] === r[1] ? String(r[0]) : `${r[0]}${dash}${r[1]}`);

/** Days inside one month. month1 is 1..12. */
export function periodDays(year, month1, ranges) {
  const mi = month1 - 1;
  const ukDays = ranges.map((r) => rng(r, EN_DASH)).join(", ");
  const uk = `${ukDays} ${GEN_UK[mi]} ${year}`;
  let en;
  if (ranges.length === 1) {
    en = `${EN[mi]} ${rng(ranges[0], EN_DASH)}, ${year}`;
  } else {
    const parts = ranges.map((r) => rng(r, "-"));
    const last = parts.pop();
    en = `${EN[mi]} ${parts.join(", ")} and ${last}, ${year}`;
  }
  return { uk, en };
}

/** Whole months: from/to are "YYYY-MM". */
export function periodMonths(from, to) {
  const f = /^(\d{4})-(\d{2})$/.exec(from ?? "");
  const t = /^(\d{4})-(\d{2})$/.exec(to || from || "");
  if (!f || !t) throw new Error("Оберіть місяць");
  const fy = Number(f[1]), fm = Number(f[2]) - 1, ty = Number(t[1]), tm = Number(t[2]) - 1;
  if (fy > ty || (fy === ty && fm > tm)) throw new Error("Кінець періоду раніше початку");
  if (fy === ty && fm === tm) return { uk: `${NOM_UK[fm]} ${fy}`, en: `${EN[fm]} ${fy}` };
  if (fy === ty) return { uk: `${NOM_UK[fm]} — ${NOM_UK[tm]} ${fy}`, en: `${EN[fm]} — ${EN[tm]} ${fy}` };
  return { uk: `${NOM_UK[fm]} ${fy} — ${NOM_UK[tm]} ${ty}`, en: `${EN[fm]} ${fy} — ${EN[tm]} ${ty}` };
}
