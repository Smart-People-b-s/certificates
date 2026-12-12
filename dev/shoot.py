"""Render dev/out/*.html to PDF and PNG (needs: pip install playwright && playwright install chromium)."""
import pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "dev" / "out"

with sync_playwright() as p:
    browser = p.chromium.launch()
    # 794x1123 CSS px = A4 at 96 dpi; scale 1.043 gives 828 px width like the reference scans
    page = browser.new_page(viewport={"width": 794, "height": 1123}, device_scale_factor=1.043)
    for html in sorted(out.glob("*.html")):
        page.goto(html.as_uri())
        page.evaluate("document.fonts.ready")
        page.wait_for_timeout(200)
        page.screenshot(path=str(html.with_suffix(".png")), full_page=False)
        page.pdf(path=str(html.with_suffix(".pdf")), format="A4", print_background=True, prefer_css_page_size=True)
        print(html.stem, (html.with_suffix(".pdf").stat().st_size // 1024), "KB pdf")
    browser.close()
