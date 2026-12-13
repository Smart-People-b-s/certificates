import test from "node:test";
import assert from "node:assert/strict";
import { transliterate } from "../src/admin/translit.js";
import { parseDayRanges, periodDays, periodMonths } from "../src/admin/dates.js";
import { parseCSV, parseRecipients, toCSV, csvCell } from "../src/admin/csv.js";
import { cleanName, resolveGender, buildSnapshot, validateCohort, cohortFromSnapshot, tokenizeGender, guessGender } from "../src/admin/snapshot.js";
import { renderCertificate } from "../src/certificate/render.js";

test("transliteration (Resolution 55)", () => {
  const t = [
    ["Іван Петренко", "IVAN PETRENKO"], ["Геннадій Іваненко", "HENNADII IVANENKO"], ["Лукʼяненко", "LUKIANENKO"],
    ["Лук'яненко", "LUKIANENKO"], ["Юлія Єрмоленко", "YULIIA YERMOLENKO"], ["Ярослав Їжак", "YAROSLAV YIZHAK"],
    ["Олена Коваленко", "OLENA KOVALENKO"], ["Вадим", "VADYM"], ["Зґорська Згуровський", "ZGORSKA ZGHUROVSKYI"],
    ["Щербина Хмельницький", "SHCHERBYNA KHMELNYTSKYI"], ["Іллєнко-Яровий", "ILLIENKO-YAROVYI"], ["Андрій", "ANDRII"],
    ["Марʼяна Мар'ян Ольга-Юрій", "MARIANA MARIAN OLHA-YURII"], ["Гаврилюк Ґудзик", "HAVRYLIUK GUDZYK"], ["Ірина", "IRYNA"], ["Дмитро Ілля", "DMYTRO ILLIA"],
  ];
  for (const [a, b] of t) assert.equal(transliterate(a), b, a);
});

test("period texts", () => {
  assert.deepEqual(periodDays(2026, 12, parseDayRanges("4-5", 2026, 12)), { uk: "4–5 ГРУДНЯ 2026", en: "DECEMBER 4–5, 2026" });
  assert.deepEqual(periodDays(2026, 7, parseDayRanges("2-3, 30-31", 2026, 7)), { uk: "2–3, 30–31 ЛИПНЯ 2026", en: "JULY 2-3 and 30-31, 2026" });
  assert.deepEqual(periodDays(2026, 7, parseDayRanges("2-3, 10, 30-31", 2026, 7)), { uk: "2–3, 10, 30–31 ЛИПНЯ 2026", en: "JULY 2-3, 10 and 30-31, 2026" });
  assert.deepEqual(periodDays(2026, 3, parseDayRanges("7", 2026, 3)), { uk: "7 БЕРЕЗНЯ 2026", en: "MARCH 7, 2026" });
  assert.deepEqual(periodMonths("2026-04", "2026-07"), { uk: "КВІТЕНЬ — ЛИПЕНЬ 2026", en: "APRIL — JULY 2026" });
  assert.deepEqual(periodMonths("2026-05", "2026-05"), { uk: "ТРАВЕНЬ 2026", en: "MAY 2026" });
  assert.deepEqual(periodMonths("2026-05", ""), { uk: "ТРАВЕНЬ 2026", en: "MAY 2026" });
  assert.deepEqual(periodMonths("2025-12", "2026-01"), { uk: "ГРУДЕНЬ 2025 — СІЧЕНЬ 2026", en: "DECEMBER 2025 — JANUARY 2026" });
  assert.throws(() => parseDayRanges("30-31", 2026, 2), /поза межами/);
  assert.throws(() => parseDayRanges("5-3", 2026, 7), /раніше/);
  assert.throws(() => parseDayRanges("1-5, 4-6", 2026, 7), /перетинаються/);
  assert.throws(() => parseDayRanges("abc", 2026, 7), /розібрати/);
  assert.throws(() => periodMonths("2026-07", "2026-04"), /раніше/);
});

