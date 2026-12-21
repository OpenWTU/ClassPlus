#!/usr/bin/env python3
"""
Static guard: forbid physical `.delete()` / `.deleteMany()` calls on core audited
entities (`person`, `orgUnit`, `activity`) inside `apps/api/src`.

Rationale (Prisma schema audit):
`schema.prisma` declares `onDelete: Cascade` on 17 child relations (including
`CheckinRecord`, `ScoreMeta`, `Membership`, `Registration`). Keeping parent
entities strictly on soft-delete / archive transitions prevents accidental
cascade wipeout of historical attendance and score trails.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "apps" / "api" / "src"
PATTERN = re.compile(r"\.(person|orgUnit|activity)\.(delete|deleteMany)\s*\(")

violations: list[tuple[str, int, str]] = []

for path in sorted(ROOT.rglob("*.ts")):
    if path.name.endswith(".pure-test.ts"):
        continue
    text = path.read_text(encoding="utf-8")
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        m = PATTERN.search(line)
        if m:
            rel = path.relative_to(ROOT.parent.parent.parent)
            violations.append((str(rel), lineno, stripped))

if violations:
    print("ERROR: Forbidden physical delete on cascade-bearing core entity (use soft-delete/archive):")
    for rel, lineno, line in violations:
        print(f"  {rel}:{lineno}: {line}")
    sys.exit(1)

print("OK: 0 physical deletes on core cascade-bearing entities (person/orgUnit/activity).")
