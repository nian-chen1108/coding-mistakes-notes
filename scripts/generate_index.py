#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""扫描 problems/ 下的错题记录，把索引表写进 README.md。

用法：
    python scripts/generate_index.py            生成索引并写回 README.md
    python scripts/generate_index.py --check    只校验字段，发现问题以非 0 退出
    python scripts/generate_index.py --stdout   把索引表打印到终端，不改文件

设计约束：
    - 零第三方依赖（GitHub Actions 里可直接 python 跑，不用 pip install）
    - 只解析本项目用到的那一小撮 YAML（键值、引号字符串、行内数组、行尾注释）
    - templates/ 目录必须排除，否则模板本身会被当成一道题
"""

import os
import re
import sys
import json
import datetime

# ── 常量 ────────────────────────────────────────────────────────────
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBLEMS_DIR = os.path.join(ROOT, "problems")
README = os.path.join(ROOT, "README.md")
DOCS_DIR = os.path.join(ROOT, "docs")
JSON_OUT = os.path.join(DOCS_DIR, "index.json")

START_MARK = "<!-- INDEX:START -->"
END_MARK = "<!-- INDEX:END -->"

REQUIRED = [
    "platform", "problem_id", "title", "link", "difficulty",
    "tags", "mistake_type", "mastery", "next_review", "review_count",
]
PLATFORMS = {"leetcode", "lanqiao", "other"}
DIFFICULTIES = {"easy", "medium", "hard", "unknown"}
MISTAKE_TYPES = {
    "wrong-approach", "misread", "edge-case", "complexity",
    "implementation-bug", "knowledge-gap", "template-mistake",
    "strategy", "pending", "other",
}
DIFF_CN = {"easy": "简单", "medium": "中等", "hard": "困难", "unknown": "—"}
PLATFORM_CN = {"leetcode": "LeetCode", "lanqiao": "蓝桥", "other": "其他"}


# ── front matter 解析 ────────────────────────────────────────────────
def strip_comment(value):
    """去掉行尾注释，但引号内的 # 不算注释。"""
    in_quote = False
    quote_char = ""
    for i, ch in enumerate(value):
        if ch in "\"'":
            if not in_quote:
                in_quote, quote_char = True, ch
            elif quote_char == ch:
                in_quote = False
        elif ch == "#" and not in_quote and (i == 0 or value[i - 1].isspace()):
            return value[:i].rstrip()
    return value.rstrip()


def unquote(text):
    text = text.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        return text[1:-1]
    return text


def parse_yaml_subset(block):
    """解析本项目用到的 YAML 子集。返回 dict，解析不了的键保留原始字符串。"""
    data = {}
    for line in block.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if ":" not in line:
            continue
        key, _, raw = line.partition(":")
        key = key.strip()
        value = strip_comment(raw).strip()
        if value.startswith("[") and value.endswith("]"):
            inner = value[1:-1].strip()
            data[key] = [unquote(x) for x in inner.split(",") if x.strip()] if inner else []
        else:
            data[key] = unquote(value)
    return data


def read_record(path):
    """读一个 md 文件，返回 (front matter dict, 正文, 错误列表)。"""
    rel = os.path.relpath(path, ROOT).replace("\\", "/")
    errors = []
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError as exc:
        return {}, "", ["无法读取文件: %s" % exc]

    if not text.startswith("---"):
        return {}, text, ["%s: 文件开头不是 ---，缺少 front matter" % rel]

    m = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n", text, re.S)
    if not m:
        return {}, text, ["%s: front matter 没有正确闭合（找不到第二个 ---）" % rel]

    return parse_yaml_subset(m.group(1)), text[m.end():], errors



def has_note(body):
    """判断正文是否写了实质内容（不只是「待补」和空表格）。"""
    keep = []
    for line in body.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or s.startswith("|") or s.startswith(">"):
            continue
        if s in ("待补。", "待补", "待补，"):
            continue
        if re.match(r"^[-*]\s*$", s):
            continue
        keep.append(s)
    return len(" ".join(keep)) >= 40