test("csv parsing", () => {
  assert.deepEqual(parseCSV('a;b\r\n"x;y";"he said ""hi"""\r\n'), [["a", "b"], ["x;y", 'he said "hi"']]);
  assert.deepEqual(parseCSV("﻿a,b\n1,2\n\n3,4"), [["a", "b"], ["1", "2"], ["3", "4"]]);
  assert.deepEqual(parseCSV("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
  const r = parseRecipients("ПІБ;Стать;E-mail\nІван Петренко;ч;ivan@example.com\nОлена Коваль;ж;\nХтось;?;\n;ж;");
  assert.equal(r.recipients.length, 4);
  assert.equal(r.recipients[0].gender, "m");
  assert.equal(r.recipients[1].gender, "f");
  assert.equal(r.errors.length, 2);
  assert.ok(r.errors[0].includes("Рядок 4") && r.errors[1].includes("Рядок 5"));
  assert.match(parseRecipients("a,b\n1,2").errors.join(" "), /колонку з іменем/);
  assert.equal(parseRecipients("name_uk,gender\nA,M").recipients[0].gender, "m");
  // formula injection is neutralised on export
  assert.equal(csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(toCSV([["a", "b,c"], ["-1", "ok"]]), "a,\"b,c\"\r\n'-1,ok\r\n");
});

test("names and gender forms", () => {
  assert.equal(cleanName("  Петро   Лук'яненко "), "ПЕТРО ЛУКʼЯНЕНКО");
  assert.equal(cleanName("Лук’яненко"), "ЛУКʼЯНЕНКО");
  assert.equal(resolveGender("{завершив|завершила} навчання", "f"), "завершила навчання");
  assert.equal(resolveGender("{завершив|завершила} навчання", "m"), "завершив навчання");
  assert.equal(resolveGender("без варіантів", "f"), "без варіантів");
});

const cohort = () => ({
  issued_on: "2026-12-12",
  program_uk: "Школа продажів", program_en: "Sales School",
  action_uk: "{завершив|завершила} навчання\nна програмі управлінського розвитку", action_en: "has completed the\nmanagement development program",
  company_prefix_uk: "для компанії", company_uk: "Зразок-Агро", company_prefix_en: "for", company_en: "Zrazok-Agro",
  period_uk: "4–5 ГРУДНЯ 2026", period_en: "DECEMBER 4–5, 2026", city_uk: "Рівне", city_en: "Rivne",
  facts_uk: "42 години", facts_en: "42 hours", heading_uk: "Тури", heading_en: "Tours", rows_uk: "Завод Альфа | ЛУЦЬК\nФабрика | РІВНЕ", rows_en: "Alpha | LUTSK\nFactory | RIVNE",
  signers: [{ name_en: "Olena S", title_en: "CEO", display: "en" }, { name_en: "Max P", title_en: "Expert", name_uk: "Максим П", title_uk: "Експерт", display: "bilingual" }, { name_en: "", title_en: "" }],
  partner_logos: [],
});

test("snapshot building + rendering", () => {
  const s = buildSnapshot(cohort(), { name_uk: "Олена Коваль", name_en: "Olena Koval", gender: "f" });
  assert.equal(s.uk.name, "ОЛЕНА КОВАЛЬ");
  assert.deepEqual(s.uk.action_lines, ["завершила навчання", "на програмі управлінського розвитку"]);
  assert.equal(s.uk.company, "ЗРАЗОК-АГРО");
  assert.equal(s.uk.city, "РІВНЕ");
  assert.deepEqual(s.uk.details.rows, [["Завод Альфа", "ЛУЦЬК"], ["Фабрика", "РІВНЕ"]]);
  assert.equal(s.signers.length, 2);
  assert.equal(s.signers[1].name_uk, "Максим П");
  assert.equal(s.signers[0].name_uk, undefined);
  assert.equal("id" in s, false);
  assert.deepEqual(validateCohort(cohort()), []);
  const html = renderCertificate({ ...s, id: "AAAA-AAAA-AAAA", verify_url: "https://check.smartpeople.ua/AAAA-AAAA-AAAA" }, { logoSvg: "", electronic: true });
  assert.ok(html.includes("ОЛЕНА КОВАЛЬ") && html.includes("завершила"));
  const bare = cohort(); bare.facts_uk = bare.facts_en = bare.heading_uk = bare.heading_en = bare.rows_uk = bare.rows_en = bare.company_uk = bare.company_en = bare.city_uk = bare.city_en = "";
  const s2 = buildSnapshot(bare, { name_uk: "А", name_en: "A", gender: "m" });
  assert.equal(s2.uk.details, undefined); assert.equal(s2.uk.company, undefined); assert.equal(s2.uk.city, undefined);
});

test("cohort validation", () => {
  const c = cohort(); c.program_en = ""; c.signers = []; c.issued_on = "";
  const p = validateCohort(c);
  assert.ok(p.length >= 3);
  const d = cohort(); d.signers[0].display = "bilingual";
  assert.deepEqual(validateCohort(d), []);                // the Ukrainian part of a bilingual signer is optional
});

test("round trip: snapshot -> form -> snapshot, with gender tokens restored", () => {
  const c = cohort();
  const f = buildSnapshot(c, { name_uk: "Олена Коваль", name_en: "Olena Koval", gender: "f" });
  assert.equal(guessGender(f.uk.action_lines), "f");
  const back = cohortFromSnapshot(f, "2027-01-01");
  assert.ok(back.action_uk.startsWith("{завершив|завершила} навчання"), back.action_uk);
  const m = buildSnapshot(back, { name_uk: "Іван Коваль", name_en: "Ivan Koval", gender: "m" });
  assert.equal(m.uk.action_lines[0], "завершив навчання");
  assert.equal(back.issued_on, "2027-01-01");
  assert.deepEqual(back.signers.map((s) => s.name_en), ["Olena S", "Max P"]);
  assert.equal(tokenizeGender("успішно завершила курс"), "успішно {завершив|завершила} курс");
  assert.equal(tokenizeGender("незавершив"), "незавершив");
  assert.equal(guessGender(["завершив навчання"]), "m");
});

test("signer text: no stray slash, no duplicates", () => {
  const base = { logoSvg: "", electronic: false };
  const snap = (sg) => ({ schema: 1, uk: { name: "А" }, en: { name: "A" }, signers: [sg] });
  const r = (sg) => renderCertificate(snap(sg), base);
  const one = r({ display: "bilingual", name_uk: "Тарас Комаренко", name_en: "Taras Komarenko", title_uk: "", title_en: "CEO Smart People Business School" });
  assert.ok(one.includes("Тарас Комаренко / Taras Komarenko"));
  assert.ok(one.includes('<p class="signer__title">CEO Smart People Business School</p>'), "title must have no slash");
  const same = r({ display: "bilingual", name_uk: "", name_en: "Taras", title_uk: "CEO Smart People Business School", title_en: "ceo smart people business school" });
  assert.ok(same.includes('<p class="signer__name">Taras</p>') && !same.includes(" / "), "empty UA name and duplicate title print once");
  const two = r({ display: "bilingual", name_uk: "Максим", name_en: "Maksym", title_uk: "Експерт", title_en: "Expert" });
  assert.ok(two.includes("Експерт / Expert"));
  assert.ok(r({ display: "en", name_en: "X", title_en: "Y", name_uk: "Ікс" }).includes('<p class="signer__name">X</p>'));
});

test("certificate title uses the holder name", async () => {
  const { certificateTitle } = await import("../src/certificate/render.js");
  assert.equal(certificateTitle({ id: "8NN8-PE7Q-XS7W", en: { name: "PETRO LUKʼYANENKO" } }), "Certificate Petro Lukʼyanenko");
  assert.equal(certificateTitle({ en: { name: "ANNA-MARIA O'NEIL" } }, " · X"), "Certificate Anna-Maria O'neil · X");
  assert.equal(certificateTitle({ id: "A", en: { name: 'BAD/NAME:"?' } }), "Certificate Bad Name");
  assert.equal(certificateTitle({ id: "8NN8-PE7Q-XS7W", uk: { name: "ОЛЕНА КОВАЛЬ" } }), "Certificate Олена Коваль");
  assert.ok(!/8NN8/.test(certificateTitle({ id: "8NN8-PE7Q-XS7W", en: { name: "X Y" } })));
});
