"""End-to-end test of the admin app against a mocked Supabase (Playwright + Chromium).
Run: bash scripts/assemble-site.sh && python3 dev/test-admin.py
(The SQL functions themselves are tested separately: bash supabase/tests/run.sh)"""
import json, pathlib, sys, base64, re, time, unicodedata
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import serve

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "dev" / "out"; out.mkdir(exist_ok=True)
ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

def b64(o): return base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip("=")
def jwt(aal): return f"{b64({'alg':'none'})}.{b64({'sub':'u1','aal':aal})}.sig"

class Mock:
    def __init__(self, role="admin"):
        self.role = role; self.certs = {}; self.audit = []; self.factor = None; self.n = 0
        self.requests = []; self.issue_payloads = []; self.aal = "aal1"
    def new_id(self):
        self.n += 1; s = "".join(ALPHA[(self.n * 7 + i * 5) % 31] for i in range(12)); return f"{s[:4]}-{s[4:8]}-{s[8:]}"
    def user(self):
        return {"id": "u1", "email": "staff@test", "factors": [self.factor] if self.factor else []}
    def tokens(self, aal):
        self.aal = aal
        return {"access_token": jwt(aal), "refresh_token": "r", "expires_in": 3600, "user": self.user()}
    def norm(self, t): return re.sub(r"['’ʼ`]", "", t.lower())
    def row(self, c):
        s = c["snapshot"]; return {"id": c["id"], "status": c["status"], "issued_on": c["issued_on"], "holder_name_uk": c["holder_name_uk"], "holder_name_en": c["holder_name_en"],
            "program_uk": " ".join(s["uk"].get("program_lines", [])), "period_uk": s["uk"].get("period"), "email": c["email"], "created_at": c["created_at"]}
    def issue(self, item):
        s = dict(item["snapshot"]); cid = self.new_id(); s.update(id=cid, status="valid", verify_url=f"https://check.smartpeople.ua/{cid}")
        c = dict(id=cid, status="valid", issued_on=s["issued_on"], holder_name_uk=s["uk"]["name"], holder_name_en=s["en"]["name"], snapshot=s, template_key="standard",
                 template_version=1, email=item.get("email"), revoked_at=None, revoked_reason=None, superseded_by=None, created_at=f"2026-12-12T20:{self.n:02d}:00Z")
        self.certs[cid] = c; self.audit.append({"at": c["created_at"], "action": "issue", "cert_id": cid, "details": {"status": "valid"}, "actor": "u1"}); return c
    def handle(self, route, request):
        url = request.url; m = request.method; path = url.split("supabase.co", 1)[1]
        body = json.loads(request.post_data) if request.post_data else {}
        self.requests.append((m, path, request.headers.get("authorization", "")))
        def ok(data, status=200): route.fulfill(status=status, content_type="application/json", body=json.dumps(data))
        def err(msg, status=400): route.fulfill(status=status, content_type="application/json", body=json.dumps({"message": msg}))
        if path.startswith("/auth/v1/token?grant_type=password"):
            return ok(self.tokens("aal1")) if body.get("password") == "pw" else err("Invalid login credentials")
        if path.startswith("/auth/v1/logout"): return ok({})
        if path == "/auth/v1/user": return ok(self.user())
        if path == "/auth/v1/factors" and m == "POST":
            self.factor = {"id": "f1", "factor_type": "totp", "status": "unverified"}
            return ok({"id": "f1", "totp": {"qr_code": "data:image/svg+xml;utf-8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10'/></svg>", "secret": "JBSWY3DPEHPK3PXP", "uri": "otpauth://x"}})
        if re.match(r"/auth/v1/factors/f1/challenge", path): return ok({"id": "ch1"})
        if re.match(r"/auth/v1/factors/f1/verify", path):
            if body.get("code") != "123456": return err("Invalid TOTP code entered")
            self.factor["status"] = "verified"; return ok(self.tokens("aal2"))
        if path.startswith("/auth/v1/factors/f1") and m == "DELETE": self.factor = None; return ok({})
        if path == "/rest/v1/rpc/my_access":
            return ok({"role": self.role, "aal": self.aal, "mfa_required": False, "ok": True})
        if path == "/rest/v1/rpc/search_certificates":
            words = [w for w in self.norm(body.get("p_q", "")).split() if w]
            hay = lambda c: self.norm(c["holder_name_uk"] + " " + c["holder_name_en"] + " " + (c["email"] or "") + " " + " ".join(c["snapshot"]["uk"].get("program_lines", [])))
            rows = [self.row(c) for c in reversed(list(self.certs.values())) if all(w in hay(c) for w in words)]
            return ok(rows[: body.get("p_limit", 50)])
        if path == "/rest/v1/rpc/find_duplicates":
            res = []
            for i, it in enumerate(body["p_items"]):
                for c in self.certs.values():
                    if c["status"] == "valid" and self.norm(c["holder_name_uk"]) == self.norm(it["name_uk"]) and " ".join(c["snapshot"]["uk"].get("program_lines", [])) == it["program_uk"] and c["snapshot"]["uk"].get("period", "") == it["period_uk"]:
                        res.append({"index": i, "id": c["id"], "issued_on": c["issued_on"]})
            return ok(res)
        if path == "/rest/v1/rpc/issue_certificates":
            self.issue_payloads.append(body["p_items"])
            return ok([{"index": i, "id": (c := self.issue(it))["id"], "verify_url": c["snapshot"]["verify_url"]} for i, it in enumerate(body["p_items"])])
        if path == "/rest/v1/rpc/replace_certificate":
            old = self.certs[body["p_old"]]; c = self.issue(body["p_item"]); old["status"] = "superseded"; old["superseded_by"] = c["id"]
            return ok({"id": c["id"], "verify_url": c["snapshot"]["verify_url"]})
        if path == "/rest/v1/rpc/revoke_certificate":
            c = self.certs[body["p_id"]]; c.update(status="revoked", revoked_at="2026-12-12T21:00:00Z", revoked_reason=body.get("p_reason") or None)
            self.audit.append({"at": "2026-12-12T21:00:00Z", "action": "update", "cert_id": c["id"], "details": {"from": "valid", "to": "revoked"}, "actor": "u1"}); return ok(None, 204)
        if path == "/rest/v1/rpc/reinstate_certificate":
            self.certs[body["p_id"]].update(status="valid", revoked_at=None, revoked_reason=None); return ok(None, 204)
        mm = re.match(r"/rest/v1/certificates\?id=eq\.([A-Z0-9-]+)&select=(?:\*|snapshot)", path)
        if mm: return ok([self.certs[mm.group(1)]] if mm.group(1) in self.certs else [])
        if path.startswith("/rest/v1/certificates?select=*"): return ok(list(self.certs.values()))
        if path.startswith("/rest/v1/audit_log"): return ok(list(reversed(self.audit)))
        return err("mock: unhandled " + path, 404)

failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

def fill_cohort(page, extra=None):
    f = lambda n, v: page.fill(f"[name={n}]", v)
    f("program_uk", "Школа управління продажем"); f("program_en", "Sales Management School")
    page.select_option("select[aria-label='Готова фраза']", index=4)   # corporate intensive
    page.select_option("select[aria-label='Спосіб задати період']", "days")
    page.fill("input[aria-label='Місяць']", "2026-12"); page.fill("input[aria-label='Дні']", "4-5")
    f("city_uk", "Рівне"); f("city_en", "Rivne")
    f("signer0_name_en", "Olena Shevchenko"); f("signer0_title_en", "CEO Smart People Business School")
    f("signer1_name_en", "Maksym Sample"); f("signer1_title_en", "Sales expert")
    page.select_option("[name=signer1_display]", "bilingual"); f("signer1_name_uk", "Максим Приклад"); f("signer1_title_uk", "Експерт з продажу")

def set_row(page, i, uk, gender):
    rows = page.locator("tbody tr").filter(has=page.locator("input[aria-label='Імʼя українською']"))
    r = rows.nth(i)
    r.locator("input[aria-label='Імʼя українською']").fill(uk)
    r.locator("select").select_option(gender)

srv = serve.start(str(root / "_site"), port=8766)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
    page = ctx.new_page(); mock = Mock()
    csp = []
    page.on("console", lambda m: csp.append(m.text) if "Content Security Policy" in m.text or "Refused to" in m.text else None)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*supabase.co/**", lambda route, req: mock.handle(route, req))
    U = "http://127.0.0.1:8766/admin/"
    page.goto(U); page.wait_for_selector("form.login")

    # ---- login
    page.fill("input[type=email]", "staff@test"); page.fill("input[type=password]", "wrong"); page.click("button[type=submit]")
    page.wait_for_selector(".msg.err"); check("wrong password shows a Ukrainian error", "Невірний e-mail або пароль" in page.inner_text(".msg.err"))
    page.fill("input[type=password]", "pw"); page.click("button[type=submit]")
    page.wait_for_selector("header.bar"); check("login works, search view shown", "Видані сертифікати" in page.inner_text("main"))
    check("admin sees all tabs", all(t in page.inner_text("nav") for t in ["Сертифікати", "Видати", "Журнал", "Резервна копія", "Акаунт"]))
    check("API calls carry the user's token", any(r[1].endswith("my_access") and r[2].startswith("Bearer ey") for r in mock.requests))

    # ---- issue: one + live preview
    page.click("nav >> text=Видати"); page.wait_for_selector("[name=program_uk]")
    fill_cohort(page)
    set_row(page, 0, "Лук'яненко Петро", "m")
    check("English name auto-transliterated", page.locator("input[aria-label='Імʼя англійською']").first.input_value() == "LUKIANENKO PETRO")
    check("period generated", page.input_value("[name=period_uk]") == "4–5 ГРУДНЯ 2026" and page.input_value("[name=period_en]") == "DECEMBER 4–5, 2026")
    page.wait_for_timeout(500)
    prev = page.inner_text(".preview-box .cert")
    check("preview shows name, uppercase apostrophe form, program", "ЛУКʼЯНЕНКО ПЕТРО" in prev and "Школа управління продажем" in prev)
    check("preview verbs follow gender", "завершив корпоративний інтенсив" in prev)
    page.screenshot(path=str(out / "admin-issue.png"), full_page=True)

    # add a woman + CSV import with a bad row
    page.click("text=+ Додати рядок"); set_row(page, 1, "Коваль Олена", "f")
    csvp = out / "test-recipients.csv"; csvp.write_text("﻿ПІБ;Стать;E-mail\nМельник Андрій;ч;andrii@example.com\nШевченко Марія;ж;\nБез статі;?;\n", encoding="utf-8")
    page.set_input_files("input[type=file][accept*='csv']", str(csvp))
    page.wait_for_selector(".msg.warn"); check("CSV: bad row reported with its line number", "Рядок 4" in page.inner_text(".tablewrap + div, fieldset:last-of-type"))
    check("CSV: good rows added", page.locator("input[aria-label='Імʼя українською']").count() == 4)
    page.click("button:has-text('Перевірити й видати')"); page.wait_for_selector("text=Буде видано сертифікатів")
    check("confirmation lists the count", "Буде видано сертифікатів: 4" in page.inner_text("main"))
    page.click("button:has-text('Видати: 4')"); page.wait_for_selector("text=Готово: 4")
    payload = mock.issue_payloads[0]
    snaps = {it["snapshot"]["uk"]["name"]: it for it in payload}
    check("payload: names upper-case, apostrophe U+02BC", "ЛУКʼЯНЕНКО ПЕТРО" in snaps)
    check("payload: no client-side id/verify_url", all("id" not in it["snapshot"] and "verify_url" not in it["snapshot"] for it in payload))
    check("payload: gender-specific verb", snaps["КОВАЛЬ ОЛЕНА"]["snapshot"]["uk"]["action_lines"][0] == "завершила корпоративний інтенсив" and snaps["МЕЛЬНИК АНДРІЙ"]["snapshot"]["uk"]["action_lines"][0] == "завершив корпоративний інтенсив")
    check("payload: e-mail kept for CSV row", snaps["МЕЛЬНИК АНДРІЙ"]["email"] == "andrii@example.com")
    check("payload: bilingual signer carries UA text", snaps["КОВАЛЬ ОЛЕНА"]["snapshot"]["signers"][1]["name_uk"] == "Максим Приклад")
    check("results show server verify links", page.locator("td.small", has_text="https://check.smartpeople.ua/").count() == 4)
    with page.expect_download() as dl: page.click("text=Завантажити CSV із посиланнями")
    csv_text = pathlib.Path(dl.value.path()).read_text(encoding="utf-8")
    check("links CSV has all rows", csv_text.count("check.smartpeople.ua") == 4)

    # ---- duplicates are caught
    page.click("nav >> text=Видати"); page.wait_for_selector("[name=program_uk]")
    fill_cohort(page); set_row(page, 0, "Коваль Олена", "f")
    page.click("button:has-text('Перевірити й видати')"); page.wait_for_selector("text=Уже видано")
    check("duplicate warning shown, excluded by default", "Буде видано сертифікатів: 0" in page.inner_text("main") and page.locator("button:has-text('Видати: 0')").is_disabled())
    page.check("#incl"); check("can issue duplicate on purpose", page.locator("button:has-text('Видати: 1')").is_enabled())

    # ---- convenience: suggestions, default signer, previous group, logo
    page.click("nav >> text=Видати"); page.wait_for_selector("[name=program_uk]")
    check("header shows the school logo", page.evaluate("(() => { const i = document.querySelector('.bar .brand img'); return !!i && i.complete && i.naturalWidth > 0; })()"))
    chip = page.locator("button.chip:has-text('Підставити: «Рівне»')")
    check("city suggestion chip is offered", chip.is_visible())
    chip.click(); check("chip fills Ukrainian and English city", page.input_value("[name=city_uk]") == "Рівне" and page.input_value("[name=city_en]") == "Rivne" and chip.is_hidden())
    page.click("nav >> text=Видати"); page.wait_for_selector("[name=program_uk]")
    page.fill("[name=city_uk]", "Луцьк"); check("English city follows automatically", page.input_value("[name=city_en]") == "LUTSK")
    page.locator("button:has-text('Очистити')").first.click(); check("signer slot can be cleared", page.input_value("[name=signer0_name_en]") == "")
    page.click("button.chip:has-text('Тарас Комаренко')")
    check("default signer goes after the others (rightmost), gaps closed", page.input_value("[name=signer0_name_en]") == "Maksym Sample" and page.input_value("[name=signer1_name_en]") == "Taras Komarenko" and page.input_value("[name=signer1_title_en]") == "CEO Smart People Business School" and page.input_value("[name=signer1_name_uk]") == "Тарас Комаренко")
    page.click("button.chip:has-text('Тарас Комаренко')"); check("default signer is not added twice", page.input_value("[name=signer2_name_en]") == "")
    check("labels show the places", "зліва" in page.locator(".signer-card h3").nth(0).inner_text() and "праворуч" in page.locator(".signer-card h3").nth(1).inner_text() and "порожньо" in page.locator(".signer-card h3").nth(2).inner_text())
    # reorder without retyping: arrows, then drag and drop
    page.locator("button[aria-label='Перемістити підписанта 1 нижче']").click()
    check("arrow swaps signers, all fields travel with them", page.input_value("[name=signer0_name_en]") == "Taras Komarenko" and page.input_value("[name=signer0_name_uk]") == "Тарас Комаренко" and page.input_value("[name=signer1_name_en]") == "Maksym Sample" and page.input_value("[name=signer1_display]") == "bilingual" and page.input_value("[name=signer1_title_uk]") == "Експерт з продажу")
    page.wait_for_timeout(400)
    order = page.inner_text(".preview-box .signer__name") if False else " ".join(page.locator(".preview-box .signer__name").all_inner_texts())
    check("preview follows the order (first = left)", order.index("Taras") < order.index("Maksym"))
    page.locator(".signer-card .handle").nth(1).drag_to(page.locator(".signer-card").nth(0))
    check("drag and drop moves a signer", page.input_value("[name=signer0_name_en]") == "Maksym Sample" and page.input_value("[name=signer1_name_en]") == "Taras Komarenko")
    page.locator("button[aria-label='Перемістити підписанта 1 вище']").click(); check("cannot move above the first place", page.input_value("[name=signer0_name_en]") == "Maksym Sample")
    # bilingual signer without Ukrainian title: no slash
    page.select_option("[name=signer1_display]", "bilingual"); page.wait_for_timeout(400)
    sig = page.locator(".preview-box .signer").nth(1).inner_text()
    check("bilingual signer with empty UA title prints no slash in the title", "Тарас Комаренко / Taras Komarenko" in sig and "CEO Smart People Business School" in sig and "/ CEO" not in sig and "CEO Smart People Business School /" not in sig)
    page.fill("[name=signer1_title_uk]", "CEO Smart People Business School"); page.wait_for_timeout(400)
    check("identical UA and EN title prints once", page.locator(".preview-box .signer").nth(1).inner_text().count("CEO Smart People Business School") == 1)
    sel = page.locator("select[aria-label='Почати з минулої групи']"); page.wait_for_selector("select[aria-label='Почати з минулої групи']:not([hidden])")
    check("previous groups are offered", sel.locator("option").count() >= 2)
    sel.select_option(index=1)
    for _ in range(40):
        if page.input_value("[name=program_uk]"): break
        page.wait_for_timeout(100)
    check("previous group loaded, dates cleared", page.input_value("[name=program_uk]") == "Школа управління продажем" and page.input_value("[name=period_uk]") == "" and "{завершив|завершила}" in page.input_value("[name=action_uk]"))

    # validation messages
    page.click("nav >> text=Видати"); page.wait_for_selector("[name=program_uk]")
    page.click("button:has-text('Перевірити й видати')"); page.wait_for_selector(".msg.err")
    t = page.inner_text(".msg.err"); check("empty form: clear problems listed", "назву програми" in t and "період" in t and "отримувача" in t)

    # ---- search, detail, revoke, reinstate
    page.click("nav >> text=Сертифікати"); page.wait_for_selector("tbody tr")
    page.fill("input[type=search]", "лукʼяненко"); page.wait_for_timeout(600)
    check("search tolerant to apostrophe form", page.locator("tbody tr").count() == 1)
    page.fill("input[type=search]", "ковал олена"); page.wait_for_timeout(600)
    check("search by words in any order", page.locator("tbody tr").count() == 1)
    # PDF straight from the list: print is stubbed to capture what would be printed and the file name (page title)
    page.evaluate("window.__p = null; window.print = () => { window.__p = { title: document.title, host: document.querySelector('.print-host .cert')?.innerText || '', one: document.body.classList.contains('printing-one') }; dispatchEvent(new Event('afterprint')); }")
    check("list has a PDF button on each row", page.locator("tbody tr button:has-text('PDF')").count() == page.locator("tbody tr").count() == 1)
    page.locator("tbody tr button:has-text('PDF')").click(); page.wait_for_timeout(500)
    cap = page.evaluate("window.__p")
    check("list PDF: file is named after the holder, not the ID", cap is not None and cap["title"] == "Certificate Koval Olena · Smart People Business School")
    check("list PDF: certificate content is printed, page chrome is hidden for print", cap and "КОВАЛЬ ОЛЕНА" in cap["host"] and cap["one"])
    check("list PDF: host removed and title restored afterwards", page.locator(".print-host").count() == 0 and "printing-one" not in page.evaluate("document.body.className") and not page.title().startswith("Certificate "))
    page.click("tbody tr a"); page.wait_for_selector(".cert-scaler .cert")
    check("detail shows certificate and meta", "КОВАЛЬ ОЛЕНА" in page.inner_text(".cert") and "Дійсний" in page.inner_text("main"))
    page.evaluate("window.__d = null; window.print = () => { window.__d = document.title; }")
    page.click("button:has-text('Завантажити PDF')"); page.wait_for_timeout(200)
    check("detail PDF: file name = holder name + school", page.evaluate("window.__d") == "Certificate Koval Olena · Smart People Business School")
    page.screenshot(path=str(out / "admin-cert.png"), full_page=True)
    page.click("button:has-text('Відкликати…')"); page.fill("input[aria-label='Причина відкликання']", "помилка в імені"); page.click("button:has-text('Підтвердити відкликання')")
    page.wait_for_selector(".badge.revoked"); check("revoked: badge, watermark, PDF disabled", page.locator(".cert-scaler.revoked").count() == 1 and page.locator("button:has-text('Завантажити PDF')").is_disabled())
    check("internal reason visible to staff", "помилка в імені" in page.inner_text(".kv"))
    page.click("button:has-text('Відновити')"); page.wait_for_selector(".badge.valid"); check("reinstated", True)
    page.click("button:has-text('Копіювати посилання')"); page.wait_for_selector(".msg")

    # ---- replace
    page.click("button:has-text('Замінити')"); page.wait_for_selector("text=Заміна сертифіката")
    check("replace prefilled from the stored snapshot", page.input_value("[name=program_uk]") == "Школа управління продажем" and page.locator("input[aria-label='Імʼя українською']").input_value() == "КОВАЛЬ ОЛЕНА")
    check("replace: gender guessed from the verb", page.locator("tbody select").input_value() == "f")
    page.fill("input[aria-label='Імʼя українською']", "Коваленко Олена")
    page.click("button:has-text('Замінити сертифікат')"); page.wait_for_selector("button:has-text('Замінити')"); page.click("main >> button:text-is('Замінити')")
    page.wait_for_selector("text=Готово: 1")
    check("old certificate is superseded, new one stored", sum(c["status"] == "superseded" for c in mock.certs.values()) == 1 and any(c["holder_name_uk"] == "КОВАЛЕНКО ОЛЕНА" for c in mock.certs.values()))

    # ---- copy group
    page.click("nav >> text=Сертифікати"); page.fill("input[type=search]", "мельник"); page.wait_for_timeout(600); page.click("tbody tr a"); page.wait_for_selector(".cert")
    page.click("button:has-text('Видати ще одному')"); page.wait_for_selector("[name=program_uk]")
    check("copy-from-group keeps program, restores gender verb tokens", page.input_value("[name=program_uk]") == "Школа управління продажем" and "{завершив|завершила}" in page.input_value("[name=action_uk]"))

    # ---- audit, backup, account/MFA
    page.click("nav >> text=Журнал"); page.wait_for_selector("h1:has-text('Журнал дій')"); page.wait_for_selector("tbody tr"); check("audit log lists events", page.locator("tbody tr").count() >= 5)
    page.click("nav >> text=Резервна копія")
    with page.expect_download() as dl: page.click("text=Завантажити повну копію (JSON)")
    data = json.loads(pathlib.Path(dl.value.path()).read_text()); check("backup JSON has all certificates", data["count"] == len(mock.certs) and data["count"] >= 5)
    with page.expect_download() as dl: page.click("text=Завантажити реєстр (CSV)")
    check("register CSV downloads", "ID,Статус" in pathlib.Path(dl.value.path()).read_text(encoding="utf-8"))
    page.click("nav >> text=Акаунт"); page.click("text=Увімкнути двофакторну автентифікацію"); page.wait_for_selector(".qr img")
    check("QR code and manual key shown", "JBSWY3DPEHPK3PXP" in page.inner_text("main"))
    page.fill("input[aria-label='Код']", "000000"); page.click("button:has-text('Підтвердити')"); page.wait_for_selector(".msg.err"); check("wrong 2FA code rejected", "Невірний код" in page.inner_text(".msg.err"))
    page.fill("input[aria-label='Код']", "123456"); page.click("button:has-text('Підтвердити')"); page.wait_for_selector("text=Двофакторна автентифікація увімкнена")
    check("2FA enrolled, session upgraded", "з двофакторною перевіркою" in page.inner_text("main"))

    # ---- logout, login again needs the code
    page.click("button:has-text('Вийти')"); page.wait_for_selector("form.login"); check("logout returns to login", "Ви вийшли" in page.inner_text("form.login"))
    page.fill("input[type=email]", "staff@test"); page.fill("input[type=password]", "pw"); page.click("button[type=submit]")
    page.wait_for_selector("input[aria-label='Код із застосунку']"); check("2FA code is asked after the password", True)
    page.fill("input[aria-label='Код із застосунку']", "123456"); page.click("button:has-text('Підтвердити')"); page.wait_for_selector("header.bar"); check("login with code works", True)

    # ---- network failure does not look like 'no results'
    page.route("**/*supabase.co/rest/v1/rpc/search_certificates", lambda r, q: r.abort())
    page.click("nav >> text=Сертифікати"); page.wait_for_selector(".msg.err"); check("network error is reported, not 'nothing found'", "Немає звʼязку" in page.inner_text(".msg.err"))
    page.unroute("**/*supabase.co/rest/v1/rpc/search_certificates")

    # ---- viewer role: no issue/admin tabs, direct URL does not open them
    v = ctx.new_page(); mock.role = "viewer"; v.route("**/*supabase.co/**", lambda route, req: mock.handle(route, req))
    v.goto(U); v.wait_for_selector("form.login"); v.fill("input[type=email]", "staff@test"); v.fill("input[type=password]", "pw"); v.click("button[type=submit]")
    mock.factor = None
    v.wait_for_selector("header.bar")
    nav = v.inner_text("nav"); check("viewer sees only search and account", "Видати" not in nav and "Журнал" not in nav and "Сертифікати" in nav)
    v.evaluate("location.hash = '#/issue'"); v.wait_for_timeout(400); check("viewer cannot open the issue page", "Видача сертифікатів" not in v.inner_text("main"))
    b.close()

srv.shutdown()
check("no CSP violations", not csp)
if csp: print("   ", csp[:3])
check("no uncaught JS errors", not errors)
if errors: print("   ", errors[:3])
print("\nFAILED:", failures) if failures else print("\nALL ADMIN UI CHECKS PASSED")
sys.exit(1 if failures else 0)
