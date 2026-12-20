#!/usr/bin/env python3
"""
Android 并发与合规守门脚本。

守住二期重构建立的两条底线：
1. 禁止在 Android 源码中引入可执行 `runBlocking`（应统一使用 `AppScope.io.launch` 或 suspend）。
2. 禁止重新引入空的 `KeepAliveAccessibilityService` 或 `BIND_ACCESSIBILITY_SERVICE` 声明。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KT_ROOT = ROOT / "android" / "app" / "src"
MANIFEST = KT_ROOT / "main" / "AndroidManifest.xml"


def strip_kotlin_comments(src: str) -> str:
    """去除块注释和行注释，保留换行数以便报错定位。"""
    # 先替换块注释（保留换行）
    def _keep_newlines(m: re.Match[str]) -> str:
        return "\n" * m.group(0).count("\n")

    no_block = re.sub(r"/\*[\s\S]*?\*/", _keep_newlines, src)
    return re.sub(r"//[^\n]*", "", no_block)


def main() -> int:
    errors: list[str] = []

    for kt in sorted(KT_ROOT.rglob("*.kt")):
        raw = kt.read_text(encoding="utf-8")
        cleaned = strip_kotlin_comments(raw)
        rel = kt.relative_to(ROOT)
        for lineno, line in enumerate(cleaned.splitlines(), start=1):
            if re.search(r"\brunBlocking\b", line):
                errors.append(f"{rel}:{lineno}: 禁止使用阻塞调用 runBlocking，请改用 AppScope.io.launch 或 suspend")
            if "KeepAliveAccessibilityService" in line:
                errors.append(f"{rel}:{lineno}: 禁止引用已移除的 KeepAliveAccessibilityService")

    if MANIFEST.exists():
        manifest_text = MANIFEST.read_text(encoding="utf-8")
        if "KeepAliveAccessibilityService" in manifest_text or "BIND_ACCESSIBILITY_SERVICE" in manifest_text:
            errors.append("android/app/src/main/AndroidManifest.xml: 禁止声明空壳无障碍服务 BIND_ACCESSIBILITY_SERVICE")

    if errors:
        print("❌ Android 并发与合规检查失败：", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    kt_count = len(list(KT_ROOT.rglob("*.kt")))
    print(f"✅ Android 并发与合规检查通过（{kt_count} 个 Kotlin 文件，0 处 runBlocking，0 处无障碍空壳）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
