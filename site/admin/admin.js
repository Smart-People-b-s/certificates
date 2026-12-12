// Admin app: login (+ two-factor), navigation and views. All access control is enforced by the database
// (row-level security and role checks inside the functions); hiding buttons here is only convenience.
import { signIn, signOut, isSignedIn, currentUser, currentAal, factors, mfaVerify, rpc, explain } from "./api.js";
import { h, msg } from "./ui.js";
import { searchView } from "./view-search.js";
import { certView } from "./view-cert.js";
import { issueView } from "./view-issue.js";
import { auditView, backupView, accountView } from "./view-misc.js";

const root = document.getElementById("root");
const IDLE_MS = 30 * 60 * 1000;
let idleTimer;
let access = null;
let prefill = null;
let routing = false;

const resetIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(logout, IDLE_MS); };
["click", "keydown", "pointerdown"].forEach((ev) => addEventListener(ev, () => { if (isSignedIn()) resetIdle(); }, { passive: true }));

async function logout() {
  clearTimeout(idleTimer);
  await signOut();
  access = null; prefill = null;
  showLogin("Ви вийшли з системи");
}

// ---------- login ----------
function showLogin(note) {
  const email = h("input", { type: "email", autocomplete: "username", required: true, "aria-label": "E-mail" });
  const pass = h("input", { type: "password", autocomplete: "current-password", required: true, "aria-label": "Пароль" });
  const out = h("div");
  const go = h("button", { type: "submit", text: "Увійти" });
  const form = h("form", { class: "card login", onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; out.replaceChildren();
    try {
      const f = await signIn(email.value.trim(), pass.value);
      pass.value = "";
      if (f.length) showMfa(f[0]); else boot();
    } catch (er) { out.replaceChildren(msg("err", explain(er))); go.disabled = false; }
  } },
    h("h1", { text: "Адмінка сертифікатів" }), h("p", { class: "muted", text: "Smart People Business School" }),
    note ? msg("ok", note) : null,
    h("div", { class: "row" }, h("div", {}, h("label", { text: "E-mail" }), email)),
    h("div", { class: "row" }, h("div", {}, h("label", { text: "Пароль" }), pass)),
    go, out);
  root.replaceChildren(form);
  email.focus();
}

function showMfa(factor) {
  const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", required: true, "aria-label": "Код із застосунку" });
  const out = h("div");
  const go = h("button", { type: "submit", text: "Підтвердити" });
  root.replaceChildren(h("form", { class: "card login", onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; out.replaceChildren();
    try { await mfaVerify(factor.id, code.value); boot(); } catch (er) { out.replaceChildren(msg("err", explain(er))); go.disabled = false; code.select(); }
  } }, h("h1", { text: "Код підтвердження" }), h("p", { class: "muted", text: "Введіть 6-значний код із застосунку-автентифікатора." }),
    h("div", { class: "row" }, code), go, out,
    h("div", { class: "actions" }, h("button", { type: "button", class: "secondary small", text: "Вийти", onclick: logout }))));
  code.focus();
}

// ---------- shell ----------
const NAV = [
  ["#/search", "Сертифікати", "viewer"],
  ["#/issue", "Видати", "issuer"],
  ["#/audit", "Журнал", "admin"],
  ["#/backup", "Резервна копія", "admin"],
  ["#/account", "Акаунт", "viewer"],
];
const RANK = { viewer: 1, issuer: 2, admin: 3 };
const allowed = (min) => (RANK[access?.role] ?? 0) >= RANK[min];

async function boot() {
  resetIdle();
  root.replaceChildren(h("p", { class: "muted center", text: "Завантаження…" }));
  try { access = await rpc("my_access"); } catch (e) { root.replaceChildren(h("div", { class: "card login" }, msg("err", explain(e)), h("button", { onclick: logout, text: "Вийти" }))); return; }
  if (!access.role) {
    root.replaceChildren(h("div", { class: "card login" }, h("h1", { text: "Немає доступу" }), h("p", { text: "Цей акаунт не додано до адміністраторів. Зверніться до відповідального за систему." }), h("button", { onclick: logout, text: "Вийти" })));
    return;
  }
  if (access.mfa_required && access.aal !== "aal2") {
    const f = await factors().catch(() => []);
    if (f.length) { showMfa(f[0]); return; }
    // required but not enrolled: only the account page is usable
    location.hash = "#/account";
  }
  if (!routing) { addEventListener("hashchange", route); routing = true; }
  route();
}

function shell(content, current) {
  const links = NAV.filter(([, , min]) => allowed(min) && (access.ok || min === "viewer" && current === "#/account")).map(([href, label]) => h("a", { href, text: label, "aria-current": href === current ? "page" : null, onclick: () => { if (location.hash === href) route(); } }));
  root.replaceChildren(
    h("header", { class: "bar" }, h("div", { class: "brand" }, h("img", { src: "../src/themes/smartpeople-logo.svg", alt: "Smart People Business School" }), "Адмінка сертифікатів"), h("nav", {}, links),
      h("span", { class: "who", text: currentUser()?.email ?? "" }), h("button", { class: "secondary small", text: "Вийти", onclick: logout })),
    h("main", {}, content));
}

let routeSeq = 0;
async function route() {
  if (!isSignedIn() || !access) return;
  const mine = ++routeSeq;
  const hash = location.hash || "#/search";
  const [, page, arg] = /^#\/([a-z]+)(?:\/(.+))?$/.exec(hash) ?? [];
  const ctx = {
    access,
    startIssue: (p) => { prefill = p; location.hash = "#/issue"; },
  };
  let view, nav = "#/search";
  try {
    if (!access.ok && page !== "account") { location.hash = "#/account"; return; }
    if (page === "cert" && arg) { view = await certView(decodeURIComponent(arg), ctx); }
    else if (page === "issue" && allowed("issuer")) { const p = prefill; prefill = null; view = await issueView(ctx, p); nav = "#/issue"; }
    else if (page === "audit" && allowed("admin")) { view = await auditView(); nav = "#/audit"; }
    else if (page === "backup" && allowed("admin")) { view = backupView(); nav = "#/backup"; }
    else if (page === "account") { view = await accountView(ctx); nav = "#/account"; }
    else { view = searchView(); }
  } catch (e) { view = msg("err", explain(e)); }
  if (mine !== routeSeq) return;
  shell(view, nav);
  scrollTo(0, 0);
}

if (isSignedIn()) boot(); else showLogin();
