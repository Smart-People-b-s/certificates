/** Builds the frozen certificate snapshot (schema v1) from the issue form. Pure functions, no DOM. */

export const APOSTROPHE = "ʼ";

/** Name for printing: collapse spaces, one apostrophe form (U+02BC), upper case. */
export function cleanName(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim().replace(/['’`]/g, APOSTROPHE).toUpperCase();
}

/** "{завершив|завершила}" -> chosen by gender: first for "m", second for "f". */
export function resolveGender(text, gender) {
  return String(text ?? "").replace(/\{([^{}|]*)\|([^{}|]*)\}/g, (_, m, f) => (gender === "f" ? f : m));
}

export const lines = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const rows = (text) => lines(text).map((l) => l.split("|").map((c) => c.trim())).map(([a, b = ""]) => [a, b]);
const up = (s) => String(s ?? "").trim().toUpperCase();

const INTRO = { uk: "Цей сертифікат засвідчує, що", en: "This is to certify that" };

function side(c, lang, name, gender) {
  const L = lang;
  const o = { intro: INTRO[L], name };
  const action = lines(resolveGender(c[`action_${L}`], gender));
  if (action.length) o.action_lines = action;
  const prog = lines(c[`program_${L}`]);
  if (prog.length) o.program_lines = prog;
  if (c[`company_${L}`]?.trim()) {
    o.company = up(c[`company_${L}`]);
    if (c[`company_prefix_${L}`]?.trim()) o.company_prefix = c[`company_prefix_${L}`].trim();
  }
  if (c[`period_${L}`]?.trim()) o.period = up(c[`period_${L}`]);
  if (c[`city_${L}`]?.trim()) o.city = up(c[`city_${L}`]);
  const facts = lines(c[`facts_${L}`]);
  const heading = (c[`heading_${L}`] ?? "").trim();
  const r = rows(c[`rows_${L}`]);
  if (facts.length || heading || r.length) {
    o.details = {};
    if (facts.length) o.details.facts = facts;
    if (heading) o.details.list_heading = heading;
    if (r.length) o.details.rows = r;
  }
  return o;
}

/**
 * @param cohort    form values shared by the whole group (see site/admin/admin.js)
 * @param recipient {name_uk, name_en, gender}
 * The server adds id, status and verify_url; "preview" ids here are only for the on-screen preview.
 */
export function buildSnapshot(cohort, recipient) {
  const signers = (cohort.signers ?? [])
    .filter((s) => (s.name_en ?? "").trim() || (s.name_uk ?? "").trim())
    .map((s) => {
      const o = { name_en: s.name_en.trim(), title_en: (s.title_en ?? "").trim(), display: s.display === "bilingual" ? "bilingual" : "en" };
      if (o.display === "bilingual") { o.name_uk = (s.name_uk ?? "").trim(); o.title_uk = (s.title_uk ?? "").trim(); }
      return o;
    });
  return {
    schema: 1,
    issued_on: cohort.issued_on,
    template: { key: "standard", version: 1, theme: "smartpeople" },
    partner_logos: (cohort.partner_logos ?? []).map((l) => ({ src: l.src, alt: (l.alt ?? "").trim() || "Partner" })),
    uk: side(cohort, "uk", cleanName(recipient.name_uk), recipient.gender),
    en: side(cohort, "en", cleanName(recipient.name_en), recipient.gender),
    signers,
  };
}

/** Problems with the group form (Ukrainian messages); empty array = OK. */
export function validateCohort(c) {
  const p = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.issued_on ?? "")) p.push("Вкажіть дату видачі");
  if (!lines(c.program_uk).length) p.push("Вкажіть назву програми (українською)");
  if (!lines(c.program_en).length) p.push("Вкажіть назву програми (англійською)");
  if (!lines(c.action_uk).length || !lines(c.action_en).length) p.push("Заповніть фразу «завершив(ла) …» українською й англійською");
  if (!(c.period_uk ?? "").trim() || !(c.period_en ?? "").trim()) p.push("Вкажіть період навчання (UA та EN)");
  const s = (c.signers ?? []).filter((x) => (x.name_en ?? "").trim());
  if (s.length < 1) p.push("Потрібен щонайменше один підписант");
  s.forEach((x, i) => {
    if (!(x.title_en ?? "").trim()) p.push(`Підписант ${i + 1}: вкажіть посаду`);
    if (x.display === "bilingual" && (!(x.name_uk ?? "").trim() || !(x.title_uk ?? "").trim())) p.push(`Підписант ${i + 1}: для двомовного підпису потрібні імʼя й посада українською`);
  });
  if ((c.partner_logos ?? []).length > 2) p.push("Не більше двох партнерських логотипів");
  return p;
}

const VERBS = [["завершив", "завершила"], ["пройшов", "пройшла"], ["закінчив", "закінчила"], ["виконав", "виконала"]];
const NOT_LETTER_BEFORE = "(?<![\\p{L}])", NOT_LETTER_AFTER = "(?![\\p{L}])";

/** Puts "{завершив|завершила}" tokens back in place of a gendered verb ("\b" does not work for Cyrillic). */
export function tokenizeGender(text) {
  return VERBS.reduce((acc, [m, f]) => acc.replace(new RegExp(`${NOT_LETTER_BEFORE}(${m}|${f})${NOT_LETTER_AFTER}`, "gu"), `{${m}|${f}}`), String(text ?? ""));
}
/** "f" if the Ukrainian action lines use a feminine verb, else "m". */
export function guessGender(actionLines) {
  const t = (actionLines ?? []).join(" ");
  return VERBS.some(([, f]) => new RegExp(`${NOT_LETTER_BEFORE}${f}${NOT_LETTER_AFTER}`, "u").test(t)) ? "f" : "m";
}

/** Reverse of buildSnapshot: form values from a stored snapshot ("issue another one like this", "replace"). */
export function cohortFromSnapshot(s, todayISO) {
  const j = (a) => (a ?? []).join("\n");
  const side = (o, L) => ({
    [`program_${L}`]: j(o?.program_lines), [`action_${L}`]: tokenizeGender(j(o?.action_lines)),
    [`company_prefix_${L}`]: o?.company_prefix ?? "", [`company_${L}`]: o?.company ?? "",
    [`period_${L}`]: o?.period ?? "", [`city_${L}`]: o?.city ?? "",
    [`facts_${L}`]: j(o?.details?.facts), [`heading_${L}`]: o?.details?.list_heading ?? "",
    [`rows_${L}`]: (o?.details?.rows ?? []).map((r) => r.join(" | ")).join("\n"),
  });
  return {
    ...side(s.uk, "uk"), ...side(s.en, "en"),
    issued_on: todayISO,
    signers: (s.signers ?? []).map((x) => ({ name_en: x.name_en ?? "", title_en: x.title_en ?? "", name_uk: x.name_uk ?? "", title_uk: x.title_uk ?? "", display: x.display ?? "en" })),
    partner_logos: (s.partner_logos ?? []).map((l) => ({ src: l.src, alt: l.alt })),
  };
}
