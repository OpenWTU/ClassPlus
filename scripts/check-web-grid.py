#!/usr/bin/env python3
"""
Static guard: forbid custom fractional CSS Grid templates (e.g. `grid-cols-[1.6fr_1fr]`)
without `minmax(0, ...)` wrapping in `apps/web/src`.

Background (v1.3.7 / 880432d):
Unwrapped `fr` tracks have an implicit `min-width: auto`, which lets wide children
(tables, long URLs, unwrapped code/badges) blow past the viewport on 320px-390px screens
or crush sibling columns on desktop.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "apps" / "web" / "src"
PATTERN = re.compile(r"grid-cols-\[([^\]]+)\]")

violations: list[tuple[str, int, str]] = []

for path in sorted(ROOT.rglob("*.tsx")):
    text = path.read_text(encoding="utf-8")
    for lineno, line in enumerate(text.splitlines(), 1):
        for match in PATTERN.finditer(line):
            tracks = match.group(1)
            # Check if any `fr` unit appears outside `minmax(0,`
            if "fr" in tracks:
                # Remove all valid `minmax(0,<num>fr)` segments and see if bare `fr` remains
                cleaned = re.sub(r"minmax\(0,\s*[0-9.]+fr\)", "", tracks)
                if "fr" in cleaned:
                    rel = path.relative_to(ROOT.parent.parent.parent)
                    violations.append((str(rel), lineno, match.group(0)))

if violations:
    print("ERROR: Found unwrapped `fr` tracks in grid-cols-[...] (use minmax(0, Xfr)):")
    for rel, lineno, expr in violations:
        print(f"  {rel}:{lineno}: {expr}")
    sys.exit(1)

print("OK: all custom grid-cols-[...fr...] tracks use minmax(0, ...) protection.")
