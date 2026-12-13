/**
 * Pure renderer: certificate snapshot -> HTML string ("standard" template, v1).
 *
 * The snapshot holds the FINAL texts (already composed at issue time), so this
 * function only lays them out. The same function serves the public verification
 * page, the admin preview and PDF export, which keeps all three identical.
 *
 * Every value from the snapshot is HTML-escaped; URLs are checked against an allow-list.
 */

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** Allow only https, relative paths and inline raster/SVG data URIs (used inside <img>, so no scripts run). */
const SAFE_URL = /^(https:\/\/|\/(?!\/)|\.\.?\/|data:image\/(png|jpeg|webp|svg\+xml);base64,)/i;
const safeUrl = (u) => (typeof u === "string" && SAFE_URL.test(u) ? u : "");

const lines = (arr) => (arr ?? []).map(esc).join("<br>");

const formatIssued = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};

/**
 * The text area is ONE grid with two columns. Every block (intro, name, ...) is a grid row
 * holding its UA and EN cell, so when one translation wraps to an extra line the other
 * language's cell stretches to the same height and everything below stays aligned.
 */
function blocks(c = {}) {
  const has = (a) => Array.isArray(a) && a.length > 0;
  return {
    intro: c.intro ? esc(c.intro) : "",
    name: c.name ? esc(c.name) : "",
    action: has(c.action_lines) ? lines(c.action_lines) : "",
    program: has(c.program_lines) ? lines(c.program_lines) : "",
    company: c.company
      ? `${c.company_prefix ? esc(c.company_prefix) + " " : ""}<span class="company accent">${esc(c.company)}</span>`
      : "",
    period: c.period ? esc(c.period) : "",
    city: c.city ? esc(c.city) : "",
    facts: has(c.details?.facts) ? lines(c.details.facts) : "",
    list_heading: c.details?.list_heading ? esc(c.details.list_heading) : "",
  };
}

const ORDER = ["intro", "name", "action", "program", "company", "period", "city", "facts", "list_heading"];

function renderGrid(s) {
  const U = blocks(s.uk);
  const E = blocks(s.en);
  const cells = [];
  const cell = (key, extra, uk, en) => {
    cells.push(`<div class="cell cell--${key}${extra}" lang="uk">${uk}</div>`);
    cells.push(`<div class="cell cell--${key}${extra}" lang="en">${en}</div>`);
  };
  for (const key of ORDER) {
    if (U[key] || E[key]) cell(key, key === "list_heading" ? " cell--tight" : "", U[key], E[key]);
  }
  // list rows: one grid row per pair, so a wrapped line never shifts the rows below it
  const ur = s.uk?.details?.rows ?? [];
  const er = s.en?.details?.rows ?? [];
  const n = Math.max(ur.length, er.length);
  const row = (r) => (r ? `<div class="details__row"><span>${esc(r[0])}</span><span>${esc(r[1])}</span></div>` : "");
  for (let i = 0; i < n; i++) cell("row", i < n - 1 ? " cell--tight" : "", row(ur[i]), row(er[i]));
  return `<div class="cert__grid">${cells.join("")}</div>`;
}

/** "UA / EN", but only the parts that exist, and only once if both are the same text. */
function bilingual(uk, en) {
  const a = String(uk ?? "").trim();
  const b = String(en ?? "").trim();
  const parts = a && b && a.toLowerCase() === b.toLowerCase() ? [b] : [a, b].filter(Boolean);
  return parts.map(esc).join(" / ");
}

function renderSigner(s) {
  const bi = s.display === "bilingual";
  const name = bi ? bilingual(s.name_uk, s.name_en) : esc(s.name_en);
  const title = bi ? bilingual(s.title_uk, s.title_en) : esc(s.title_en);
  const sig = safeUrl(s.signature_src);
  return (
    `<div class="signer">` +
    `<div class="signer__sig">${sig ? `<img src="${esc(sig)}" alt="">` : ""}</div>` +
    `<div class="signer__line"></div>` +
    `<p class="signer__name">${name}</p><p class="signer__title">${title}</p></div>`
  );
}

function renderEFooter(s) {
  const url = safeUrl(s.verify_url);
  const shown = esc((s.verify_url ?? "").replace(/^https:\/\//, ""));
  return (
    `<div class="cert__efooter">` +
    `<span>Дата видачі / Issued: ${esc(formatIssued(s.issued_on))}</span>` +
    `<span>Перевірка / Verify: ${url ? `<a href="${esc(url)}">${shown}</a>` : shown}</span></div>`
  );
}

/** "PETRO LUK'YANENKO" -> "Petro Luk'yanenko" (the browser uses the page title as the PDF file name). */
function titleCase(str) {
  return String(str).toLowerCase().replace(/(^|[\s\-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}

/** Page title / PDF file name: the holder's name, not the technical ID. Characters illegal in file names are dropped. */
export function certificateTitle(snapshot, suffix = "") {
  const raw = String(snapshot?.en?.name || snapshot?.uk?.name || snapshot?.id || "").replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return `Certificate ${titleCase(raw)}`.trim() + suffix;
}

/**
 * @param {object} snapshot  see docs/SPEC.md, section 4
 * @param {{logoSvg?: string, electronic?: boolean}} opts  logoSvg is trusted markup from the theme
 */
export function renderCertificate(snapshot, opts = {}) {
  const s = snapshot;
  const signers = (s.signers ?? []).slice(0, 3);
  const partners = (s.partner_logos ?? [])
    .slice(0, 2)
    .map((p) => ({ src: safeUrl(p.src), alt: p.alt }))
    .filter((p) => p.src)
    .map((p) => `<img src="${esc(p.src)}" alt="${esc(p.alt)}">`)
    .join("");

  return (
    `<article class="cert${s.uk?.details || s.en?.details ? " cert--dense" : ""}" data-template="${esc(s.template?.key)}@${esc(s.template?.version)}">` +
    `<header class="cert__head"><div class="cert__brand">${opts.logoSvg ?? ""}</div>` +
    `<div class="cert__partners">${partners}</div></header>` +
    `<main class="cert__main"><h1 class="cert__title">${esc(s.title ?? "СЕРТИФІКАТ")}</h1>` +
    `${renderGrid(s)}</main>` +
    `<footer class="cert__signers signers--${signers.length || 1}">${signers.map(renderSigner).join("")}</footer>` +
    (opts.electronic ? renderEFooter(s) : "") +
    `</article>`
  );
}
