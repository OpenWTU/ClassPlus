#!/usr/bin/env python3
"""
校验版本号四处一致。

## 为什么需要这个脚本

版本号散在四个地方，任何一个没跟上都会让用户看到自相矛盾的信息：

    android/app/build.gradle          appVersionName   → APK 的 versionName
    apps/api/src/health.controller.ts SERVICE_VERSION  → 设置页「关于」、概览「服务状态」
    package.json / apps/*/package.json  version         → npm 元数据

2026-12-10 踩过一次：APK 已经发到 1.1.9，而 SERVICE_VERSION 还停在 1.1.0。
用户在「设置 → 关于」看到 1.1.0，手机上装的却是 1.1.9 ——
除了「版本号是错的」之外得不出别的结论。

这类错误编译期零信号、运行期也不报错，只能靠静态比对挡住。

## 用法

    python3 scripts/check-version-sync.py

发布前和 check-remoteviews.py / check-kotlin-comments.py 一起跑。
退出码非 0 表示不一致。
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# (说明, 文件, 提取函数)
def gradle_version(text: str) -> str | None:
    """从 build.gradle 的 `?: '1.1.9'` 默认值里取 versionName"""
    m = re.search(r"def appVersionName\s*=\s*\(project\.findProperty\('appVersionName'\)\s*\?:\s*'([^']+)'\)", text)
    return m.group(1) if m else None


def health_version(text: str) -> str | None:
    m = re.search(r"SERVICE_VERSION\s*=\s*'([^']+)'", text)
    return m.group(1) if m else None


def pkg_version(path: Path) -> str | None:
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("version")
    except Exception:
        return None


SOURCES = [
    ("android/app/build.gradle", gradle_version),
    ("apps/api/src/health.controller.ts", health_version),
]


def main() -> int:
    found: list[tuple[str, str]] = []
    problems: list[str] = []

    for rel, extract in SOURCES:
        p = ROOT / rel
        if not p.exists():
            problems.append(f"{rel}: 文件不存在")
            continue
        v = extract(p.read_text(encoding="utf-8"))
        if not v:
            problems.append(f"{rel}: 提取不到版本号（提取正则可能需要随代码调整）")
            continue
        found.append((rel, v))

    for rel in ["package.json", "apps/api/package.json", "apps/web/package.json"]:
        v = pkg_version(ROOT / rel)
        if not v:
            problems.append(f"{rel}: 读不到 version 字段")
            continue
        found.append((rel, v))

    if problems:
        print("❌ 版本号检查失败：")
        for p in problems:
            print("  ", p)
        return 1

    values = {v for _, v in found}
    if len(values) == 1:
        v = values.pop()
        print(f"✅ 版本号四处一致：{v}")
        return 0

    print("❌ 版本号不一致：")
    for rel, v in found:
        print(f"   {v:10} {rel}")
    print("\n四处必须指向同一个版本；发布前改齐再打包。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
