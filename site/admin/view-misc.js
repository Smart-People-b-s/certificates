import { select, selectAll, rpc, factors, mfaEnroll, mfaVerify, mfaRemove, currentUser, currentAal, explain } from "./api.js";
import { h, msg, fmtDateTime, download, today } from "./ui.js";
import { toCSV } from "../src/admin/csv.js";

const ACTIONS = { issue: "Видано", update: "Зміна статусу" };

export async function auditView() {
  const root = h("div", {}, h("h1", { text: "Журнал дій" }), h("p", { class: "muted", text: "Останні 100 подій. Журнал неможливо змінити через сайт." }));
  try {
    const rows = await select("audit_log?select=*&order=at.desc&limit=100");
    root.append(h("div", { class: "tablewrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Час", "Дія", "Сертифікат", "Деталі", "Користувач"].map((t) => h("th", { text: t })))),
      h("tbody", {}, rows.map((r) => h("tr", {},
        h("td", { text: fmtDateTime(r.at) }),
        h("td", { text: ACTIONS[r.action] ?? r.action }),
        h("td", {}, r.cert_id ? h("a", { href: `#/cert/${r.cert_id}`, class: "mono", text: r.cert_id }) : ""),
        h("td", { class: "small", text: r.details?.from ? `${r.details.from} → ${r.details.to}` : (r.details?.status ?? "") }),
        h("td", { class: "small mono", text: String(r.actor ?? "").slice(0, 8) })))))));
  } catch (e) { root.append(msg("err", explain(e))); }
  return root;
}

export function backupView() {
  const out = h("div");
  const run = (kind) => async (ev) => {
    ev.target.disabled = true; out.replaceChildren(h("p", { class: "muted", text: "Завантаження даних…" }));
    try {
      const rows = await selectAll("certificates?select=*&order=created_at.asc");
      if (kind === "json") {
        download(`certificates-backup-${today()}.json`, JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, certificates: rows }, null, 1), "application/json");
      } else {
        download(`certificates-register-${today()}.csv`, "﻿" + toCSV([["ID", "Статус", "Дата видачі", "ПІБ (UA)", "Name (EN)", "Програма", "Період", "E-mail", "Посилання"],
          ...rows.map((r) => [r.id, r.status, r.issued_on, r.holder_name_uk, r.holder_name_en, (r.snapshot?.uk?.program_lines ?? []).join(" "), r.snapshot?.uk?.period ?? "", r.email ?? "", r.snapshot?.verify_url ?? ""])]), "text/csv");
      }
      out.replaceChildren(msg("ok", `Збережено записів: ${rows.length}`));
    } catch (e) { out.replaceChildren(msg("err", explain(e))); }
    ev.target.disabled = false;
  };
  return h("div", {},
    h("h1", { text: "Резервна копія" }),
    msg("warn", "Файл містить персональні дані випускників (імена, e-mail). Зберігайте його лише в закритому місці (корпоративний диск із обмеженим доступом). Не додавайте його в репозиторій GitHub: він публічний."),
    h("div", { class: "card" },
      h("p", {}, "Повна копія (JSON) дозволяє відновити всі сертифікати, включно зі знімками макетів. Реєстр (CSV) відкривається в Excel."),
      h("div", { class: "actions" },
        h("button", { text: "Завантажити повну копію (JSON)", onclick: run("json") }),
        h("button", { class: "secondary", text: "Завантажити реєстр (CSV)", onclick: run("csv") }))),
    out,
    h("p", { class: "hint", text: "Supabase безкоштовного тарифу не зберігає резервних копій автоматично: робіть цю копію регулярно (наприклад, раз на місяць і після великої видачі)." }));
}

export async function accountView(ctx) {
  const root = h("div", {}, h("h1", { text: "Акаунт і двофакторний вхід" }));
  const draw = async () => {
    let list = [];
    try { list = await factors(); } catch (e) { root.append(msg("err", explain(e))); }
    const a = ctx.access;
    const info = h("dl", { class: "kv card" },
      h("dt", { text: "E-mail" }), h("dd", { text: currentUser()?.email ?? "" }),
      h("dt", { text: "Роль" }), h("dd", { text: { viewer: "перегляд", issuer: "видача", admin: "адміністратор" }[a.role] ?? "немає доступу" }),
      h("dt", { text: "Рівень входу" }), h("dd", { text: currentAal() === "aal2" ? "з двофакторною перевіркою" : "лише пароль" }),
      h("dt", { text: "2FA обовʼязкова" }), h("dd", { text: a.mfa_required ? "так" : "поки ні" }));
    const box = h("div", { class: "card" });
    if (list.length) {
      box.append(h("h2", { text: "Двофакторна автентифікація увімкнена" }), h("p", { class: "muted", text: "Код із застосунку-автентифікатора вводиться після пароля." }),
        h("button", { class: "secondary", text: "Вимкнути", onclick: async (ev) => {
          if (a.mfa_required) { box.append(msg("err", "2FA обовʼязкова для всіх: вимкнути її може лише адміністратор бази.")); return; }
          ev.target.disabled = true;
          try { await mfaRemove(list[0].id); await refresh(); } catch (e) { ev.target.disabled = false; box.append(msg("err", explain(e))); }
        } }));
    } else {
      const start = h("button", { text: "Увімкнути двофакторну автентифікацію", onclick: async () => {
        start.disabled = true;
        try {
          const f = await mfaEnroll(`Адмінка ${new Date().toISOString().slice(0, 10)}`);
          const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", placeholder: "6-значний код", "aria-label": "Код" });
          const ok = h("button", { text: "Підтвердити", onclick: async () => {
            ok.disabled = true;
            try { await mfaVerify(f.id, code.value); await refresh(); } catch (e) { ok.disabled = false; box.append(msg("err", explain(e))); }
          } });
          box.replaceChildren(h("h2", { text: "Налаштування" }),
            h("ol", {}, h("li", { text: "Встановіть застосунок-автентифікатор (Google Authenticator, Microsoft Authenticator, 2FAS тощо)." }),
              h("li", { text: "Відскануйте QR-код або введіть ключ вручну." }), h("li", { text: "Введіть 6-значний код із застосунку." })),
            h("div", { class: "qr" }, h("img", { src: f.totp.qr_code, alt: "QR-код для автентифікатора" })),
            h("p", { class: "small" }, "Ключ вручну: ", h("span", { class: "mono", text: f.totp.secret })),
            h("div", { class: "row c2" }, code, ok));
          code.focus();
        } catch (e) { start.disabled = false; box.append(msg("err", explain(e))); }
      } });
      box.append(h("h2", { text: "Двофакторна автентифікація вимкнена" }),
        h("p", { class: "muted", text: "Рекомендовано для всіх, хто може видавати й відкликати сертифікати. Коли її налаштують усі співробітники, адміністратор бази може зробити її обовʼязковою (інструкція в кінці файлу 0002_admin.sql)." }), start);
    }
    root.replaceChildren(h("h1", { text: "Акаунт і двофакторний вхід" }), info, box);
  };
  const refresh = async () => { await draw(); };
  await draw();
  return root;
}
