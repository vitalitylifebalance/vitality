#!/usr/bin/env python3
"""End-to-end test of cesta.js (multi-product cart) with Playwright, chromium + webkit.

Serves the repo on 127.0.0.1 with Cloudflare-Pages-like clean URLs, intercepts every
navigation to tienda.vitalitylifebalance.com (never reaches Shopify) and checks the URL
that would have been opened. Exit 0 only if every check passes.

Usage: python3 tools/prueba-cesta.py [--shots DIR] [--engine chromium|webkit]
"""
from __future__ import annotations

import functools
import http.server
import json
import socketserver
import sys
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOP_HOST = "tienda.vitalitylifebalance.com"
SABANA_DEFAULT = "58264757272920"
VIPASSANNA = "58264756191576"
PACK = "58280534606168"
VIEWPORTS = {
    "mobile": dict(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2),
    "desktop": dict(viewport={"width": 1280, "height": 900}),
}
LANG_PAGES = {
    "en": ("/en/grounding-sheet", "Add to cart", "Your cart"),
    "fr": ("/fr/drap-mise-a-la-terre", "Ajouter au panier", "Votre panier"),
    "de": ("/de/erdungs-bettlaken", "In den Warenkorb", "Dein Warenkorb"),
    "pt": ("/pt/lencol-aterramento", "Adicionar ao carrinho", "O teu carrinho"),
}
QUIET_INIT = """
try {
  if (!localStorage.getItem('vlb_consent')) localStorage.setItem('vlb_consent', 'denied');
  localStorage.setItem('vlb_pop_done', '1');
  sessionStorage.setItem('exitShown', '1');
} catch (e) {}
"""


# ---------------------------------------------------------------- static server

class CleanUrlHandler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        clean = unquote(urlsplit(path).path)
        full = Path(super().translate_path(clean))
        if full.is_dir():
            return str(full / "index.html")
        if not full.exists() and full.with_suffix(".html").exists():
            return str(full.with_suffix(".html"))
        return str(full)

    def log_message(self, *args):
        pass


class QuietServer(http.server.ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass  # aborted requests (blocked script, closed page) are expected


def start_server() -> tuple[socketserver.TCPServer, str]:
    handler = functools.partial(CleanUrlHandler, directory=str(ROOT))
    httpd = QuietServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}"


# ---------------------------------------------------------------- helpers

class Run:
    def __init__(self, engine: str, vp: str, shots: Path | None):
        self.engine, self.vp, self.shots = engine, vp, shots
        self.results: list[tuple[str, bool, str]] = []
        self.captured: list[str] = []
        self.errors: list[str] = []

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.results.append((name, bool(ok), detail))
        return bool(ok)


def cart_items(url: str) -> tuple[str, dict]:
    parts = urlsplit(url)
    return parts.path.split("/cart/", 1)[1], parse_qs(parts.query)


def normalize(url: str) -> str:
    """Drop the first_seen timestamp that attribution.js adds (differs per browser context)."""
    parts = urlsplit(url)
    q = [p for p in parts.query.split("&") if not p.startswith("attributes%5Bfirst_seen%5D") and not p.startswith("attributes[first_seen]")]
    return parts.path + "?" + "&".join(sorted(q))


def new_context(browser, run: Run, base: str, block_cesta: bool = False):
    ctx = browser.new_context(**VIEWPORTS[run.vp])
    ctx.add_init_script(QUIET_INIT)

    def route(r):
        url = r.request.url
        host = urlsplit(url).hostname or ""
        if host == "127.0.0.1":
            if block_cesta and "/cesta.js" in url:
                return r.abort()
            return r.continue_()
        if host == SHOP_HOST:
            run.captured.append(url)
            return r.fulfill(status=200, content_type="text/html", body="<!doctype html><title>stub</title>")
        return r.abort()

    ctx.route("**/*", route)
    page = ctx.new_page()

    def on_console(msg):
        noise = ("Failed to load resource", "net::ERR", "Button failed to load, iconName")  # last one: WebKit's own <video> controls
        if msg.type == "error" and not any(n in msg.text for n in noise):
            run.errors.append(f"console: {msg.text[:200]}")

    page.on("console", on_console)
    page.on("pageerror", lambda e: run.errors.append(f"pageerror: {str(e)[:200]}"))
    return ctx, page


