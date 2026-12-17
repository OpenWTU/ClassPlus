#!/usr/bin/env python3
"""
检查 Kotlin 块注释里是否出现嵌套的 `/*` 或 `*/`。

## 为什么需要这个

Kotlin 的块注释**支持嵌套**。所以注释正文里出现：

  · `/*`  → 被当成"又开了一层注释"，需要额外的 `*/` 才能闭合
  · `*/`  → 提前闭合，后面的注释文字变成代码

两者如果**恰好成对**（比如同时写了 `image/*` 和 `*/*`），
嵌套会相互抵消、看起来一切正常 —— 但只要改动其中一处，就会炸成
"Unclosed comment" 或一堆莫名其妙的 "Expecting member declaration"，
而且报错行号指向注释本身，很难联想到是注释语法问题。

2026-12-09 实际踩过：改了一处 `image/*` 的字面量，整个 MainActivity
报 39 个错，根因是注释嵌套平衡被破坏。

## 扫描方式

逐字符走一遍，正确跳过字符串字面量与行注释，只在**块注释内部**
检查是否出现 `/*` 或 `*/`。这样不会像简单正则那样把代码里的
`"image/*"` 误判成注释。
"""
import sys
from pathlib import Path


def scan(path: Path) -> list[str]:
    src = path.read_text(encoding='utf-8')
    problems: list[str] = []
    i = 0
    n = len(src)
    line = 1
    # 块注释嵌套深度；0 = 不在注释里
    depth = 0
    comment_start_line = 0

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ''

        if ch == '\n':
            line += 1
            i += 1
            continue

        # 行注释：跳到行尾（只在非块注释状态）
        if depth == 0 and ch == '/' and nxt == '/':
            while i < n and src[i] != '\n':
                i += 1
            continue

        # 字符串字面量：整体跳过（含三引号）
        if depth == 0 and ch == '"':
            triple = src.startswith('"""', i)
            if triple:
                i += 3
                while i < n and not src.startswith('"""', i):
                    if src[i] == '\n':
                        line += 1
                    i += 1
                i += 3
            else:
                i += 1
                while i < n:
                    if src[i] == '\\':
                        i += 2
                        continue
                    if src[i] == '\n':
                        line += 1
                    if src[i] == '"':
                        i += 1
                        break
                    i += 1
            continue

        # 块注释的开关
        if ch == '/' and nxt == '*':
            if depth == 0:
                comment_start_line = line
            else:
                problems.append(
                    f'{path}:{line}: 块注释内出现嵌套的 /*  '
                    f'（注释起始于第 {comment_start_line} 行）'
                )
            depth += 1
            i += 2
            continue

        if ch == '*' and nxt == '/':
            if depth > 0:
                depth -= 1
            i += 2
            continue

        i += 1

    if depth > 0:
        problems.append(
            f'{path}:{comment_start_line}: 块注释未闭合（嵌套深度 {depth}）'
        )
    return problems


def main(argv: list[str]) -> int:
    roots = [Path(a) for a in argv[1:]] or [Path('android/app/src/main/java')]
    files: list[Path] = []
    for r in roots:
        if r.is_dir():
            files += sorted(r.rglob('*.kt'))
        elif r.suffix == '.kt':
            files.append(r)

    all_problems: list[str] = []
    for f in files:
        all_problems += scan(f)

    if all_problems:
        print('❌ Kotlin 注释检查失败：')
        for p in all_problems:
            print('  ', p)
        return 1
    print(f'✅ Kotlin 注释检查通过（{len(files)} 个文件）')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
