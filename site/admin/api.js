// Thin client for the Supabase REST API and login (GoTrue). No third-party libraries.
// The session lives in sessionStorage: it disappears when the tab is closed.
import { SUPABASE_URL, SUPABASE_KEY } from "../config.js";

const KEY = "sp_admin_session";
let session = null;
try { session = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch { session = null; }

export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

const save = (s) => {
  session = s;
  try { s ? sessionStorage.setItem(KEY, JSON.stringify(s)) : sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ }
};

function claims(token) {
  try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch { return {}; }
}
const toSession = (r) => ({
  access_token: r.access_token,
  refresh_token: r.refresh_token,
  expires_at: r.expires_at ?? Math.floor(Date.now() / 1000) + (r.expires_in ?? 3600),
  user: r.user ?? session?.user ?? null,
});

export const isSignedIn = () => !!session?.access_token;
export const currentUser = () => session?.user ?? null;
export const currentAal = () => claims(session?.access_token ?? "").aal ?? "aal1";

async function http(method, path, { body, token, headers = {}, auth = true } = {}) {
  const h = { apikey: SUPABASE_KEY, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  if (auth) h.Authorization = `Bearer ${token ?? session?.access_token}`;
  let res;
  try {
    res = await fetch(SUPABASE_URL + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("Немає звʼязку із сервером", 0, "network");
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) {
    const msg = data?.message || data?.msg || data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new ApiError(String(msg), res.status, data?.code ?? data?.error_code);
  }
  return { data, res };
}

async function refresh() {
  if (!session?.refresh_token) throw new ApiError("Сесія завершилась", 401, "expired");
  const { data } = await http("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: session.refresh_token }, auth: false });
  save(toSession(data));
}

async function authed(method, path, opts = {}) {
  if (!isSignedIn()) throw new ApiError("Потрібен вхід", 401, "expired");
  if (session.expires_at - 60 < Date.now() / 1000) await refresh();
  try {
    return await http(method, path, opts);
  } catch (e) {
    if (e.status === 401) { await refresh(); return http(method, path, opts); }
    throw e;
  }
}

// ---- login -----------------------------------------------------------------

export async function signIn(email, password) {
  const { data } = await http("POST", "/auth/v1/token?grant_type=password", { body: { email, password }, auth: false });
  save(toSession(data));
  return factors();
}
export async function signOut() {
  try { if (isSignedIn()) await http("POST", "/auth/v1/logout", {}); } catch { /* ignore */ }
  save(null);
}
/** Verified authenticator factors of the signed-in user. */
export async function factors() {
  const { data } = await authed("GET", "/auth/v1/user");
  save({ ...session, user: data });
  return (data.factors ?? []).filter((f) => f.factor_type === "totp" && f.status === "verified");
}
export async function mfaVerify(factorId, code) {
  const { data: ch } = await authed("POST", `/auth/v1/factors/${factorId}/challenge`, { body: {} });
  const { data } = await authed("POST", `/auth/v1/factors/${factorId}/verify`, { body: { challenge_id: ch.id, code: String(code).trim() } });
  save(toSession(data));
}
export async function mfaEnroll(friendlyName) {
  const { data } = await authed("POST", "/auth/v1/factors", { body: { factor_type: "totp", friendly_name: friendlyName, issuer: "Smart People Certificates" } });
  return data; // { id, totp: { qr_code, secret, uri } }
}
export async function mfaRemove(factorId) { await authed("DELETE", `/auth/v1/factors/${factorId}`); }

// ---- data ------------------------------------------------------------------

export const rpc = async (name, args = {}) => (await authed("POST", `/rest/v1/rpc/${name}`, { body: args })).data;
export const select = async (path) => (await authed("GET", `/rest/v1/${path}`)).data;

/** Reads a whole table page by page (for the backup). */
export async function selectAll(path, pageSize = 1000) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data } = await authed("GET", `/rest/v1/${path}`, { headers: { "Range-Unit": "items", Range: `${from}-${from + pageSize - 1}` } });
    out.push(...data);
    if (data.length < pageSize) return out;
  }
}

const MESSAGES = [
  [/Not allowed|permission denied|42501/i, "Недостатньо прав для цієї дії"],
  [/Only a valid certificate can be revoked/i, "Відкликати можна лише дійсний сертифікат"],
  [/Only a revoked certificate can be reinstated/i, "Відновити можна лише відкликаний сертифікат"],
  [/Only a valid certificate can be replaced/i, "Замінити можна лише дійсний сертифікат"],
  [/Certificate not found/i, "Сертифікат не знайдено"],
  [/Name is required/i, "Імʼя потрібне українською й англійською (до 200 знаків)"],
  [/signers/i, "Потрібно від одного до трьох підписантів"],
  [/Partner logos|Signature images/i, "Логотипи й підписи мають бути вбудованими зображеннями"],
  [/Invalid e-mail/i, "Некоректна адреса e-mail"],
  [/too large/i, "Дані завеликі: зменште логотипи"],
  [/Invalid login credentials/i, "Невірний e-mail або пароль"],
  [/Invalid TOTP|invalid.*code|mfa.*verif/i, "Невірний код"],
  [/rate limit|too many/i, "Забагато спроб. Зачекайте хвилину"],
];
export function explain(e) {
  if (e?.code === "network") return "Немає звʼязку із сервером. Перевірте інтернет і спробуйте ще раз";
  const m = String(e?.message ?? e);
  for (const [re, text] of MESSAGES) if (re.test(m) || re.test(String(e?.code ?? ""))) return text;
  return m;
}