def goto(page, base: str, path: str, expect_cesta: bool = True):
    page.goto(base + path, wait_until="load")
    if expect_cesta:
        page.wait_for_function("() => window.__vlbCesta === true", timeout=10000)
    page.wait_for_timeout(250)


def checkout_from(run: Run, page, action) -> str:
    run.captured.clear()
    action()
    for _ in range(100):
        if run.captured:
            return run.captured[-1]
        page.wait_for_timeout(50)
    return ""


def click_buy(page):
    page.locator(".product-info .btn-buy").first.click()


def add_btn(page):
    return page.locator(".vlbc-add")


def icon(page):
    return page.locator(".vlbc-btn")


def icon_on(page) -> bool:
    return page.evaluate("() => { const b = document.querySelector('.vlbc-btn'); return !!b && b.getBoundingClientRect().width > 0; }")


def badge(page) -> str:
    return page.locator(".vlbc-badge").text_content() or ""


def open_panel(page):
    icon(page).click()
    page.wait_for_selector(".vlbc-panel.is-open", timeout=3000)
    page.wait_for_timeout(450)


def stored(page):
    return page.evaluate("() => localStorage.getItem('vlb_cesta')")


def clear_cart(page):
    page.evaluate("() => localStorage.removeItem('vlb_cesta')")


def rect(page, selector: str):
    return page.evaluate(
        """(s) => { const e = document.querySelector(s); if (!e) return null;
             const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return null;
             const r = e.getBoundingClientRect(); if (!r.width || !r.height) return null;
             return {x: r.left, y: r.top, r: r.right, b: r.bottom}; }""",
        selector,
    )


NAV_HITS = """() => { const i = document.querySelector('.vlbc-btn'); if (!i) return ['no icon'];
  const r = i.getBoundingClientRect(); const out = [];
  document.querySelectorAll('nav *').forEach(e => {
    if (e.contains(i) || i.contains(e) || e.closest('.vlbc-btn')) return;
    const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return;
    const q = e.getBoundingClientRect(); if (!q.width || !q.height) return;
    if (q.left < r.right - 1 && r.left < q.right - 1 && q.top < r.bottom - 1 && r.top < q.bottom - 1) out.push(e.tagName + '.' + e.className);
  });
  return out; }"""


def overlap(a, b) -> bool:
    return bool(a and b) and a["x"] < b["r"] and b["x"] < a["r"] and a["y"] < b["b"] and b["y"] < a["b"]


def shot(run: Run, page, name: str, full: bool = False):
    if run.shots:
        page.screenshot(path=str(run.shots / f"{run.engine}-{run.vp}-{name}.png"), full_page=full)


# ---------------------------------------------------------------- scenarios

def scenario_a_empty_cart_same_url(browser, run: Run, base: str):
    """a) With an empty cart, the direct buy URLs are byte-identical to the code without cesta.js."""
    urls = {}
    for label, block in (("before", True), ("after", False)):
        ctx, page = new_context(browser, run, base, block_cesta=block)
        goto(page, base, "/sabana-product", expect_cesta=not block)
        nav_before = rect(page, "nav .nav-cta")
        s = checkout_from(run, page, lambda: click_buy(page))
        goto(page, base, "/vipassanna-product", expect_cesta=not block)
        v = checkout_from(run, page, lambda: click_buy(page))
        goto(page, base, "/", expect_cesta=not block)
        page.wait_for_timeout(300)
        nav_home = rect(page, "nav .nav-cta")
        urls[label] = (s, v, nav_before, nav_home)
        ctx.close()
    b, a = urls["before"], urls["after"]
    run.check("a) variants page: same URL with empty cart", b[0] and normalize(a[0]) == normalize(b[0]), a[0])
    run.check("a) single page: same URL with empty cart", b[1] and normalize(a[1]) == normalize(b[1]), a[1])
    run.check("a) URL keeps attribution", "attributes%5Blanding%5D" in a[0] or "attributes[landing]" in a[0], a[0])
    run.check("a) nav untouched with empty cart (product page)", a[2] == b[2], f"{b[2]} -> {a[2]}")
    run.check("a) nav untouched with empty cart (home)", a[3] == b[3], f"{b[3]} -> {a[3]}")


