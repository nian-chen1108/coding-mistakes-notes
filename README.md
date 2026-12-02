# coding-mistakes-notes

> 只记错，不抄题。一个可检索、可复习、可协作的刷题错题复盘库。

## 这是什么

这是我个人的刷题错题复盘仓库。每道题只留一份记录，记录的不是题目，而是**我在它身上栽的那一跤**，以及从这一跤里提炼出的可复用模式。

一篇记录通常很短，因为真正值钱的只有两件事：

1. **我当时为什么会错** —— 把思路出岔子的那一刻钉下来，防止下次在同一个岔路口再拐错。
2. **这个错能推广成什么** —— 它属于哪个模式、以后遇到什么特征就该条件反射地想起它。

## 为什么不做成题解库

- 题解网上已经足够多，而且比我写得好，抄一遍只产生噪音。
- 题目原文随时会变、也可能随时下架，抄进来是负债；**链接 + 题号**才是长寿的索引。
- 真正会遗忘的是判断过程，不是答案。答案可以现查，判断力只能靠复盘养出来。

所以本仓库**不包含**任何题目描述、测试用例或官方题解原文。若某篇误含，欢迎按 `docs/copyright.md` 给出的流程提 Issue 要求删除。

## 目录结构

```
├── README.md                  # 本文件
├── AGENTS.md                  # 仓库最高约束：定位、禁令、命名与工作流
├── LICENSE                    # 代码许可（MIT）
├── LICENSE-docs               # 文字内容许可（CC BY-NC-SA 4.0）
├── CONTRIBUTING.md            # 贡献流程与验收标准
├── docs/                      # 版权文档 + GitHub Pages 站点（Pages 源设为 /docs）
│   ├── copyright.md           # 版权细则与侵权处理流程
│   ├── index.html             # 错题检索页：搜索、标签筛选
│   ├── index.json             # 站点数据，由脚本生成
├── templates/
│   └── problem-template.md    # 单题模板，新增记录唯一入口
├── problems/
│   ├── leetcode/              # LeetCode 错题
│   ├── lanqiao/               # 蓝桥杯 / 蓝桥云课错题
│   └── other/                 # 其他平台与笔试
├── patterns/                  # 解题模式总结，按模式聚合多道题
├── mistakes/                  # 按月聚合的错题清单，复盘入口
├── scripts/generate_index.py  # 扫描 front matter 生成下方索引（阶段 3）
├── tools/                     # 一键收录工具（浏览器用户脚本 + 说明）
├── .github/                   # Issue / PR 模板、Actions（阶段 4）
└── （无 site/：Pages 的 branch 部署只支持 / 或 /docs）
```

## 新增一道错题

### 方式一：一键收录（推荐，目前只支持蓝桥云课）

1. 打开题目页，按 `Alt+S`（或点右下角「收录错题」）
2. 确认框里核对题号、标题、难度、标签，点「提交到仓库」
3. 文件直接出现在 `problems/lanqiao/` 下，本地不用做任何事

安装与 Token 配置见 [`tools/README.md`](tools/README.md)。**错因可以先空着**，之后随时补。

### 方式二：手工归档

1. **复制模板**：把 `templates/problem-template.md` 复制到对应平台目录，按约定命名。
   例：LeetCode 第 1 题 → `problems/leetcode/leetcode-0001-two-sum.md`
2. **填 front matter**：题号、官方链接、标签、错因分类、掌握度。字段定义见 `AGENTS.md` 3.2 节。
3. **写正文**：错因与洞察是**可选补充项**，留空时写「待补」即可，不算未完成。
4. **登记复习**：按 `mastery` 设定 `next_review`，到期回来复盘。

### 收录之后：更新索引（不能省）

本仓库**没有配置 GitHub Actions**，所以新增或修改错题后，索引表与 Pages 页面**不会自动更新**，需要在本地补一步：

```bash
git pull                              # 如果文件是网页或脚本提交的
python scripts/generate_index.py      # 重算 README 索引 + docs/index.json
git add -A && git commit -m "docs(problems): 收录 xxx"
git push
```

推送后 Pages 会自动重新部署，首页就能搜到新题。

只想检查字段有没有写错、不改文件，用 `python scripts/generate_index.py --check`。

命名规则、枚举取值、提交信息格式，全部在 `AGENTS.md` 里，不再重复。

## 复习机制

三个字段构成一个极简间隔复习系统，不依赖任何外部工具：

| 字段 | 作用 |
|---|---|
| `mastery` | 掌握度 0-3。0 完全不会 → 3 能秒出并讲清。**决定复习间隔**。 |
| `next_review` | 下次复习日期。到期即应复盘，按 `mastery` 对应间隔顺延。 |
| `review_count` | 有效复习次数。用于识别"反复背还是不会"的顽固题。 |

一套典型节奏：

| mastery | 含义 | 下次复习 |
|---|---|---|
| 0 | 看着答案都费劲 | +1 天 |
| 1 | 看题解能做，合上就忘 | +3 天 |
| 2 | 能独立做，但慢 / 要试错 | +14 天 |
| 3 | 能秒出思路并讲清为什么 | +60 天或不再排期 |

**顽固题识别**：`review_count >= 3` 但 `mastery` 仍 `<= 1` 的题，说明缺的是前置知识点而非练习量 —— 应该去 `patterns/` 补模式，而不是继续刷同类题。

## 错题索引

<!-- INDEX:START -->
> 索引由 `scripts/generate_index.py` 扫描 `problems/**/*.md` 自动生成。
> 当前还没有任何错题记录。
<!-- INDEX:END -->

> 手动浏览入口：`problems/` 按平台分目录；`mistakes/<YYYY-MM>.md` 按月份聚合，适合做阶段复盘。

## 阶段进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 0 | 初始化规则与骨架 | ✅ 已完成 |
| 1 | 版权与贡献规范 | ✅ 已完成 |
| 2 | 整理前 10 道错题 | ⬜ 未开始 |
| 3 | 索引脚本 | ⬜ 未开始 |
| 4 | Actions 自动更新索引 | ⬜ 未开始 |
| 5 | GitHub Pages 静态站 | ✅ 已完成 |
| 6 | 开放社区协作 | ⬜ 未开始 |
| 7 | 推广与复盘 | ⬜ 未开始 |

## 版权与许可

本仓库采用**代码 / 内容分离**的双许可：

| 范围 | 许可 | 文件 |
|---|---|---|
| 代码：`scripts/`、`site/` 源码、workflow 配置 | MIT | [`LICENSE`](LICENSE) |
| 文字内容：`problems/`、`patterns/`、`mistakes/`、`docs/`、`templates/` 及说明文档 | CC BY-NC-SA 4.0 | [`LICENSE-docs`](LICENSE-docs) |

即：代码随便用，文字可转载可改编但**须署名、非商业、同协议共享**。

## 免责声明

- 本仓库仅为个人学习复盘记录，**不含**任何平台题目原文、测试用例或官方题解内容。
- 所有题号与链接仅作定位用途，题目版权归原平台所有。
- 若权利人认为本仓库内容侵权，请通过 Issue 联系，核实后立即删除。