# ── 校验 ────────────────────────────────────────────────────────────
def validate(path, meta, body):
    """返回问题列表；空列表表示合法。"""
    errors = []
    rel = os.path.relpath(path, ROOT).replace("\\", "/")

    for key in REQUIRED:
        if key not in meta or meta[key] == "":
            errors.append("%s: 缺少必填字段 %s" % (rel, key))
    if errors:
        return errors  # 字段不齐时后面没法继续判断

    if meta["platform"] not in PLATFORMS:
        errors.append("%s: platform=%s 不在 %s 中" % (rel, meta["platform"], sorted(PLATFORMS)))
    else:
        # 目录必须与 platform 一致
        expect_dir = os.path.join(PROBLEMS_DIR, meta["platform"])
        if os.path.normcase(os.path.dirname(path)) != os.path.normcase(expect_dir):
            errors.append("%s: platform=%s 与所在目录不一致" % (rel, meta["platform"]))

    if meta["difficulty"] not in DIFFICULTIES:
        errors.append("%s: difficulty=%s 不在 %s 中" % (rel, meta["difficulty"], sorted(DIFFICULTIES)))

    if meta["mistake_type"] not in MISTAKE_TYPES:
        errors.append("%s: mistake_type=%s 不在枚举中" % (rel, meta["mistake_type"]))

    if not isinstance(meta["tags"], list):
        errors.append("%s: tags 必须是数组，如 [array, hash-table]" % rel)

    mastery = str(meta["mastery"])
    if mastery not in {"0", "1", "2", "3"}:
        errors.append("%s: mastery=%s 必须是 0/1/2/3" % (rel, mastery))

    review = str(meta["review_count"])
    if not review.isdigit():
        errors.append("%s: review_count=%s 必须是非负整数" % (rel, review))

    if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(meta["next_review"])):
        errors.append("%s: next_review=%s 必须形如 2026-11-27" % (rel, meta["next_review"]))
    else:
        try:
            datetime.date.fromisoformat(str(meta["next_review"]))
        except ValueError:
            errors.append("%s: next_review=%s 不是有效日期" % (rel, meta["next_review"]))

    link = str(meta["link"])
    if not link.startswith("https://"):
        errors.append("%s: link 必须是 https:// 开头的官方链接" % rel)

    # 文件名与题号、平台要对得上
    fname = os.path.basename(path)
    expect_prefix = "%s-%s" % (meta["platform"], meta["problem_id"])
    if not fname.startswith(expect_prefix):
        errors.append(
            "%s: 文件名应以 %s 开头（当前 %s）" % (rel, expect_prefix, fname)
        )

    return errors


# ── 渲染 ────────────────────────────────────────────────────────────
def mastery_dots(value):
    """0-3 转成 ●●○○ 形式，一眼看出掌握程度。"""
    try:
        n = int(value)
    except (TypeError, ValueError):
        n = 0
    n = max(0, min(3, n))
    return "●" * n + "○" * (3 - n)


def collect():
    """遍历 problems/ 下所有记录，返回 (records, errors)。"""
    records, errors = [], []
    if not os.path.isdir(PROBLEMS_DIR):
        return records, ["找不到 problems/ 目录"]

    for dirpath, dirnames, filenames in os.walk(PROBLEMS_DIR):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for name in sorted(filenames):
            if not name.endswith(".md") or name.startswith("."):
                continue
            path = os.path.join(dirpath, name)
            meta, body, read_errors = read_record(path)
            if read_errors:
                errors.extend(read_errors)      # front matter 结构坏了，不再逐字段挑错
            else:
                errors.extend(validate(path, meta, body))
            if meta:
                meta["_path"] = os.path.relpath(path, ROOT).replace("\\", "/")
                meta["_has_note"] = has_note(body)
                records.append(meta)

    records.sort(key=lambda r: (str(r.get("platform", "")), str(r.get("problem_id", ""))))
    return records, errors