def scenario_b_c(browser, run: Run, base: str):
    ctx, page = new_context(browser, run, base)
    goto(page, base, "/sabana-product")
    run.check("b) add button present, icon hidden", add_btn(page).count() == 1 and not icon_on(page))
    grey = page.evaluate("() => variants['Single/Grey/5%'].id")
    page.locator(".variant-btn", has_text="Gris").first.click()
    add_btn(page).click()
    page.wait_for_timeout(200)
    run.check("b) feedback 'Añadido' visible", "Añadido" in (add_btn(page).text_content() or ""))
    run.check("b) aria-live announces", "añadido" in (page.locator(".vlbc-sr[aria-live=polite]").text_content() or "").lower()
              or page.wait_for_timeout(200) or "añadido" in (page.locator(".vlbc-sr").text_content() or "").lower())
    item = json.loads(stored(page))["items"][0]
    run.check("b) stores selected variant id", item["id"] == grey, json.dumps(item, ensure_ascii=False))
    run.check("b) stores name/variant/price/photo from page", item["n"] and "Gris" in item["v"] and item["p"] == page.locator("#priceDisplay").text_content() and item["img"].startswith("/img/"), json.dumps(item, ensure_ascii=False))
    shot(run, page, "ficha-anadido")

    goto(page, base, "/vipassanna-product")
    add_btn(page).click()
    page.wait_for_timeout(200)
    run.check("b) icon shows 2", icon_on(page) and badge(page) == "2", badge(page))
    shot(run, page, "cesta-cerrada")
    open_panel(page)
    shot(run, page, "cesta-abierta")
    names = page.locator(".vlbc-name").all_text_contents()
    run.check("b) panel lists both products", len(names) == 2 and "Vipassanna" in names[1], str(names))
    run.check("b) no total/subtotal in panel", not any(w in (page.locator(".vlbc-panel").text_content() or "").lower() for w in ("subtotal", "total:")))
    url = checkout_from(run, page, lambda: page.locator(".vlbc-go").click())
    path, q = cart_items(url)
    run.check("b) checkout URL has both ids in one link", path == f"{grey}:1,{VIPASSANNA}:1", url)
    run.check("b) checkout URL keeps attribution", "attributes[landing]" in q, url)

    # c) + / − / Quitar
    goto(page, base, "/vipassanna-product")
    open_panel(page)
    page.locator(".vlbc-item").nth(0).locator("[data-vlbc-act=inc]").click()
    run.check("c) + sets qty 2", page.locator(".vlbc-item").nth(0).locator("output").text_content() == "2" and badge(page) == "3")
    url = checkout_from(run, page, lambda: page.locator(".vlbc-go").click())
    run.check("c) URL after +", cart_items(url)[0] == f"{grey}:2,{VIPASSANNA}:1", url)
    goto(page, base, "/vipassanna-product")
    open_panel(page)
    page.locator(".vlbc-item").nth(0).locator("[data-vlbc-act=dec]").click()
    page.locator(".vlbc-item").nth(1).locator("[data-vlbc-act=rm]").click()
    url = checkout_from(run, page, lambda: page.locator(".vlbc-go").click())
    run.check("c) URL after − and Quitar", cart_items(url)[0] == f"{grey}:1", url)
    goto(page, base, "/vipassanna-product")
    open_panel(page)
    page.locator(".vlbc-item").nth(0).locator("[data-vlbc-act=rm]").click()
    page.wait_for_timeout(200)
    run.check("c) removing last hides icon and closes panel", not icon_on(page) and page.locator(".vlbc-panel").is_hidden() and stored(page) is None)
    ctx.close()


def scenario_d(browser, run: Run, base: str):
    ctx, page = new_context(browser, run, base)
    goto(page, base, "/sabana-product")
    add_btn(page).click()
    goto(page, base, "/vipassanna-product")
    url = checkout_from(run, page, lambda: click_buy(page))
    run.check("d) 'Comprar ahora' (<a>) includes cart + product", cart_items(url)[0] == f"{SABANA_DEFAULT}:1,{VIPASSANNA}:1", url)
    run.check("d) query of <a> kept (attribution)", "attributes[landing]" in cart_items(url)[1], url)
    goto(page, base, "/vipassanna-product")
    url = checkout_from(run, page, lambda: page.locator(".vtventa-cta").first.click())
    run.check("d) second click on another <a> does not accumulate", cart_items(url)[0] == f"{SABANA_DEFAULT}:1,{VIPASSANNA}:1", url)
    goto(page, base, "/sabana-product")
    url = checkout_from(run, page, lambda: click_buy(page))
    run.check("d) goCheckout of a product already in cart: no duplicate", cart_items(url)[0] == f"{SABANA_DEFAULT}:1", url)
    goto(page, base, "/")
    page.wait_for_selector("#loader.hidden", state="attached", timeout=8000) if page.locator("#loader").count() else None
    card = page.locator(f'button.card-btn[onclick*="{PACK}"]').first
    card.scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    url = checkout_from(run, page, lambda: card.click())
    run.check("d) home card (vlbCart) includes cart + pack", cart_items(url)[0] == f"{SABANA_DEFAULT}:1,{PACK}:1", url)
    goto(page, base, "/")  # the card click left us on the intercepted checkout stub
    page.wait_for_timeout(4500)  # home loader fail-safe is 4 s
    hits = page.evaluate(NAV_HITS)
    run.check("d) home: icon overlaps nothing in the nav", not hits, str(hits))
    shot(run, page, "portada-con-cesta")
    ctx.close()


