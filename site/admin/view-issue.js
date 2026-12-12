import { rpc, select, explain } from "./api.js";
import { VERIFY_BASE } from "../config.js";
import { h, msg, today, debounce, previewBox, loadLogo, copyText, download } from "./ui.js";
import { transliterate } from "../src/admin/translit.js";
import { parseDayRanges, periodDays, periodMonths } from "../src/admin/dates.js";
import { parseRecipients, normalizeGender, toCSV } from "../src/admin/csv.js";
import { DEFAULT_SIGNERS, DEFAULT_CITY, DEFAULT_COMPANY_PREFIX } from "./defaults.js";
import { buildSnapshot, validateCohort, cohortFromSnapshot, guessGender } from "../src/admin/snapshot.js";

const PRESETS = [
  ["Навчання на програмі", "{завершив|завершила} навчання\nна програмі", "has completed\nthe program"],
  ["Корпоративна програма", "{завершив|завершила} навчання\nна корпоративній програмі", "has completed\nthe corporate program"],
  ["Програма управлінського розвитку", "{завершив|завершила} навчання\nна програмі управлінського розвитку", "has completed the\nmanagement development program"],
  ["Корпоративний інтенсив", "{завершив|завершила} корпоративний інтенсив", "has completed the corporate\nintensive training"],
  ["Онлайн-курс", "{завершив|завершила} онлайн-курс", "has completed the online course"],
];
const MAX_LOGO = 150 * 1024;
const SAMPLE = { name_uk: "Прізвище Імʼя", name_en: "Surname Name", gender: "m" };