def render(records):
    """生成要注入 README 的 Markdown 片段。"""
    today = datetime.date.today()
    total = len(records)
    due = 0
    pending = 0
    for r in records:
        try:
            if datetime.date.fromisoformat(str(r.get("next_review"))) <= today:
                due += 1
        except ValueError:
            pass
        if r.get("mistake_type") == "pending":
            pending += 1

    if total == 0:
        return (
            "> 索引由 `scripts/generate_index.py` 扫描 `problems/**/*.md` 自动生成。\n"
            "> 当前还没有任何错题记录。\n"
        )

    lines = []
    summary = "> 共 **%d** 篇" % total
    if due:
        summary += " · 待复习 **%d** 篇" % due
    if pending:
        summary += " · 待补错因 %d 篇" % pending
    summary += "（截至 %s）" % today.isoformat()
    lines.append(summary)
    lines.append("")
    lines.append("| 题号 | 标题 | 平台 | 难度 | 标签 | 掌握 | 下次复习 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")

    for r in records:
        tags = r.get("tags") or []
        tag_text = "、".join(tags) if isinstance(tags, list) else str(tags)
        if len(tag_text) > 24:
            tag_text = tag_text[:23] + "…"
        lines.append(
            "| [%s](%s) | %s | %s | %s | %s | %s | %s |"
            % (
                r.get("problem_id", ""),
                r.get("link", ""),
                str(r.get("title", "")).replace("|", "\\|"),
                PLATFORM_CN.get(str(r.get("platform", "")), str(r.get("platform", ""))),
                DIFF_CN.get(str(r.get("difficulty", "")), str(r.get("difficulty", ""))),
                tag_text.replace("|", "\\|") or "—",
                mastery_dots(r.get("mastery")),
                r.get("next_review", ""),
            )
        )
    lines.append("")
    lines.append("> 掌握度：●=已掌握一步，○=还差一步。"
                 "本表由 `scripts/generate_index.py` 自动生成，请勿手改；"
                 "详细错因见各题目文件。")
    return "\n".join(lines) + "\n"


def write_readme(table):
    """把表格替换进 README 的两个标记之间。返回是否成功。"""
    if not os.path.exists(README):
        print("[错误] 找不到 README.md")
        return False
    with open(README, encoding="utf-8") as f:
        content = f.read()

    if START_MARK not in content or END_MARK not in content:
        print("[错误] README.md 里缺少索引标记 %s / %s" % (START_MARK, END_MARK))
        return False

    pattern = re.compile(re.escape(START_MARK) + r".*?" + re.escape(END_MARK), re.S)
    block = START_MARK + "\n" + table + END_MARK
    new_content = pattern.sub(lambda _: block, content, count=1)

    if new_content == content:
        print("[跳过] README.md 无需更新")
        return True

    with open(README, "w", encoding="utf-8", newline="\n") as f:
        f.write(new_content)
    print("[完成] 已更新 README.md 的索引区")
    return True



def mastery_label(value):
    """掌握度转成一句人话，页面上比圆点更好读。"""
    return {"0": "完全不会", "1": "看题解能做", "2": "独立但慢", "3": "能讲清"}.get(str(value), "未知")


def write_json(records):
    """生成 docs/index.json，供 Pages 静态站读取。"""
    if not os.path.isdir(DOCS_DIR):
        os.makedirs(DOCS_DIR, exist_ok=True)

    payload = {
        "generated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "count": len(records),
        "records": [],
    }
    for r in records:
        tags = r.get("tags") or []
        payload["records"].append({
            "platform": str(r.get("platform", "")),
            "platform_cn": PLATFORM_CN.get(str(r.get("platform", "")), str(r.get("platform", ""))),
            "problem_id": str(r.get("problem_id", "")),
            "title": str(r.get("title", "")),
            "link": str(r.get("link", "")),
            "difficulty": str(r.get("difficulty", "")),
            "difficulty_cn": DIFF_CN.get(str(r.get("difficulty", "")), str(r.get("difficulty", ""))),
            "tags": tags if isinstance(tags, list) else [],
            "mistake_type": str(r.get("mistake_type", "")),
            "mastery": int(r.get("mastery") or 0),
            "next_review": str(r.get("next_review", "")),
            "review_count": int(r.get("review_count") or 0),
            "path": str(r.get("_path", "")),
            "has_note": bool(r.get("_has_note")),
        })

    with open(JSON_OUT, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("[完成] 已生成 docs/index.json（%d 条）" % len(records))
    return True


# ── 入口 ────────────────────────────────────────────────────────────
def main(argv):
    check_only = "--check" in argv
    to_stdout = "--stdout" in argv

    records, errors = collect()

    if errors:
        print("[发现 %d 个问题]" % len(errors))
        for e in errors:
            print("  - " + e)
        if check_only:
            return 1
    else:
        print("[校验通过] %d 篇记录" % len(records))

    table = render(records)

    if to_stdout:
        print()
        print(table)
        return 0

    if check_only:
        return 0

    ok = write_readme(table)
    write_json(records)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