def scenario_e(browser, run: Run, base: str):
    ctx, page = new_context(browser, run, base)
    goto(page, base, "/esterilla-product")
    add_btn(page).click()
    page.reload(wait_until="load")
    page.wait_for_timeout(300)
    run.check("e) persists after reload", icon_on(page) and badge(page) == "1")
    goto(page, base, "/en/")
    run.check("e) persists across pages/languages", icon_on(page) and badge(page) == "1")
    # 30 min after checkout: still there
    page.evaluate("() => { const s = JSON.parse(localStorage.getItem('vlb_cesta')); s.co = Date.now() - 30*60000; localStorage.setItem('vlb_cesta', JSON.stringify(s)); }")
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    run.check("e) back before 1 h: cart kept", icon_on(page) and stored(page) is not None)
    page.evaluate("() => { const s = JSON.parse(localStorage.getItem('vlb_cesta')); s.co = Date.now() - 61*60000; localStorage.setItem('vlb_cesta', JSON.stringify(s)); }")
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    run.check("e) back after 1 h: cart emptied", not icon_on(page) and stored(page) is None)
    # Real flow: go to checkout, the timestamp is written
    goto(page, base, "/esterilla-product")
    add_btn(page).click()
    open_panel(page)
    checkout_from(run, page, lambda: page.locator(".vlbc-go").click())
    goto(page, base, "/esterilla-product")
    co = page.evaluate("() => JSON.parse(localStorage.getItem('vlb_cesta')).co")
    run.check("e) going to checkout stores the time", isinstance(co, (int, float)) and abs(time.time() * 1000 - co) < 60000, str(co))
    page.evaluate("() => { const s = JSON.parse(localStorage.getItem('vlb_cesta')); s.t = Date.now() - 8*24*3600000; s.co = 0; localStorage.setItem('vlb_cesta', JSON.stringify(s)); }")
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    run.check("e) 7-day expiry", not icon_on(page) and stored(page) is None)
    ctx.close()


def scenario_f(browser, run: Run, base: str):
    for lang, (path, add_txt, title) in LANG_PAGES.items():
        ctx, page = new_context(browser, run, base)
        goto(page, base, path)
        txt = (add_btn(page).text_content() or "").strip()
        add_btn(page).click()
        open_panel(page)
        got_title = page.locator(".vlbc-head h2").text_content()
        go_txt = page.locator(".vlbc-go").text_content()
        if lang == "en":
            shot(run, page, "cesta-abierta-en")
        url = checkout_from(run, page, lambda: page.locator(".vlbc-go").click())
        path_ids, q = cart_items(url)
        run.check(f"f) {lang}: texts in language", txt == add_txt and got_title == title, f"{txt!r} / {got_title!r} / {go_txt!r}")
        run.check(f"f) {lang}: locale={lang} in URL", q.get("locale") == [lang] and path_ids.endswith(":1"), url)
        ctx.close()


