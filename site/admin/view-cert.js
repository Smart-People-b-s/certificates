import { select, rpc, explain } from "./api.js";
import { certificateTitle } from "../src/certificate/render.js";
import { h, badge, fmtDate, fmtDateTime, msg, copyText, previewBox, loadLogo } from "./ui.js";

const ID_RE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;

export async function certView(id, ctx) {
  const root = h("div", {}, h("p", { class: "muted", text: "Завантаження…" }));
  if (!ID_RE.test(id)) { root.replaceChildren(msg("err", "Невірний формат ID")); return root; }

  async function load() {
    let c;
    try {
      const rows = await select(`certificates?id=eq.${id}&select=*`);
      c = rows[0];
    } catch (e) { root.replaceChildren(msg("err", explain(e))); return; }
    if (!c) { root.replaceChildren(h("p", { class: "muted", text: "Сертифікат не знайдено." }), h("a", { href: "#/search", text: "← До пошуку" })); return; }
    const role = ctx.access.role;
    const url = c.snapshot?.verify_url ?? "";
    const preview = previewBox(c.snapshot, { logoSvg: await loadLogo(), revoked: c.status !== "valid" });
    const notice = h("div");
    const panel = h("div");

    const flash = (kind, text) => notice.replaceChildren(msg(kind, text));
    const copy = h("button", { class: "secondary", text: "Копіювати посилання", onclick: async () => { const ok = await copyText(url); flash(ok ? "ok" : "err", ok ? "Посилання скопійовано" : "Не вдалося скопіювати"); } });
    const print = h("button", {
      class: "secondary", text: "Завантажити PDF", disabled: c.status !== "valid",
      onclick: () => { const t = document.title; document.title = certificateTitle(c.snapshot, " · Smart People Business School"); window.print(); setTimeout(() => (document.title = t), 500); },
    });
    const open = h("a", { class: "btn secondary", href: url, target: "_blank", rel: "noopener", text: "Відкрити публічну сторінку" });
    const actions = h("div", { class: "actions noprint" }, copy, print, open);

    if (c.status === "valid" && role !== "viewer") {
      actions.append(h("button", { class: "secondary", text: "Видати ще одному з цієї групи", onclick: () => ctx.startIssue({ snapshot: c.snapshot, mode: "copy" }) }));
    }
    if (c.status === "valid" && role === "admin") {
      actions.append(
        h("button", { class: "secondary", text: "Замінити (виправити помилку)", onclick: () => ctx.startIssue({ snapshot: c.snapshot, mode: "replace", oldId: c.id, email: c.email }) }),
        h("button", { class: "danger", text: "Відкликати…", onclick: () => revokeForm() }));
    }
    if (c.status === "revoked" && role === "admin") {
      actions.append(h("button", { class: "secondary", text: "Відновити", onclick: async (e) => {
        e.target.disabled = true;
        try { await rpc("reinstate_certificate", { p_id: c.id }); await load(); } catch (er) { e.target.disabled = false; flash("err", explain(er)); }
      } }));
    }

    function revokeForm() {
      const reason = h("input", { type: "text", maxlength: "300", placeholder: "Внутрішня причина (публічно не показується)", "aria-label": "Причина відкликання" });
      const go = h("button", { class: "danger", text: "Підтвердити відкликання", onclick: async () => {
        go.disabled = true;
        try { await rpc("revoke_certificate", { p_id: c.id, p_reason: reason.value }); await load(); } catch (er) { go.disabled = false; flash("err", explain(er)); }
      } });
      panel.replaceChildren(h("div", { class: "card noprint" },
        h("h3", { text: "Відкликання сертифіката" }),
        h("p", { class: "muted", text: "Публічна сторінка за цим посиланням покаже «Відкликано» і вимкне завантаження PDF. Запис не видаляється. Помилку імені краще виправляти кнопкою «Замінити»." }),
        reason, h("div", { class: "actions" }, go, h("button", { class: "secondary", text: "Скасувати", onclick: () => panel.replaceChildren() }))));
      reason.focus();
    }

    const kv = [
      ["ID", h("span", { class: "mono", text: c.id })],
      ["Статус", badge(c.status)],
      ["Дата видачі", fmtDate(c.issued_on)],
      ["Імʼя", `${c.holder_name_uk} / ${c.holder_name_en}`],
      ["Шаблон", `${c.template_key} v${c.template_version}`],
      ["E-mail", c.email || "—"],
      ["Створено", fmtDateTime(c.created_at)],
    ];
    if (c.status === "revoked") kv.push(["Відкликано", fmtDateTime(c.revoked_at)], ["Причина (внутрішня)", c.revoked_reason || "—"]);
    if (c.superseded_by) kv.push(["Замінено на", h("a", { href: `#/cert/${c.superseded_by}`, class: "mono", text: c.superseded_by })]);

    root.replaceChildren(
      h("p", { class: "noprint" }, h("a", { href: "#/search", text: "← До пошуку" })),
      h("h1", { class: "noprint", text: c.holder_name_uk }),
      h("dl", { class: "kv card noprint" }, kv.flatMap(([k, v]) => [h("dt", { text: k }), h("dd", {}, v)])),
      notice, actions, panel, preview.node);
  }
  await load();
  return root;
}
