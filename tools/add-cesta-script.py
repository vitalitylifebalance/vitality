#!/usr/bin/env python3
"""Add <script defer src="/cesta.js?v=1"></script> right after the attribution.js tag.

Idempotent: pages that already load cesta.js are left alone. Only touches published HTML
(skips drafts/, docs/, .pipeline_tmp/, node_modules/, frames/). Also patches the article
template of the content pipeline so new articles are born with the line.

Usage: python3 tools/add-cesta-script.py [--dry]
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = [Path("/Users/prueba/vitality-intelligence/templates/article-template.html")]
SKIP_DIRS = {"drafts", "docs", ".pipeline_tmp", "node_modules", "frames", ".git"}
TAG = '<script defer src="/cesta.js?v=1"></script>'
ATTR_RE = re.compile(r'^([ \t]*)<script defer src="/attribution\.js\?v=1"></script>[ \t]*\n', re.M)


def patch(html: str) -> tuple[str, str]:
    if "/cesta.js" in html:
        return html, "already"
    m = ATTR_RE.search(html)
    if not m:
        return html, "no-attribution"
    line = f"{m.group(1)}{TAG}\n"
    return html[: m.end()] + line + html[m.end():], "added"


def pages() -> list[Path]:
    out = []
    for p in sorted(ROOT.rglob("*.html")):
        if SKIP_DIRS & set(p.relative_to(ROOT).parts[:-1]):
            continue
        out.append(p)
    return out


def main(argv: list[str]) -> int:
    dry = "--dry" in argv
    counts = {"added": 0, "already": 0, "no-attribution": 0}
    for path in pages() + [t for t in TEMPLATES if t.exists()]:
        original = path.read_text(encoding="utf-8")
        html, status = patch(original)
        counts[status] += 1
        if status == "added":
            print(f"  {'~' if dry else '+'} {path}")
            if not dry:
                path.write_text(html, encoding="utf-8")
    print(f"added={counts['added']} already={counts['already']} "
          f"without-attribution={counts['no-attribution']}{' (dry run)' if dry else ''}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
