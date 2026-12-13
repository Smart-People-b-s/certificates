"""End-to-end test of the public verification page with a mocked database (Playwright + Chromium).
Run: bash scripts/assemble-site.sh && python3 dev/test-site.py"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import serve

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "dev" / "out"; out.mkdir(exist_ok=True)
snap = json.loads((root / "dev/samples/e-online-course-no-city-long-title.json").read_text())
evil = json.loads(json.dumps(snap)); evil["uk"]["name"] = "<img src=x onerror=window.__pwned=1>ІВАН"; evil["signers"][0]["name_en"] = "<script>window.__pwned=2</script>"

ID_OK, ID_REV, ID_SUP, ID_NONE, ID_EVIL, ID_ERR = ("M6VP-3ZRD-9HCN", "R3HW-5NFC-8VJE", "Q9XD-2WMT-6BKP", "AAAA-AAAA-AAAA", "W2TB-7GKN-4YQA", "K7M4-9QXB-2TDA")
DB = {
  ID_OK:   {"id": ID_OK, "status": "valid", "issued_on": "2026-05-29", "revoked_on": None, "superseded_by": None, "snapshot": snap},
  ID_REV:  {"id": ID_REV, "status": "revoked", "issued_on": "2026-05-29", "revoked_on": "2026-12-01", "superseded_by": None, "snapshot": snap},
  ID_SUP:  {"id": ID_SUP, "status": "superseded", "issued_on": "2026-05-29", "revoked_on": None, "superseded_by": ID_OK, "snapshot": snap},
  ID_EVIL: {"id": ID_EVIL, "status": "valid", "issued_on": "2026-05-29", "revoked_on": None, "superseded_by": None, "snapshot": evil},
}
calls = []
def handler(route):
    body = json.loads(route.request.post_data or "{}")
    calls.append((route.request.headers.get("apikey", "")[:15], body))
    pid = body.get("p_id")
    if pid == ID_ERR: return route.abort()
    route.fulfill(status=200, content_type="application/json", body=json.dumps(DB.get(pid)))

failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

srv = serve.start(str(root / "_site"))
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1100, "height": 900}); page = ctx.new_page()
    page.route("**/rest/v1/rpc/get_certificate", handler)
    page.route("**/supabase.co/**", lambda r: r.abort() if "rpc/get_certificate" not in r.request.url else handler(r))
    U = "http://127.0.0.1:8765/"

    page.goto(U); page.wait_for_selector(".finder")
    check("landing shows the ID form", page.locator("input").count() == 1)
    check("header shows the school logo", page.evaluate("(() => { const i = document.querySelector('.brand__mark'); return !!i && i.complete && i.naturalWidth > 0; })()"))
    page.screenshot(path=str(out / "site-landing.png"))
    page.fill("input", "bad id"); page.click("button"); check("bad ID is rejected on the form", "Невірний формат" in page.inner_text(".card"))
    page.fill("input", "m6vp 3zrd 9hcn"); page.click("button"); page.wait_for_selector(".status--valid")
    check("form accepts lowercase/spaces and navigates to /<ID>", page.url.endswith("/M6VP-3ZRD-9HCN"))

    page.goto(U + ID_OK.lower()); page.wait_for_selector(".status--valid")
    check("lowercase path resolves via 404.html fallback", "дійсний" in page.inner_text(".status"))
    check("certificate rendered with the holder name", "ГЕННАДІЙ ІВАНЕНКО" in page.inner_text(".cert"))
    check("apikey header sent, private key not used", calls[-1][0].startswith("sb_publishable_"))
    check("PDF file name = holder name, not ID", page.title() == "Certificate Hennadii Ivanenko · Smart People Business School")
    check("download button enabled for valid", page.locator("button:has-text('PDF')").is_enabled())
    page.screenshot(path=str(out / "site-valid-desktop.png"), full_page=True)
    pdf = out / "site-print.pdf"; page.pdf(path=str(pdf), format="A4", print_background=True, prefer_css_page_size=True)
    from pypdf import PdfReader
    r = PdfReader(str(pdf)); uris = [str(a.get_object()["/A"]["/URI"]) for pg in r.pages for a in (pg.get("/Annots") or []) if "/A" in a.get_object() and "/URI" in a.get_object()["/A"]]
    check("print gives ONE page with only the certificate", len(r.pages) == 1 and "Перевірка автентичності" not in r.pages[0].extract_text())
    check("PDF keeps the clickable verification link", any("check.smartpeople.ua/M6VP-3ZRD-9HCN" in u for u in uris))
    print("     pdf size KB:", pdf.stat().st_size // 1024)

    page.goto(U + ID_REV); page.wait_for_selector(".status--revoked")
    check("revoked shows status and date", "01.12.2026" in page.inner_text(".status"))
    check("revoked disables download", page.locator("button:has-text('PDF')").is_disabled())
    check("revoked has watermark class", page.locator(".cert-scaler.revoked").count() == 1)
    page.screenshot(path=str(out / "site-revoked.png"), full_page=True)

    page.goto(U + ID_SUP); page.wait_for_selector(".status--superseded")
    check("superseded links to the new ID", page.locator(f".status a[href$='{ID_OK}']").count() == 1)

    page.goto(U + ID_NONE); page.wait_for_selector(".status--revoked")
    check("unknown ID says not found", "не знайдено" in page.inner_text(".status"))

    page.goto(U + ID_ERR); page.wait_for_selector(".status--superseded")
    txt = page.inner_text(".status")
    check("network error is NOT reported as 'not found'", "не знайдено" not in txt and "Не вдалося" in txt)

    page.goto(U + "hello-world"); page.wait_for_selector(".finder")
    check("garbage path falls back to the finder", "не схоже на ID" in page.inner_text(".card"))

    page.goto(U + ID_EVIL); page.wait_for_selector(".status--valid")
    check("HTML/script in data is escaped (no execution)", page.evaluate("window.__pwned") is None)
    check("escaped markup is visible as text", "<img src=x" in page.inner_text(".cert"))

    m = b.new_context(viewport={"width": 390, "height": 800}, device_scale_factor=2).new_page()
    m.route("**/rest/v1/rpc/get_certificate", handler); m.goto(U + ID_OK); m.wait_for_selector(".status--valid")
    check("mobile: no horizontal scroll", m.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
    m.screenshot(path=str(out / "site-valid-mobile.png"), full_page=True)
    b.close()
srv.shutdown()
print("\nFAILED:", failures) if failures else print("\nALL SITE CHECKS PASSED")
sys.exit(1 if failures else 0)