def scenario_g(browser, run: Run, base: str):
    ctx, page = new_context(browser, run, base)
    goto(page, base, "/vipassanna-product")
    evil = {
        "items": [
            {"id": "58264756191576", "q": 1, "n": "<img src=x onerror=\"window.__pwned=1\">", "v": "<script>window.__pwned=2</script>", "p": "199€", "img": "/img/tienda/opt/x.webp"},
            {"id": "abc123", "q": 1, "n": "letras"},
            {"id": "58264757272920", "q": 999, "n": "cantidad"},
            {"id": "58264759730520", "q": 1, "n": "foto ajena", "img": "https://evil.example/x.png"},
            {"id": "58264758387032", "q": 1, "n": "foto js", "img": "javascript:alert(1)"},
        ],
        "t": int(time.time() * 1000), "co": 0,
    }
    page.evaluate("(s) => localStorage.setItem('vlb_cesta', s)", json.dumps(evil))
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    open_panel(page)
    page.wait_for_timeout(300)
    names = page.locator(".vlbc-name").all_text_contents()
    imgs = page.evaluate("() => [...document.querySelectorAll('.vlbc-panel img')].map(i => i.getAttribute('src'))")
    run.check("g) markup in stored name rendered as text, never executed", page.evaluate("() => window.__pwned") is None and names and names[0].startswith("<img"), str(names))
    run.check("g) invalid id / qty 999 dropped", len(names) == 3 and "letras" not in names and "cantidad" not in names, str(names))
    run.check("g) foreign / javascript: photos dropped", imgs == ["/img/tienda/opt/x.webp"], str(imgs))
    page.evaluate("() => localStorage.setItem('vlb_cesta', '{broken')")
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    run.check("g) broken JSON: page fine, cart empty", not icon_on(page) and add_btn(page).count() == 1)
    ctx.close()


def scenario_h(browser, run: Run, base: str):
    ctx, page = new_context(browser, run, base)
    goto(page, base, "/sabana-product")
    page.locator(".product-info .btn-buy").first.focus()
    # Safari/WebKit only tabs to buttons and links with Option+Tab (default macOS setting).
    page.keyboard.press("Alt+Tab" if run.engine == "webkit" else "Tab")
    run.check("h) Tab from 'Comprar ahora' reaches the add button", page.evaluate("() => document.activeElement.classList.contains('vlbc-add')"))
    page.keyboard.press("Enter")
    page.wait_for_timeout(200)
    run.check("h) Enter adds", icon_on(page) and badge(page) == "1")
    add_r = rect(page, ".vlbc-add")
    run.check("h) add button >= 44px tall", add_r and add_r["b"] - add_r["y"] >= 44, str(add_r))
    icon(page).focus()
    page.keyboard.press("Enter")
    page.wait_for_selector(".vlbc-panel.is-open", timeout=3000)
    page.wait_for_timeout(450)
    inside = []
    for _ in range(10):
        page.keyboard.press("Tab")
        inside.append(page.evaluate("() => !!document.activeElement.closest('.vlbc-panel')"))
    for _ in range(10):
        page.keyboard.press("Shift+Tab")
        inside.append(page.evaluate("() => !!document.activeElement.closest('.vlbc-panel')"))
    run.check("h) focus trapped in panel (Tab/Shift+Tab x10)", all(inside), str(inside))
    run.check("h) dialog semantics", page.evaluate("() => { const p = document.querySelector('.vlbc-panel'); return p.getAttribute('role') === 'dialog' && p.getAttribute('aria-modal') === 'true'; }"))
    targets = page.evaluate("""() => [...document.querySelectorAll('.vlbc-panel button, .vlbc-panel a, .vlbc-btn')]
        .filter(e => !e.closest('.vlbc-badge')).map(e => { const r = e.getBoundingClientRect(); return [e.className || e.textContent, Math.round(r.width), Math.round(r.height)]; })""")
    small = [t for t in targets if t[1] < 44 or t[2] < 44]
    run.check("h) touch targets >= 44x44", not small, str(small))
    covered = page.evaluate("""() => ['.vlbc-go', '.vlbc-x', '.vlbc-keep', '[data-vlbc-act=inc]'].filter(s => {
        const e = document.querySelector(s); const r = e.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !(hit && (hit === e || e.contains(hit))); })""")
    run.check("h) open panel controls not covered by anything", not covered, str(covered))
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)
    run.check("h) Escape closes and returns focus to icon", page.locator(".vlbc-panel").is_hidden() and page.evaluate("() => document.activeElement.classList.contains('vlbc-btn')"))

    # Layout: icon vs nav-cta, sticky buy bar, WhatsApp, viewport.
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(300)
    i_r, cta_r = rect(page, ".vlbc-btn"), rect(page, "nav .nav-cta")
    vw = page.evaluate("() => innerWidth")
    hits = page.evaluate(NAV_HITS)
    run.check("h) icon overlaps nothing in the nav (product page)", not hits, str(hits))
    run.check("h) icon does not cover .nav-cta and is inside viewport", i_r and not overlap(i_r, cta_r) and i_r["x"] >= 0 and i_r["r"] <= vw, f"{i_r} {cta_r}")
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight * 0.5)")
    page.wait_for_timeout(600)
    i_r, sb_r, wa_r = rect(page, ".vlbc-btn"), rect(page, "#vtStickyBuy"), rect(page, "#vtShareWa")
    run.check("h) icon does not cover #vtStickyBuy / #vtShareWa (scrolled)", not overlap(i_r, sb_r) and not overlap(i_r, wa_r), f"icon={i_r} sticky={sb_r} wa={wa_r}")
    over = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    run.check("h) no horizontal overflow", over <= 0, str(over))

    # Page without .nav-cta: floating icon.
    goto(page, base, "/grounding-vitality")
    page.wait_for_timeout(300)
    f_r, nav_r = rect(page, ".vlbc-btn"), rect(page, "nav")
    run.check("h) floating icon (no .nav-cta) visible and below the nav", f_r and (not nav_r or f_r["y"] >= nav_r["b"]) and f_r["r"] <= vw, f"{f_r} nav={nav_r}")
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight * 0.5)")
    page.wait_for_timeout(600)
    f_r, sb_r, wa_r = rect(page, ".vlbc-btn"), rect(page, "#vtStickyBuy"), rect(page, "#vtShareWa")
    run.check("h) floating icon does not cover sticky bar / WhatsApp", not overlap(f_r, sb_r) and not overlap(f_r, wa_r), f"icon={f_r} sticky={sb_r} wa={wa_r}")
    shot(run, page, "pagina-sin-nav-cta")
    over = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    run.check("h) no horizontal overflow (floating page)", over <= 0, str(over))

    # Unavailable combination: add does nothing.
    goto(page, base, "/sabana-product")
    clear_cart(page)
    page.reload(wait_until="load"); page.wait_for_timeout(300)
    unavailable = page.evaluate("() => Object.keys({'Single/White/5%':1,'Single/White/10%':1,'Single/Grey/5%':1,'Single/Grey/10%':1,'Queen/White/5%':1,'Queen/White/10%':1,'Queen/Grey/5%':1,'Queen/Grey/10%':1}).filter(k => !variants[k])")
    if unavailable:
        size, color, silver = unavailable[0].split("/")
        page.evaluate("([s, c, v]) => { sel = {size: s, color: c, silver: v}; updateVariant(); }", [size, color, silver])
        page.wait_for_timeout(150)
        add_btn(page).click(force=True)
        page.wait_for_timeout(200)
        run.check(f"h) sold-out combination ({unavailable[0]}) is not added", stored(page) is None and add_btn(page).get_attribute("aria-disabled") == "true")
    else:
        run.check("h) sold-out combination exists to test", False, "no unavailable variant in sabana map")
    ctx.close()


