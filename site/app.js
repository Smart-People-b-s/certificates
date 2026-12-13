// Public verification page: looks a certificate up by ID and shows it with its live status.
// Texts coming from the database are only ever inserted with textContent or through the
// escaping renderer, never as raw HTML.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import { renderCertificate, certificateTitle } from "./src/certificate/render.js";

const ID_RE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;
const app = document.getElementById("app");
const BASE = document.querySelector("base")?.getAttribute("href") ?? "/";

/** Accept "k7m4 9qxb-2tda", "K7M49QXB2TDA" etc. and return the canonical form (or null). */
function normalizeId(raw) {
  const s = String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 12) return null;
  const id = `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
  return ID_RE.test(id) ? id : null;
}

function idFromLocation() {
  const q = new URLSearchParams(location.search).get("c");
  if (q) return { raw: q, id: normalizeId(q) };
  const path = decodeURIComponent(location.pathname);
  const rel = path.startsWith(BASE) ? path.slice(BASE.length) : path.replace(/^\//, "");
  const seg = rel.split("/").filter(Boolean)[0];
  if (!seg || seg === "index.html" || seg === "404.html") return { raw: "", id: null };
  return { raw: seg, id: normalizeId(seg) };
}

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids) n.append(kid);
  return n;
}

const fmtDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};

function showFinder(message) {
  document.title = "Перевірка сертифіката · Smart People Business School";
  const input = el("input", { type: "text", inputmode: "text", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", placeholder: "XXXX-XXXX-XXXX", "aria-label": "ID сертифіката / Certificate ID", maxlength: "20" });
  const err = el("p", { class: "hint", role: "alert" });
  const form = el("form", { class: "finder" }, input, el("button", { type: "submit", text: "Перевірити / Verify" }));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = normalizeId(input.value);
    if (!id) { err.textContent = "Невірний формат ID. Приклад: K7M4-9QXB-2TDA / Invalid ID format."; return; }
    location.assign(BASE + id);
  });
  app.replaceChildren(
    el("h1", { text: "Перевірка сертифіката" }),
    el("p", { class: "sub", text: "Введіть ID, надрукований унизу сертифіката. / Enter the ID printed at the bottom of the certificate." }),
    el("div", { class: "card" }, form, err, el("p", { class: "hint", text: message ?? "" }))
  );
  input.focus();
}

function statusBox(kind, icon, title, text, extra) {
  const body = el("div", {}, el("div", { class: "status__title", text: title }), el("div", { class: "status__text", text }));
  if (extra) body.append(extra);
  return el("div", { class: `status status--${kind}`, role: "status" }, el("div", { class: "status__icon", "aria-hidden": "true", text: icon }), body);
}

function fitScaler(viewport, scaler) {
  const w = scaler.offsetWidth || 794;
  const k = Math.min(1, viewport.clientWidth / w);
  scaler.style.transform = `scale(${k})`;
  viewport.style.height = `${scaler.offsetHeight * k}px`;
}

async function lookup(id) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_certificate`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ p_id: id }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json(); // object, or null when the ID is unknown
}

let logoSvgPromise;
const loadLogo = () => (logoSvgPromise ??= fetch("src/themes/smartpeople-logo.svg").then((r) => (r.ok ? r.text() : "")).catch(() => ""));

async function showCertificate(id) {
  app.replaceChildren(el("p", { class: "loading", text: "Перевіряємо… / Verifying…" }));
  let rec;
  try {
    rec = await lookup(id);
  } catch {
    // A network or server problem is NOT the same as "certificate does not exist".
    const retry = el("button", { type: "button", text: "Спробувати ще раз / Try again" });
    retry.addEventListener("click", () => showCertificate(id));
    app.replaceChildren(
      statusBox("superseded", "!", "Не вдалося виконати перевірку / Verification unavailable", "Тимчасова помилка зʼєднання. Це не означає, що сертифікат недійсний. / A temporary connection problem; it does not mean the certificate is invalid."),
      el("div", { class: "actions" }, retry)
    );
    return;
  }

  if (!rec) {
    document.title = "Сертифікат не знайдено";
    app.replaceChildren(
      statusBox("revoked", "✕", "Сертифікат не знайдено / Certificate not found", "У реєстрі немає запису з таким ID. Перевірте, чи правильно введено ID. / No record with this ID exists. Please check the ID."),
      el("div", { class: "actions" }, el("a", { class: "btn secondary", href: BASE, text: "Ввести інший ID / Enter another ID" }))
    );
    return;
  }

  document.title = certificateTitle(rec.snapshot, " · Smart People Business School");
  const logoSvg = await loadLogo();
  const holder = el("div", { class: "cert-scaler" });
  const viewport = el("div", { class: "cert-viewport" }, holder);
  // renderCertificate escapes every value; the markup it returns is safe to insert.
  holder.innerHTML = renderCertificate(rec.snapshot, { logoSvg, electronic: true });

  let banner;
  const actions = el("div", { class: "actions" });
  const print = el("button", { type: "button", text: "Завантажити PDF / Download PDF" });
  print.addEventListener("click", () => window.print());

  if (rec.status === "valid") {
    banner = statusBox("valid", "✓", "Сертифікат дійсний / Certificate is valid", `Видано / Issued: ${fmtDate(rec.issued_on)}`);
    actions.append(print, el("a", { class: "btn secondary", href: BASE, text: "Перевірити інший / Verify another" }));
  } else if (rec.status === "revoked") {
    holder.classList.add("revoked");
    banner = statusBox("revoked", "✕", "Сертифікат відкликано / Certificate revoked", `Відкликано / Revoked: ${fmtDate(rec.revoked_on)}. Документ не дійсний. / This document is no longer valid.`);
    print.disabled = true;
    actions.append(print);
  } else {
    holder.classList.add("revoked");
    const link = rec.superseded_by ? el("a", { href: BASE + rec.superseded_by, text: `${rec.superseded_by}` }) : null;
    banner = statusBox("superseded", "↻", "Замінено новим сертифікатом / Superseded", "Цей сертифікат замінено новою версією. / This certificate was replaced by a newer version: ", link);
    print.disabled = true;
    actions.append(print);
  }

  app.replaceChildren(banner, actions, viewport);
  fitScaler(viewport, holder);
  addEventListener("resize", () => fitScaler(viewport, holder));
}

const { raw, id } = idFromLocation();
if (id) showCertificate(id);
else if (raw) showFinder(`«${raw.slice(0, 40)}» — це не схоже на ID сертифіката. / This does not look like a certificate ID.`);
else showFinder();
