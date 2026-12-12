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

function renderDetails(d) {
  if (!d) return "";
  const out = [];
  if (d.facts?.length) out.push(`<p class="details__facts">${lines(d.facts)}</p>`);
  if (d.list_heading || d.rows?.length) {
    const rows = (d.rows ?? [])
      .map(([a, b]) => `<div class="details__row"><span>${esc(a)}</span><span>${esc(b)}</span></div>`)
      .join("");
    out.push(`<div class="details__list"><p class="details__heading">${esc(d.list_heading)}</p>${rows}</div>`);
  }
  return out.join("");
}

function renderColumn(lang, c) {
  const parts = [];
  parts.push(`<p class="intro">${esc(c.intro)}</p>`);
  parts.push(`<p class="name accent">${esc(c.name)}</p>`);
  parts.push(`<p class="action">${lines(c.action_lines)}</p>`);
  parts.push(`<p class="program accent">${lines(c.program_lines)}</p>`);
  if (c.company) {
    parts.push(
      `<p class="company-line">${c.company_prefix ? esc(c.company_prefix) + " " : ""}<span class="company accent">${esc(c.company)}</span></p>`
    );
  }
  parts.push(`<p class="period">${esc(c.period)}</p>`);
  parts.push(`<p class="city">${esc(c.city)}</p>`);
  parts.push(renderDetails(c.details));
  return `<section class="cert__col" lang="${lang}">${parts.join("")}</section>`;
}

function renderSigner(s) {
  const bi = s.display === "bilingual";
  const name = bi ? `${esc(s.name_uk)} / ${esc(s.name_en)}` : esc(s.name_en);
  const title = bi ? `${esc(s.title_uk)} / ${esc(s.title_en)}` : esc(s.title_en);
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
    `<div class="cert__cols">${renderColumn("uk", s.uk)}${renderColumn("en", s.en)}</div></main>` +
    `<footer class="cert__signers signers--${signers.length || 1}">${signers.map(renderSigner).join("")}</footer>` +
    (opts.electronic ? renderEFooter(s) : "") +
    `</article>`
  );
}
