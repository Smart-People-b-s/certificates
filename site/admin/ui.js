// Small DOM helpers shared by the admin views. Text always goes in through textContent.
import { renderCertificate, certificateTitle } from "../src/certificate/render.js";

export function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else n.setAttribute(k, String(v));
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return n;
}

export const fmtDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
export const fmtDateTime = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" });
};
export const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kiev" }); // YYYY-MM-DD

const STATUS = { valid: "Дійсний", revoked: "Відкликаний", superseded: "Замінений" };
export const badge = (s) => h("span", { class: `badge ${s}`, text: STATUS[s] ?? s });

export const msg = (kind, ...kids) => h("div", { class: `msg ${kind}`, role: kind === "err" ? "alert" : "status" }, ...kids);

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function download(filename, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let logoPromise;
export const loadLogo = () => (logoPromise ??= fetch("../src/themes/smartpeople-logo.svg").then((r) => (r.ok ? r.text() : "")).catch(() => ""));

/**
 * Prints one certificate (the browser's "Save as PDF") without opening its page:
 * renders it into a print-only host, hides the rest of the page, names the file after the holder.
 */
export function printSnapshot(snapshot, { logoSvg = "" } = {}) {
  const host = h("div", { class: "print-host" }, h("div", { class: "cert-scaler" }));
  host.firstChild.innerHTML = renderCertificate(snapshot, { logoSvg, electronic: true }); // renderer escapes all values
  document.body.append(host);
  document.body.classList.add("printing-one");
  const old = document.title;
  document.title = certificateTitle(snapshot, " · Smart People Business School");
  let done = false;
  const cleanup = () => { if (done) return; done = true; host.remove(); document.body.classList.remove("printing-one"); document.title = old; };
  addEventListener("afterprint", cleanup, { once: true });
  setTimeout(cleanup, 60000); // safety net if the browser never fires afterprint
  requestAnimationFrame(() => window.print());
}

/** A4 preview of a snapshot; keeps itself scaled to the width of its box. */
export function previewBox(snapshot, { logoSvg, revoked = false } = {}) {
  const holder = h("div", { class: "cert-scaler" + (revoked ? " revoked" : "") });
  const box = h("div", { class: "cert-viewport" }, holder);
  const fit = () => {
    const w = holder.offsetWidth || 794;
    const k = Math.min(1, box.clientWidth / w) || 1;
    holder.style.transform = `scale(${k})`;
    box.style.height = `${holder.offsetHeight * k}px`;
  };
  const set = (snap, rev = revoked) => {
    holder.innerHTML = renderCertificate(snap, { logoSvg, electronic: true }); // renderer escapes all values
    holder.classList.toggle("revoked", rev);
    requestAnimationFrame(fit);
  };
  set(snapshot);
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(box);
  else addEventListener("resize", fit);
  return { node: box, set };
}