export async function issueView(ctx, prefill) {
  const replace = prefill?.mode === "replace";
  const logoSvg = await loadLogo();
  const F = {};            // form controls by name
  const state = { logos: [], rows: [], signers: 3 };

  // ---------- small builders ----------
  const field = (label, control, hint) => h("div", {}, h("label", { text: label }), control, hint ? h("div", { class: "hint", text: hint }) : null);
  // "accept suggestion" chip: visible while the watched fields are empty; one click fills them
  const chips = [];
  const chip = (text, names, values) => {
    const b = h("button", { type: "button", class: "chip", text: `Підставити: ${text}`, onclick: () => { names.forEach((n, i) => { F[n].value = values[i]; }); refresh(); update(); } });
    const update = () => { b.hidden = names.some((n) => F[n].value.trim() !== ""); };
    chips.push(update); return b;
  };
  const input = (name, attrs = {}) => (F[name] = h("input", { type: "text", name, ...attrs }));
  const area = (name, attrs = {}) => (F[name] = h("textarea", { name, rows: "2", ...attrs }));

  // ---------- recipients ----------
  const rowsBody = h("tbody");
  const recMsg = h("div");
  function addRow(r = {}) {
    state.rows.push({ name_uk: "", name_en: "", gender: "", email: "", enTouched: false, ...r });
    drawRows();
  }
  function drawRows() {
    rowsBody.replaceChildren(...state.rows.map((r, i) => {
      const en = h("input", { type: "text", value: r.name_en, "aria-label": "Імʼя англійською", oninput: () => { r.name_en = en.value; r.enTouched = true; refresh(); } });
      const uk = h("input", { type: "text", value: r.name_uk, "aria-label": "Імʼя українською", placeholder: "Прізвище Імʼя", oninput: () => {
        r.name_uk = uk.value;
        if (!r.enTouched) { r.name_en = transliterate(uk.value); en.value = r.name_en; }
        refresh();
      } });
      const g = h("select", { "aria-label": "Стать", onchange: () => { r.gender = g.value; refresh(); } },
        h("option", { value: "", text: "—" }), h("option", { value: "m", text: "ч" }), h("option", { value: "f", text: "ж" }));
      g.value = r.gender;
      const em = h("input", { type: "email", value: r.email, "aria-label": "E-mail", placeholder: "необовʼязково", oninput: () => { r.email = em.value; } });
      return h("tr", {}, h("td", {}, uk), h("td", {}, en), h("td", { style: "width:80px" }, g), h("td", {}, em),
        h("td", {}, h("button", { type: "button", class: "secondary small", text: "×", "aria-label": "Видалити рядок", disabled: replace, onclick: () => { state.rows.splice(i, 1); if (!state.rows.length) state.rows.push(newRow()); drawRows(); refresh(); } })));
    }));
  }
  const newRow = () => ({ name_uk: "", name_en: "", gender: "", email: "", enTouched: false });
  const csvInput = h("input", { type: "file", accept: ".csv,text/csv,text/plain", hidden: true, onchange: async () => {
    const f = csvInput.files[0]; csvInput.value = "";
    if (!f) return;
    const { recipients, errors } = parseRecipients(await f.text());
    recMsg.replaceChildren(...(errors.length ? [msg("err", "Імпорт не виконано повністю:", h("ul", {}, errors.slice(0, 15).map((e) => h("li", { text: e }))), errors.length > 15 ? h("div", { text: `…і ще ${errors.length - 15}` }) : null)] : []));
    if (!recipients.length) return;
    const good = recipients.filter((r) => r.name_uk && r.gender);
    state.rows = state.rows.filter((r) => r.name_uk || r.name_en);
    good.forEach((r) => state.rows.push({ name_uk: r.name_uk, name_en: r.name_en || transliterate(r.name_uk), gender: r.gender, email: r.email, enTouched: !!r.name_en }));
    if (!state.rows.length) state.rows.push(newRow());
    drawRows(); refresh();
    recMsg.append(msg(errors.length ? "warn" : "ok", `Додано: ${good.length}. Перевірте англійські написання (за правилами транслітерації КМУ №55) перед видачею.`));
  } });
  const templateCsv = () => download("shablon-oderzhuvachi.csv", "﻿" + toCSV([["ПІБ", "Англійською (необов'язково)", "Стать (ч/ж)", "E-mail (необов'язково)"], ["Петренко Іван", "", "ч", ""], ["Коваль Олена", "", "ж", ""]]), "text/csv");

  // ---------- period helper ----------
  const periodErr = h("div", { class: "hint" });
  const pMode = h("select", { "aria-label": "Спосіб задати період", onchange: () => { drawPeriodInputs(); calcPeriod(); } },
    h("option", { value: "days", text: "Дні одного місяця" }), h("option", { value: "months", text: "Місяці (від – до)" }), h("option", { value: "manual", text: "Вручну" }));
  const pMonth = h("input", { type: "month", "aria-label": "Місяць", oninput: () => calcPeriod() });
  const pDays = h("input", { type: "text", placeholder: "4-5  або  2-3, 30-31", "aria-label": "Дні", oninput: () => calcPeriod() });
  const pFrom = h("input", { type: "month", "aria-label": "Від", oninput: () => calcPeriod() });
  const pTo = h("input", { type: "month", "aria-label": "До", oninput: () => calcPeriod() });
  const pBox = h("div", { class: "row c2" });
  function drawPeriodInputs() {
    pBox.replaceChildren(...(pMode.value === "days" ? [field("Місяць", pMonth), field("Дні", pDays)] : pMode.value === "months" ? [field("Від", pFrom), field("До (порожньо = один місяць)", pTo)] : []));
  }
  function calcPeriod() {
    periodErr.textContent = "";
    try {
      let p;
      if (pMode.value === "days") {
        const m = /^(\d{4})-(\d{2})$/.exec(pMonth.value);
        if (!m || !pDays.value.trim()) return;
        p = periodDays(+m[1], +m[2], parseDayRanges(pDays.value, +m[1], +m[2]));
      } else if (pMode.value === "months") {
        if (!pFrom.value) return;
        p = periodMonths(pFrom.value, pTo.value);
      } else return;
      F.period_uk.value = p.uk; F.period_en.value = p.en; refresh();
    } catch (e) { periodErr.textContent = e.message; }
  }

  // ---------- signers and logos ----------
  const signerBox = h("div");
  const SIGNER_FIELDS = ["name_en", "title_en", "name_uk", "title_uk", "display"];
  const getSigner = (i) => Object.fromEntries(SIGNER_FIELDS.map((k) => [k, F[`signer${i}_${k}`].value]));
  function setSigner(i, x) {
    SIGNER_FIELDS.forEach((k) => { F[`signer${i}_${k}`].value = x[k] ?? (k === "display" ? "en" : ""); });
    F[`signer${i}_name_uk`].closest(".row").hidden = F[`signer${i}_display`].value !== "bilingual";
  }
  const filled = (x) => (x.name_en ?? "").trim() !== "" || (x.name_uk ?? "").trim() !== "";
  const cards = [], labels = [];
  /** Order = place on the certificate: first on the left, last on the right (2 signers: left and right; 3: left, centre, right). */
  function updateLabels() {
    const present = [0, 1, 2].filter((i) => filled(getSigner(i)));
    const places = present.length === 3 ? ["зліва", "по центру", "праворуч"] : present.length === 2 ? ["зліва", "праворуч"] : ["зліва"];
    [0, 1, 2].forEach((i) => {
      const rank = present.indexOf(i);
      labels[i].textContent = `Підписант ${i + 1}` + (rank >= 0 ? ` · ${places[rank]}` : " · порожньо");
    });
  }
  function moveSigner(from, to) {
    if (from === to || to < 0 || to > 2) return;
    const data = [0, 1, 2].map(getSigner);
    const [x] = data.splice(from, 1); data.splice(to, 0, x);
    data.forEach((d, i) => setSigner(i, d));
    refresh(); updateLabels();
  }
  /** Adds a saved signer after the last one (so a "senior" person ends up on the right). */
  function addDefaultSigner(x) {
    const data = [0, 1, 2].map(getSigner);
    if (data.some((d) => d.name_en.trim() === x.name_en)) return;
    const list = data.filter(filled);
    if (list.length >= 3) return;
    list.push({ ...x });
    while (list.length < 3) list.push({});
    list.forEach((d, i) => setSigner(i, d));
    refresh(); updateLabels();
  }
  function signerRow(i) {
    const n = (k) => `signer${i}_${k}`;
    const disp = (F[n("display")] = h("select", { name: n("display"), onchange: () => { uaRow.hidden = disp.value !== "bilingual"; refresh(); } },
      h("option", { value: "en", text: "англійською" }), h("option", { value: "bilingual", text: "двомовний (UA / EN)" })));
    const copyTitle = h("button", { type: "button", class: "chip", text: "Посада однакова: скопіювати EN → UA", onclick: () => { F[n("title_uk")].value = F[n("title_en")].value; refresh(); } });
    const uaRow = h("div", { class: "row c2", hidden: true },
      field("Імʼя українською", input(n("name_uk")), "Порожнє поле або однаковий текст друкується один раз, без «/»"),
      field("Посада українською", input(n("title_uk")), null), );
    uaRow.lastChild.append(copyTitle);
    const label = h("h3", { style: "margin:0", text: `Підписант ${i + 1}` });
    labels[i] = label;
    const handle = h("span", { class: "handle", draggable: "true", title: "Перетягніть, щоб змінити місце", "aria-hidden": "true", text: "⠿" });
    const card = h("div", { class: "card signer-card" },
      h("div", { class: "actions", style: "margin:0 0 6px; justify-content:space-between" },
        h("div", { class: "actions", style: "margin:0" }, handle, label),
        h("div", { class: "actions", style: "margin:0" },
          h("button", { type: "button", class: "secondary small", text: "↑", title: "Перемістити вище (лівіше)", "aria-label": `Перемістити підписанта ${i + 1} вище`, onclick: () => moveSigner(i, i - 1) }),
          h("button", { type: "button", class: "secondary small", text: "↓", title: "Перемістити нижче (правіше)", "aria-label": `Перемістити підписанта ${i + 1} нижче`, onclick: () => moveSigner(i, i + 1) }),
          h("button", { type: "button", class: "secondary small", text: "Очистити", onclick: () => { setSigner(i, {}); refresh(); updateLabels(); } }))),
      h("div", { class: "row c3" }, field("Імʼя (EN)", input(n("name_en"))), field("Посада (EN)", input(n("title_en"))), field("Показувати", disp)),
      uaRow);
    handle.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", String(i)); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setDragImage(card, 12, 12); });
    card.addEventListener("dragover", (e) => { e.preventDefault(); card.classList.add("dragover"); });
    card.addEventListener("dragleave", () => card.classList.remove("dragover"));
    card.addEventListener("drop", (e) => { e.preventDefault(); card.classList.remove("dragover"); moveSigner(Number(e.dataTransfer.getData("text/plain")), i); });
    cards[i] = card;
    return card;
  }
  const signerButtons = h("div", { class: "actions" }, h("span", { class: "muted", text: "Швидко додати:" }),
    DEFAULT_SIGNERS.map((x) => h("button", { type: "button", class: "chip", text: x.label, onclick: () => addDefaultSigner(x) })));
  const logoBox = h("div"), logoMsg = h("div");
  function drawLogos() {
    logoBox.replaceChildren(...state.logos.map((l, i) => h("div", { class: "logo-chip" }, h("img", { src: l.src, alt: "" }),
      h("input", { type: "text", value: l.alt, placeholder: "Назва партнера", "aria-label": "Назва партнера", oninput: (e) => { l.alt = e.target.value; } }),
      h("button", { type: "button", class: "secondary small", text: "Прибрати", onclick: () => { state.logos.splice(i, 1); drawLogos(); refresh(); } }))));
  }
  const logoFile = h("input", { type: "file", accept: "image/svg+xml,image/png,image/jpeg,image/webp", hidden: true, onchange: () => {
    const f = logoFile.files[0]; logoFile.value = "";
    logoMsg.replaceChildren();
    if (!f) return;
    if (state.logos.length >= 2) { logoMsg.append(msg("err", "Не більше двох партнерських логотипів")); return; }
    if (!/^image\/(svg\+xml|png|jpeg|webp)$/.test(f.type)) { logoMsg.append(msg("err", "Дозволені SVG, PNG, JPEG, WebP")); return; }
    if (f.size > MAX_LOGO) { logoMsg.append(msg("err", "Файл завеликий (понад 150 КБ). Використайте SVG або зменшіть зображення")); return; }
    const rd = new FileReader();
    rd.onload = () => { state.logos.push({ src: String(rd.result), alt: f.name.replace(/\.[^.]+$/, "") }); drawLogos(); refresh(); };
    rd.readAsDataURL(f);
  } });

  // ---------- assemble the form ----------
  const presetSel = h("select", { "aria-label": "Готова фраза", onchange: () => {
    const p = PRESETS[+presetSel.value]; if (!p) return;
    F.action_uk.value = p[1]; F.action_en.value = p[2]; refresh();
  } }, h("option", { value: "", text: "Обрати готову фразу…" }), PRESETS.map((p, i) => h("option", { value: i, text: p[0] })));

  const form = h("div", {},
    h("fieldset", {}, h("legend", { text: "Програма" }),
      h("div", { class: "row c2" }, field("Назва програми (UA)", area("program_uk", { placeholder: "напр. Школа управління продажем" }), "Кожен рядок = новий рядок на сертифікаті"), field("Назва програми (EN)", area("program_en", { placeholder: "e.g. Sales Management School" }))),
      h("div", { class: "row" }, field("Фраза «завершив(ла)…»", presetSel)),
      h("div", { class: "row c2" },
        field("Фраза (UA)", area("action_uk", { rows: "3" }), "Варіанти за статтю: {завершив|завершила}: підставиться для кожного окремо"),
        field("Фраза (EN)", area("action_en", { rows: "3" })))),
    h("fieldset", {}, h("legend", { text: "Компанія (необовʼязково, для корпоративних груп)" }),
      h("div", { class: "row c4" }, field("Префікс (UA)", input("company_prefix_uk")), field("Назва (UA)", input("company_uk")), field("Префікс (EN)", input("company_prefix_en")), field("Назва (EN)", input("company_en"))),
      h("div", { class: "actions", style: "margin-top:0" }, chip(`«${DEFAULT_COMPANY_PREFIX.uk}» / «${DEFAULT_COMPANY_PREFIX.en}»`, ["company_prefix_uk", "company_prefix_en"], [DEFAULT_COMPANY_PREFIX.uk, DEFAULT_COMPANY_PREFIX.en]))),
    h("fieldset", {}, h("legend", { text: "Період і місце" }),
      h("div", { class: "row c2" }, field("Дата видачі", input("issued_on", { type: "date" })), field("Як задати період", pMode)),
      pBox, periodErr,
      h("div", { class: "row c2" }, field("Період (UA)", input("period_uk", { placeholder: "напр. 4–5 ГРУДНЯ 2026" })), field("Період (EN)", input("period_en", { placeholder: "e.g. DECEMBER 4–5, 2026" }))),
      h("div", { class: "row c2" }, field("Місто (UA)", input("city_uk", { placeholder: "напр. Рівне" })), field("Місто (EN)", input("city_en", { placeholder: "e.g. Rivne" }), "Заповнюється автоматично з українського, якщо не змінювати вручну")),
      h("div", { class: "actions", style: "margin-top:0" }, chip(`«${DEFAULT_CITY.uk}» / «${DEFAULT_CITY.en}»`, ["city_uk", "city_en"], [DEFAULT_CITY.uk, DEFAULT_CITY.en]))),
    h("details", { class: "card" }, h("summary", { text: "Додаткові відомості (години, тури, перелік)" }),
      h("div", { class: "row c2", style: "margin-top:12px" }, field("Факти (UA), по рядку", area("facts_uk", { placeholder: "напр. 42 години аудиторних занять" })), field("Факти (EN)", area("facts_en"))),
      h("div", { class: "row c2" }, field("Заголовок переліку (UA)", input("heading_uk")), field("Заголовок переліку (EN)", input("heading_en"))),
      h("div", { class: "row c2" }, field("Перелік (UA): «назва | місто»", area("rows_uk", { rows: "4" })), field("Перелік (EN)", area("rows_en", { rows: "4" })))),
    h("fieldset", {}, h("legend", { text: "Підписанти (1–3)" }),
      h("p", { class: "hint", text: "Порядок = місце на сертифікаті: перший зліва, останній праворуч (двоє: зліва й праворуч; троє: зліва, по центру, праворуч). Змінити порядок можна перетягуванням за ⠿ або стрілками, текст при цьому не переписується." }),
      signerButtons, signerBox),
    h("fieldset", {}, h("legend", { text: "Партнерські логотипи (0–2)" }),
      h("p", { class: "hint", text: "Бажано SVG, де текст переведено в криві. До 150 КБ кожен. Логотипи зберігаються разом із кожним сертифікатом." }),
      logoBox, logoMsg, h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", text: "Додати логотип", onclick: () => logoFile.click() }), logoFile)),
    h("fieldset", {}, h("legend", { text: replace ? "Отримувач (виправлений запис)" : "Отримувачі" }),
      h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Імʼя (UA)", "Імʼя (EN), автоматично", "Стать", "E-mail", ""].map((t) => h("th", { text: t })))), rowsBody)),
      recMsg,
      replace ? null : h("div", { class: "actions" },
        h("button", { type: "button", class: "secondary", text: "+ Додати рядок", onclick: () => { addRow(); } }),
        h("button", { type: "button", class: "secondary", text: "Імпорт CSV…", onclick: () => csvInput.click() }), csvInput,
        h("button", { type: "button", class: "secondary", text: "Шаблон CSV", onclick: templateCsv }))));

  for (let i = 0; i < 3; i++) signerBox.append(signerRow(i));

  // ---------- read / write form ----------
  const COHORT_KEYS = ["program_uk", "program_en", "action_uk", "action_en", "company_prefix_uk", "company_uk", "company_prefix_en", "company_en",
    "period_uk", "period_en", "city_uk", "city_en", "facts_uk", "facts_en", "heading_uk", "heading_en", "rows_uk", "rows_en", "issued_on"];
  function readCohort() {
    const c = Object.fromEntries(COHORT_KEYS.map((k) => [k, F[k].value]));
    c.signers = [0, 1, 2].map((i) => ({ name_en: F[`signer${i}_name_en`].value, title_en: F[`signer${i}_title_en`].value, name_uk: F[`signer${i}_name_uk`].value, title_uk: F[`signer${i}_title_uk`].value, display: F[`signer${i}_display`].value }));
    c.partner_logos = state.logos;
    return c;
  }
  function writeCohort(c) {
    COHORT_KEYS.forEach((k) => { F[k].value = c[k] ?? ""; });
    for (let i = 0; i < 3; i++) setSigner(i, c.signers?.[i] ?? {});
    updateLabels();
    state.logos = (c.partner_logos ?? []).map((l) => ({ ...l })); drawLogos();
  }

  // ---------- preview ----------
  const sampleCohortRecipient = () => state.rows.find((r) => r.name_uk.trim()) ?? SAMPLE;
  const pv = (() => {
    const snap = () => ({ ...buildSnapshot(readCohort(), { ...sampleCohortRecipient(), name_en: sampleCohortRecipient().name_en || transliterate(sampleCohortRecipient().name_uk), gender: sampleCohortRecipient().gender || "m" }), id: "XXXX-XXXX-XXXX", verify_url: `${VERIFY_BASE}XXXX-XXXX-XXXX` });
    const box = previewBox(snap(), { logoSvg });
    return { node: box.node, update: () => box.set(snap()) };
  })();
  const refresh = debounce(() => pv.update(), 250);
  const updateChips = () => chips.forEach((f) => f());
  let cityEnTouched = false;
  F.city_en.addEventListener("input", () => { cityEnTouched = true; });
  F.city_uk.addEventListener("input", () => { if (!cityEnTouched) F.city_en.value = transliterate(F.city_uk.value); });
  form.addEventListener("input", () => { refresh(); updateChips(); updateLabels(); });
  form.addEventListener("change", () => { refresh(); updateChips(); updateLabels(); });

  // ---------- start from a previous group ----------
  const previous = h("select", { "aria-label": "Почати з минулої групи", hidden: true, onchange: async () => {
    const id = previous.value; if (!id) return;
    try {
      const rows = await select(`certificates?id=eq.${id}&select=snapshot`);
      const c = cohortFromSnapshot(rows[0].snapshot, today());
      c.period_uk = c.period_en = "";                       // a new group has new dates
      writeCohort(c); cityEnTouched = true; updateChips(); pv.update();
      periodErr.textContent = "Період і дату перевірте: вони очищені для нової групи";
    } catch (e) { out.replaceChildren(msg("err", explain(e))); }
    previous.value = "";
  } }, h("option", { value: "", text: "Почати з минулої групи…" }));
  if (!prefill) {
    rpc("search_certificates", { p_q: "", p_limit: 200 }).then((rows) => {
      const seen = new Set();
      rows.forEach((r) => { if (r.program_uk && !seen.has(r.program_uk)) { seen.add(r.program_uk); previous.append(h("option", { value: r.id, text: `${r.program_uk} · ${r.period_uk ?? ""}` })); } });
      previous.hidden = seen.size === 0;
    }).catch(() => { /* optional convenience */ });
  }

  // ---------- submit ----------
  const out = h("div");
  const submit = h("button", { type: "button", text: replace ? "Замінити сертифікат" : "Перевірити й видати", onclick: () => start() });
  const recipientsProblems = (rows) => {
    const p = [];
    rows.forEach((r, i) => {
      const n = `Отримувач ${i + 1}`;
      if (!r.name_uk.trim()) p.push(`${n}: порожнє імʼя`);
      if (!r.name_en.trim()) p.push(`${n}: порожнє англійське імʼя`);
      if (!normalizeGender(r.gender)) p.push(`${n}: оберіть стать`);
    });
    return p;
  };

  async function start() {
    out.replaceChildren();
    const cohort = readCohort();
    const rows = state.rows.filter((r) => r.name_uk.trim() || r.name_en.trim() || r.email.trim());
    const problems = [...validateCohort(cohort), ...(rows.length ? recipientsProblems(rows) : ["Додайте хоча б одного отримувача"])];
    if (problems.length) { out.replaceChildren(msg("err", "Виправте перед видачею:", h("ul", {}, problems.map((p) => h("li", { text: p }))))); out.scrollIntoView({ block: "nearest" }); return; }
    submit.disabled = true;
    try {
      const items = rows.map((r) => ({ snapshot: buildSnapshot(cohort, r), email: r.email.trim() || null, _row: r }));
      let dups = [];
      if (!replace) {
        dups = await rpc("find_duplicates", { p_items: items.map((it) => ({ name_uk: it.snapshot.uk.name, program_uk: (it.snapshot.uk.program_lines ?? []).join(" "), period_uk: it.snapshot.uk.period ?? "" })) });
      }
      confirmBox(items, dups);
    } catch (e) { out.replaceChildren(msg("err", explain(e))); }
    submit.disabled = false;
  }

  function confirmBox(items, dups) {
    const dupIdx = new Set(dups.map((d) => d.index));
    const incl = h("input", { type: "checkbox", id: "incl" });
    const go = h("button", { type: "button", text: "Видати", onclick: () => doIssue(items.filter((_, i) => !dupIdx.has(i) || incl.checked)) });
    const sum = () => { const n = items.filter((_, i) => !dupIdx.has(i) || incl.checked).length; go.textContent = replace ? "Замінити" : `Видати: ${n}`; go.disabled = n === 0; };
    incl.addEventListener("change", sum);
    out.replaceChildren(h("div", { class: "card" },
      h("h3", { text: replace ? `Замінити ${prefill.oldId}?` : `Буде видано сертифікатів: ${items.length - (dups.length ? dupIdx.size : 0)}` }),
      replace ? h("p", { class: "muted", text: "Старий сертифікат лишиться доступним за своїм посиланням зі статусом «Замінений» і вказівкою на новий." }) : null,
      dups.length ? msg("warn", `Уже видано (дійсні сертифікати тієї самої людини, програми й періоду): ${dupIdx.size}`,
        h("ul", {}, dups.map((d) => h("li", {}, `${items[d.index].snapshot.uk.name}: `, h("a", { href: `#/cert/${d.id}`, target: "_blank", text: d.id })))),
        h("label", { style: "font-weight:400" }, incl, " Видати їх повторно все одно")) : null,
      h("div", { class: "tablewrap" }, h("table", {}, h("tbody", {}, items.slice(0, 200).map((it, i) => h("tr", {}, h("td", { text: it.snapshot.uk.name }), h("td", { class: "muted", text: it.snapshot.en.name }), h("td", { class: "muted", text: dupIdx.has(i) ? "уже є" : "" })))))),
      h("div", { class: "actions" }, go, h("button", { type: "button", class: "secondary", text: "Назад", onclick: () => out.replaceChildren() }))));
    sum();
  }

  async function doIssue(items) {
    out.replaceChildren(h("p", { class: "muted", text: "Видаємо…" }));
    try {
      const results = [];
      if (replace) {
        const r = await rpc("replace_certificate", { p_old: prefill.oldId, p_item: { snapshot: items[0].snapshot, email: items[0].email } });
        results.push({ ...r, name: items[0].snapshot.uk.name, email: items[0].email });
      } else {
        // batches stay below ~3 MB (logos are stored inside every snapshot); each batch is all-or-nothing
        let batch = [], size = 0;
        const flush = async () => {
          if (!batch.length) return;
          const res = await rpc("issue_certificates", { p_items: batch.map(({ snapshot, email }) => ({ snapshot, email })) });
          res.forEach((r) => results.push({ ...r, name: batch[r.index].snapshot.uk.name, email: batch[r.index].email }));
          batch = []; size = 0;
        };
        for (const it of items) {
          const s = JSON.stringify(it.snapshot).length;
          if (batch.length >= 100 || (batch.length && size + s > 3_000_000)) await flush();
          batch.push(it); size += s;
        }
        await flush();
      }
      try { localStorage.setItem("sp_last_signers", JSON.stringify({ signers: readCohort().signers })); } catch { /* ignore */ }
      showResults(results);
    } catch (e) { out.replaceChildren(msg("err", explain(e), h("div", { class: "hint", text: "Якщо видача була розбита на кілька пакетів, перевірте у «Сертифікатах», що вже збережено." }))); }
  }

  function showResults(results) {
    const csv = () => download("sertyfikaty-posylannia.csv", "﻿" + toCSV([["ID", "ПІБ", "E-mail", "Посилання"], ...results.map((r) => [r.id, r.name, r.email ?? "", r.verify_url])]), "text/csv");
    out.replaceChildren(h("div", { class: "card" },
      msg("ok", `Готово: ${results.length}`),
      h("div", { class: "tablewrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["ID", "Імʼя", "Посилання", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, results.map((r) => h("tr", {}, h("td", {}, h("a", { href: `#/cert/${r.id}`, class: "mono", text: r.id })), h("td", { text: r.name }), h("td", { class: "small", text: r.verify_url }),
          h("td", {}, h("button", { type: "button", class: "secondary small", text: "Копіювати", onclick: (e) => { copyText(r.verify_url); e.target.textContent = "Скопійовано"; } }))))))),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "secondary", text: "Завантажити CSV із посиланнями", onclick: csv }),
        h("a", { class: "btn secondary", href: "#/search", text: "До списку виданих" }))));
    out.scrollIntoView({ block: "nearest" });
  }

  // ---------- initial values ----------
  const base = prefill ? cohortFromSnapshot(prefill.snapshot, today()) : {
    issued_on: today(), signers: [{ display: "en" }],
    ...(() => { try { return JSON.parse(localStorage.getItem("sp_last_signers") || "{}"); } catch { return {}; } })(),
  };
  writeCohort(base);
  drawPeriodInputs();
  if (replace) {
    const s = prefill.snapshot;
    state.rows = [{ name_uk: s.uk.name, name_en: s.en.name, gender: guessGender(s.uk.action_lines), email: prefill.email ?? "", enTouched: true }];
  } else state.rows = [newRow()];
  drawRows();
  drawRows(); pv.update(); updateChips();

  return h("div", {},
    h("h1", { text: replace ? `Заміна сертифіката ${prefill.oldId}` : prefill ? "Новий сертифікат за зразком групи" : "Видача сертифікатів" }),
    replace ? msg("warn", "Виправте помилку (наприклад, у написанні імені). Новий сертифікат отримає нове посилання; старе покаже статус «Замінений». Стать визначено за фразою: перевірте її.") : null,
    h("div", { class: "split" },
      h("div", {}, prefill ? null : h("div", { class: "row" }, previous), form, h("div", { class: "actions" }, submit), out),
      h("div", { class: "preview-box" }, h("h3", { text: "Попередній перегляд" }), pv.node,
        h("p", { class: "hint", text: "ID і посилання на макеті умовні: справжні присвоює сервер під час видачі." }))));
}
