import { rpc, select, explain } from "./api.js";
import { h, badge, fmtDate, msg, debounce, loadLogo, printSnapshot } from "./ui.js";

export function searchView() {
  const input = h("input", { type: "search", placeholder: "Імʼя, ID, програма або e-mail", "aria-label": "Пошук сертифікатів", autocomplete: "off" });
  const out = h("div");
  let seq = 0;

  /** One click from the list: load the snapshot, open the print dialog named after the holder ("Save as PDF"). */
  function pdfButton(r) {
    const b = h("button", { type: "button", class: "secondary small", text: "PDF", title: r.status === "valid" ? "Завантажити PDF" : "PDF доступний лише для чинних сертифікатів", "aria-label": `Завантажити PDF: ${r.holder_name_uk}`, disabled: r.status !== "valid" });
    b.addEventListener("click", async () => {
      b.disabled = true; b.textContent = "…";
      try {
        const [rows, logoSvg] = await Promise.all([select(`certificates?id=eq.${encodeURIComponent(r.id)}&select=snapshot,status`), loadLogo()]);
        if (!rows[0]) throw new Error("not found");
        if (rows[0].status !== "valid") { out.prepend(msg("err", "Цей сертифікат уже не чинний, PDF недоступний. Оновіть список.")); return; }
        printSnapshot(rows[0].snapshot, { logoSvg });
      } catch (e) { out.prepend(msg("err", explain(e))); }
      finally { b.disabled = false; b.textContent = "PDF"; }
    });
    return b;
  }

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
        h("td", {}, badge(r.status)),
        h("td", { class: "right" }, pdfButton(r)))));
    out.replaceChildren(
      h("div", { class: "tablewrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["ID", "Імʼя", "Програма", "Період", "Видано", "Статус", ""].map((t) => h("th", { text: t })))), tbody)),
      rows.length >= 50 ? h("p", { class: "hint", text: "Показано перші 50. Уточніть запит, щоб звузити результат." }) : null);
  }
  input.addEventListener("input", debounce(run, 300));
  run();
  return h("div", {},
    h("h1", { text: "Видані сертифікати" }),
    h("p", { class: "muted", text: "Знайти сертифікат людини, яка його загубила: введіть частину імені (укр. або англ.), ID, назву програми чи e-mail." }),
    h("div", { class: "row" }, input), out);
}
