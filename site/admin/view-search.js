import { rpc, explain } from "./api.js";
import { h, badge, fmtDate, msg, debounce } from "./ui.js";

export function searchView() {
  const input = h("input", { type: "search", placeholder: "Імʼя, ID, програма або e-mail", "aria-label": "Пошук сертифікатів", autocomplete: "off" });
  const out = h("div");
  let seq = 0;

  async function run() {
    const mine = ++seq;
    out.replaceChildren(h("p", { class: "muted", text: "Пошук…" }));
    let rows;
    try { rows = await rpc("search_certificates", { p_q: input.value, p_limit: 50 }); }
    catch (e) { if (mine === seq) out.replaceChildren(msg("err", explain(e))); return; }
    if (mine !== seq) return;
    if (!rows.length) { out.replaceChildren(h("p", { class: "muted", text: "Нічого не знайдено. Апострофи, регістр і порядок слів не мають значення." })); return; }
    const tbody = h("tbody", {}, rows.map((r) =>
      h("tr", {},
        h("td", {}, h("a", { href: `#/cert/${r.id}`, class: "mono", text: r.id })),
        h("td", {}, h("div", { text: r.holder_name_uk }), h("div", { class: "muted small", text: r.holder_name_en })),
        h("td", { text: r.program_uk }),
        h("td", { text: r.period_uk ?? "" }),
        h("td", { text: fmtDate(r.issued_on) }),
        h("td", {}, badge(r.status)))));
    out.replaceChildren(
      h("div", { class: "tablewrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["ID", "Імʼя", "Програма", "Період", "Видано", "Статус"].map((t) => h("th", { text: t })))), tbody)),
      rows.length >= 50 ? h("p", { class: "hint", text: "Показано перші 50. Уточніть запит, щоб звузити результат." }) : null);
  }
  input.addEventListener("input", debounce(run, 300));
  run();
  return h("div", {},
    h("h1", { text: "Видані сертифікати" }),
    h("p", { class: "muted", text: "Знайти сертифікат людини, яка його загубила: введіть частину імені (укр. або англ.), ID, назву програми чи e-mail." }),
    h("div", { class: "row" }, input), out);
}
