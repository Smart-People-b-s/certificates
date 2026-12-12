/** CSV helpers for the group import. Everything stays in the browser. */

/** RFC 4180-style parser: quotes, doubled quotes, CRLF, BOM; delimiter is detected (, ; or tab). */
export function parseCSV(text) {
  let s = String(text ?? "").replace(/^﻿/, "");
  const firstLine = s.split(/\r?\n/, 1)[0] ?? "";
  const count = (c) => firstLine.split(c).length - 1;
  const delim = [";", "\t", ","].reduce((best, c) => (count(c) > count(best) ? c : best), ",");
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"' && field === "") inQ = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const key = (h) => String(h ?? "").toLowerCase().replace(/[\s'’ʼ`.\-_()]/g, "");
const HEAD = {
  name_uk: ["nameuk", "піб", "прізвищеімя", "імяпрізвище", "імя", "name", "піб(укр)", "піббукр", "ім’я", "прізвищетаімя"],
  name_en: ["nameen", "піб(англ)", "nameenglish", "english"],
  gender: ["gender", "стать", "sex"],
  email: ["email", "e-mail", "пошта", "електроннапошта", "емейл", "mail"],
};

export function normalizeGender(v) {
  const g = String(v ?? "").trim().toLowerCase();
  if (["m", "м", "ч", "чол", "чоловік", "чоловіча", "male", "man"].includes(g)) return "m";
  if (["f", "ж", "жін", "жінка", "жіноча", "female", "woman"].includes(g)) return "f";
  return null;
}

/**
 * Text -> { recipients: [{name_uk, name_en, gender, email, line}], errors: [string] }.
 * Required header: a name column (name_uk / ПІБ) and a gender column (gender / стать).
 */
export function parseRecipients(text) {
  const rows = parseCSV(text);
  const errors = [];
  if (rows.length < 2) return { recipients: [], errors: ["Файл порожній або містить лише заголовок"] };
  const header = rows[0].map(key);
  const find = (names) => header.findIndex((h) => names.includes(h));
  const ix = { name_uk: find(HEAD.name_uk), name_en: find(HEAD.name_en), gender: find(HEAD.gender), email: find(HEAD.email) };
  if (ix.name_uk < 0) errors.push("Не знайдено колонку з іменем (name_uk або ПІБ)");
  if (ix.gender < 0) errors.push("Не знайдено колонку зі статтю (gender або стать)");
  if (errors.length) return { recipients: [], errors };
  const cell = (r, i) => (i >= 0 ? String(r[i] ?? "").trim() : "");
  const recipients = rows.slice(1).map((r, n) => ({
    line: n + 2,
    name_uk: cell(r, ix.name_uk),
    name_en: cell(r, ix.name_en),
    gender: normalizeGender(cell(r, ix.gender)),
    email: cell(r, ix.email),
  }));
  recipients.forEach((r) => {
    if (!r.name_uk) errors.push(`Рядок ${r.line}: порожнє імʼя`);
    if (!r.gender) errors.push(`Рядок ${r.line}: стать має бути ч/ж (m/f)`);
  });
  return { recipients, errors };
}

/** Quote a cell; neutralise spreadsheet formulas (=, +, -, @) in untrusted text. */
export function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCSV = (rows) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