def run_engine(pw, engine: str, base: str, shots: Path | None) -> list[Run]:
    browser = getattr(pw, engine).launch()
    runs = []
    for vp in VIEWPORTS:
        run = Run(engine, vp, shots)
        for scen in (scenario_a_empty_cart_same_url, scenario_b_c, scenario_d, scenario_e, scenario_f, scenario_g, scenario_h):
            try:
                scen(browser, run, base)
            except Exception as exc:  # a crash is a failed check, not a silent pass
                run.check(f"{scen.__name__} crashed", False, str(exc).splitlines()[0][:300])
        run.check("no JS errors in console", not run.errors, "; ".join(sorted(set(run.errors)))[:600])
        runs.append(run)
    browser.close()
    return runs


def main(argv: list[str]) -> int:
    shots = None
    if "--shots" in argv:
        shots = Path(argv[argv.index("--shots") + 1]).expanduser()
        shots.mkdir(parents=True, exist_ok=True)
    engines = [argv[argv.index("--engine") + 1]] if "--engine" in argv else ["chromium", "webkit"]
    httpd, base = start_server()
    failed = total = 0
    with sync_playwright() as pw:
        for engine in engines:
            for run in run_engine(pw, engine, base, shots):
                print(f"\n== {run.engine} {run.vp} ==")
                for name, ok, detail in run.results:
                    total += 1
                    failed += not ok
                    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f"  -> {detail}"))
    httpd.shutdown()
    print(f"\n{total - failed}/{total} checks passed" + ("" if not failed else f", {failed} FAILED"))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
