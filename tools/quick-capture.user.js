// ==UserScript==
// @name         错题一键收录 · coding-mistakes-notes
// @namespace    coding-mistakes-notes
// @version      0.1.0
// @description  在蓝桥云课题目页按 Alt+S，把当前题收录成 Markdown 模板并提交到你的 GitHub 错题仓库
// @author       coding-mistakes-notes
// @match        https://www.lanqiao.cn/problems/*
// @match        https://lanqiao.cn/problems/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.github.com
// @run-at       document-idle
// ==/UserScript==

/**
 * ═══════════════════════════════════════════════════════════════
 *  这个脚本做什么
 * ───────────────────────────────────────────────────────────────
 *  1. 在题目页读取：URL、题号、标题、难度、标签（只读当前页面已渲染的信息）
 *  2. 用仓库模板生成一份 front matter 已填好的 Markdown
 *  3. 调用 GitHub Contents API，把文件直接写进你的仓库
 *
 *  它不做什么（重要）
 *  3.1 不读取、不复制题目描述 / 测试用例 / 题解
 *  3.2 不请求平台任何接口，不批量抓取，不后台运行
 *  3.3 不上报任何数据，Token 只存在你自己浏览器的脚本存储里
 * ═══════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  // ── 常量 ──────────────────────────────────────────────────────
  const CFG_KEY = 'cmn_config';
  const DEFAULT_CFG = {
    owner: '',                    // GitHub 用户名
    repo: '',                     // 仓库名，如 coding-mistakes-notes
    branch: 'main',               // 分支
    token: '',                    // 细粒度 PAT，只需 Contents 读写
    dir: 'problems/lanqiao',      // 收录目录
    direct: false,                // true = 跳过确认直接提交
  };

  const DIFF_OPTS = [['easy', '简单'], ['medium', '中等'], ['hard', '困难'], ['unknown', '未知']];
  const LAST_DIFF_KEY = 'cmn_last_difficulty';

  const DIFF_MAP = {
    '简单': 'easy', '容易': 'easy', '入门': 'easy', '初级': 'easy',
    '中等': 'medium', '普通': 'medium', '中级': 'medium',
    '困难': 'hard', '较难': 'hard', '高级': 'hard', '挑战': 'hard',
  };

  // ── 配置读写 ──────────────────────────────────────────────────
  const readCfg = () => Object.assign({}, DEFAULT_CFG, GM_getValue(CFG_KEY, {}));
  const saveCfg = (c) => GM_setValue(CFG_KEY, c);
  const cfgReady = (c) => Boolean(c.owner && c.repo && c.token);

  // ── 基础工具 ──────────────────────────────────────────────────
  /** 中文内容必须先转 UTF-8 字节再 base64，否则 GitHub 收到的会是乱码 */
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  /** 把 GM_xmlhttpRequest 包成 Promise，统一超时与错误 */
  function http(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest(Object.assign({
        timeout: 20000,
        onload: resolve,
        onerror: () => reject(new Error('网络请求失败，检查网络或 Token 权限')),
        ontimeout: () => reject(new Error('请求超时（20 秒）')),
      }, opts));
    });
  }

  function todayISO(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return d.toISOString().slice(0, 10);
  }

  /** YAML 双引号字符串里的双引号与反斜杠必须转义，否则 front matter 会解析失败 */
  function escYaml(s) {
    return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  // ── 页面解析（全部为启发式，抓不到就降级，绝不报错中断）────────
  /**
   * 难度：两遍扫描。
   * 蓝桥的徽章长这样「中等 LV8」，文本被拼在一起，所以先找完全相等的，
   * 再放宽到"包含难度词且总长不超过 10"——用长度限制把题面里的"简单"挡在外面。
   */
  const DIFF_RE = /^(简单|容易|入门|初级|中等|普通|中级|困难|较难|高级|挑战)(?:\s*LV\s*\d+)?$/i;
  const DIFF_ANY = /(简单|容易|入门|初级|中等|普通|中级|困难|较难|高级|挑战)/;

  /** 取整页纯文本；innerText 不可用时退回 textContent */
  function pageText() {
    const b = document.body;
    return (b && (b.innerText || b.textContent)) || '';
  }

  /**
   * 标题：去掉平台后缀，再去掉开头那个标记状态的前导数字。
   * 蓝桥的 document.title 形如「0分块 - 蓝桥云课」，那个 0 不是标题的一部分。
   * 只去掉「单个数字 + 紧跟非数字」的情况，"2023年xxx" 这种不会被误伤。
   */
  function pickTitle() {
    const raw = (document.title || '').trim();
    let t = raw.split(/\s*[-_|｜]\s*/)[0].trim();
    const stripped = t.replace(/^\d(?=[^\d\s])/, '');
    // 削掉数字后若以「的/个/只」这类量词开头，说明原本数字就是标题的一部分（如「5的倍数」），保留原样
    if (stripped !== t && !/^[的个只条张位次]/.test(stripped)) t = stripped;
    return t || '未命名题目';
  }

  /** 读元素的 class，兼容 SVG（className 是对象而非字符串） */
  function attrClass(el) {
    if (!el) return '';
    const c = el.className;
    return typeof c === 'string' ? c : (el.getAttribute ? (el.getAttribute('class') || '') : '');
  }

  /**
   * 蓝桥的难度徽章：div.difficult-level-tag.middle > span.level-text
   * 等级写在 class 里（easy / middle / hard），可见文本只有一个单字（易 / 中 / 难）。
   * 这是最可靠的来源，优先级高于任何文本匹配。
   */
  function pickDifficultyFromBadge() {
    const badge = document.querySelector('[class*="difficult-level-tag"]');
    if (!badge) return '';

    const self = attrClass(badge);
    const parent = badge.parentElement ? attrClass(badge.parentElement) : '';
    const combo = ' ' + self + ' ' + parent + ' ';

    if (/\bmiddle\b/i.test(combo) || /\bmedium\b/i.test(combo)) return 'medium';
    if (/\beasy\b/i.test(combo) || /\blower\b/i.test(combo)) return 'easy';
    if (/\bhard\b/i.test(combo) || /\bhigh\b/i.test(combo)) return 'hard';

    // class 没带等级时，退回看单字文本
    const single = { '易': 'easy', '中': 'medium', '难': 'hard' };
    const inner = badge.querySelector('[class*="level-text"]') || badge;
    const txt = (inner.textContent || '').trim();
    if (txt.length === 1 && single[txt]) return single[txt];

    return '';
  }

  /**
   * 难度：四级兜底。
   * ① 难度徽章的 class（最可靠，蓝桥把等级写在 class 里）
   * ② 叶子节点整串匹配（「中等」「中等 LV8」）
   * ③ 以「难度」二字为锚点，取其后紧邻的文本——页面上实际是「难度 [中等] LV8」，
   *    难度词被方括号包着，中间还隔着空白，所以允许中间出现非中文字符
   * ④ 最后手段：短元素里包含难度词
   */
  function pickDifficulty() {
    const fromBadge = pickDifficultyFromBadge();
    if (fromBadge) return fromBadge;

    const leaves = [];
    document.querySelectorAll('span, div, em, i, b, strong, p').forEach((el) => {
      if (el.children.length > 0) return;
      const t = (el.textContent || '').trim();
      if (t && t.length <= 12) leaves.push(t);
    });

    for (const t of leaves) {
      const m = t.match(DIFF_RE);
      if (m) return DIFF_MAP[m[1]];
    }

    const near = pageText().match(
      /难度[^\u4e00-\u9fa5]{0,20}(简单|容易|入门|初级|中等|普通|中级|困难|较难|高级|挑战)/
    );
    if (near) return DIFF_MAP[near[1]];

    for (const t of leaves) {
      if (t.length <= 6 && DIFF_ANY.test(t)) return DIFF_MAP[t.match(DIFF_ANY)[1]];
    }
    return 'unknown';
  }

  /**
   * 标签：只用「标签」二字当锚点，只在它紧邻的容器里取。
   * 页面别处还有「蓝桥杯 / 国赛 / 2026 / dfs」这类比赛与推荐标签，
   * 按 class 或 /tag 链接全页扫会把它们一起抓进来（实测抓到 61 个候选）。
   */
  function pickTags() {
    let out = [];

    // ① 找文本恰好是「标签」的元素，收集同一容器内的叶子文本
    const anchors = document.querySelectorAll('span, div, dt, th, label, p');
    for (let i = 0; i < anchors.length && !out.length; i++) {
      if ((anchors[i].textContent || '').trim() !== '标签') continue;
      const box = anchors[i].parentElement;
      if (!box) continue;
      const leaves = box.querySelectorAll('*');
      for (let j = 0; j < leaves.length; j++) {
        if (leaves[j].children.length > 0) continue;
        const t = (leaves[j].textContent || '').trim();
        if (!t || t === '标签' || t.length > 12) continue;
        if (/^(难度|通过率|总通过|总提交|提交)/.test(t)) continue;
        out.push(t);
      }
    }

    // ② 兜底：从整页文本截「标签」后面那一行，按分隔符切开
    if (!out.length) {
      const m = pageText().match(/标签[^\u4e00-\u9fa5]{0,5}([^\n]{1,60})/);
      if (m) {
        out = m[1].split(/[、,，\s/|]+/)
          .map((x) => x.trim())
          .filter((x) => x && x.length <= 12);
      }
    }

    // 粘连保护：只剩一个且偏长，说明标签之间没有分隔符，宁可留空也不要脏数据
    if (out.length === 1 && out[0].length >= 5) return [];

    const seen = new Set();
    return out
      .map(toTag)
      .filter((t) => t && !seen.has(t) && (seen.add(t), true))
      .slice(0, 8);
  }

  /** 标签归一化：去空白、去标点，中文原样保留（蓝桥的标签体系是中文） */
  function toTag(s) {
    return String(s)
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^\w\u4e00-\u9fa5-]/g, '')
      .toLowerCase();
  }

  function parseProblem() {
    const link = location.origin + location.pathname;        // 去掉查询参数与锚点
    const m = location.pathname.match(/\/problems\/(\d+)/);
    const rawId = m ? m[1] : '';
    const problemId = rawId ? rawId.padStart(4, '0') : '';

    const title = pickTitle();

    return {
      platform: 'lanqiao',
      problemId,
      title,
      link,
      difficulty: pickDifficulty(),
      tags: pickTags(),
    };
  }

  /** 文件名：lanqiao-0001-two-sum.md；中文标题转不出 slug 时只保留题号 */
  function buildFileName(p) {
    const idPart = p.problemId || 'unknown';
    const slug = p.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return ['lanqiao', idPart, slug].filter(Boolean).join('-') + '.md';
  }

  // ── Markdown 生成（结构与 templates/problem-template.md 保持一致）──
  function buildMarkdown(p) {
    const tagLine = p.tags.length ? `[${p.tags.join(', ')}]` : '[]';
    return `---
platform: lanqiao
problem_id: "${escYaml(p.problemId)}"
title: "${escYaml(p.title)}"
link: "${escYaml(p.link)}"
difficulty: ${p.difficulty}
tags: ${tagLine}
mistake_type: pending
mastery: 0
next_review: ${todayISO(1)}
review_count: 0
---

# ${p.problemId} · ${p.title}

> 一句话说清这题要我做什么（自己的话，不含原题数值与示例）。

## 我的错误

- **当时的第一反应**：
- **崩在哪一步**：
- **根本原因**：

## 关键洞察

> 一句话洞察：

## 正确思路

1. **观察 / 转化**：
2. **为什么可行**：
3. **复杂度**：时间 O( )，空间 O( )

## 代码模板

\`\`\`python
# 适用场景：
# 复杂度：时间 O() / 空间 O()
\`\`\`

## 易错点

- [ ] 

## 变体

| 题号 / 链接 | 变了什么 | 对应调整 |
|---|---|---|
|  |  |  |

## 复盘记录

| 日期 | mastery 变化 | 这次发现了什么 |
|---|---|---|
| ${todayISO(0)} | — → 0 | 自动收录，待补错因 |
`;
  }

  // ── GitHub API ───────────────────────────────────────────────
  function ghHeaders(cfg) {
    return {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  /** 返回文件是否已存在，避免覆盖你已写好的错因 */
  async function fileExists(cfg, path) {
    const r = await http({
      method: 'GET',
      url: `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}?ref=${cfg.branch}`,
      headers: ghHeaders(cfg),
    });
    if (r.status === 200) return true;
    if (r.status === 404) return false;
    if (r.status === 401) throw new Error('Token 无效或已过期（401）');
    if (r.status === 403) throw new Error('Token 权限不足（403），需 Contents 读写权限');
    throw new Error(`查重失败：GitHub 返回 ${r.status}`);
  }

  async function commitFile(cfg, path, content, message) {
    const r = await http({
      method: 'PUT',
      url: `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}`,
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(cfg)),
      data: JSON.stringify({ message, content: utf8ToBase64(content), branch: cfg.branch }),
    });
    if (r.status >= 200 && r.status < 300) {
      try { return JSON.parse(r.responseText); } catch (e) { return {}; }
    }
    let detail = '';
    try { detail = JSON.parse(r.responseText).message || ''; } catch (e) { /* 忽略解析失败 */ }
    throw new Error(`提交失败 ${r.status}${detail ? '：' + detail : ''}`);
  }

  // ── UI ───────────────────────────────────────────────────────
  const CSS = `
    .cmn-btn{position:fixed;right:20px;bottom:88px;z-index:2147483646;display:flex;align-items:center;gap:6px;
      padding:9px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.18);cursor:pointer;
      background:#26215C;color:#CECBF6;font:500 13px/1 -apple-system,"Segoe UI","PingFang SC",sans-serif;
      box-shadow:0 2px 8px rgba(0,0,0,.25)}
    .cmn-btn:hover{background:#3C3489}
    .cmn-btn[data-busy="1"]{opacity:.6;pointer-events:none}
    .cmn-toast{position:fixed;right:20px;bottom:148px;z-index:2147483647;max-width:340px;
      padding:11px 14px;border-radius:10px;background:#2C2C2A;color:#F1EFE8;border:1px solid rgba(255,255,255,.12);
      font:400 13px/1.6 -apple-system,"Segoe UI","PingFang SC",sans-serif;white-space:pre-wrap}
    .cmn-toast[data-kind="ok"]{border-color:#5DCAA5;color:#9FE1CB}
    .cmn-toast[data-kind="err"]{border-color:#F09595;color:#F7C1C1}
    .cmn-mask{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);
      display:flex;align-items:center;justify-content:center;padding:20px}
    .cmn-panel{width:100%;max-width:460px;max-height:86vh;overflow:auto;background:#1F1F1E;color:#F1EFE8;
      border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:20px;
      font:400 13px/1.6 -apple-system,"Segoe UI","PingFang SC",sans-serif}
    .cmn-panel h3{margin:0 0 4px;font-size:15px;font-weight:500}
    .cmn-panel p{margin:0 0 14px;font-size:12px;color:#B4B2A9}
    .cmn-panel label{display:block;margin:12px 0 4px;font-size:12px;color:#D3D1C7}
    .cmn-panel input[type=text],.cmn-panel input[type=password]{width:100%;box-sizing:border-box;padding:8px 10px;
      border-radius:8px;border:1px solid rgba(255,255,255,.16);background:#2C2C2A;color:#F1EFE8;
      font:400 13px/1.4 ui-monospace,Consolas,monospace}
    .cmn-row{display:flex;gap:10px}
    .cmn-row>*{flex:1}
    .cmn-actions{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
    .cmn-actions button{padding:8px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.16);
      background:#2C2C2A;color:#F1EFE8;cursor:pointer;font:500 13px/1 -apple-system,sans-serif}
    .cmn-actions button[data-primary]{background:#534AB7;border-color:#7F77DD;color:#EEEDFE}
    .cmn-chk{display:flex;align-items:center;gap:8px;margin-top:14px;font-size:12px;color:#D3D1C7}
    .cmn-diffs{display:flex;gap:8px;margin-top:6px}
    .cmn-diffs button{flex:1;padding:7px 0;border-radius:8px;border:1px solid rgba(255,255,255,.16);
      background:#2C2C2A;color:#D3D1C7;cursor:pointer;font:500 12.5px/1 -apple-system,sans-serif}
    .cmn-diffs button[aria-pressed="true"]{background:#3C3489;border-color:#AFA9EC;color:#CECBF6}
    .cmn-hint{margin:6px 0 0;font-size:11.5px;color:#888780}
    .cmn-preview{margin:10px 0 0;padding:10px;border-radius:8px;background:#2C2C2A;color:#B4B2A9;
      font:400 12px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;max-height:150px;overflow:auto}
  `;

  let toastTimer = null;
  function toast(msg, kind) {
    let el = document.querySelector('.cmn-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'cmn-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.dataset.kind = kind || '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), 6000);
  }

  function openSettings(cfg) {
    const mask = document.createElement('div');
    mask.className = 'cmn-mask';
    mask.innerHTML = `
      <div class="cmn-panel">
        <h3>错题一键收录 · 设置</h3>
        <p>填写你自己的 GitHub 仓库与访问令牌。令牌只保存在本机浏览器，不会上传到任何服务器。</p>
        <div class="cmn-row">
          <div><label>GitHub 用户名</label><input id="cmn-owner" type="text" placeholder="your-name"></div>
          <div><label>仓库名</label><input id="cmn-repo" type="text" placeholder="coding-mistakes-notes"></div>
        </div>
        <div class="cmn-row">
          <div><label>分支</label><input id="cmn-branch" type="text" placeholder="main"></div>
          <div><label>收录目录</label><input id="cmn-dir" type="text" placeholder="problems/lanqiao"></div>
        </div>
        <label>访问令牌（细粒度 PAT，仅需 Contents: Read and write）</label>
        <input id="cmn-token" type="password" placeholder="github_pat_...">
        <label class="cmn-chk"><input id="cmn-direct" type="checkbox"> 解析后直接提交，不再弹确认</label>
        <div class="cmn-actions">
          <button id="cmn-cancel">取消</button>
          <button id="cmn-save" data-primary>保存</button>
        </div>
      </div>`;
    document.body.appendChild(mask);

    mask.querySelector('#cmn-owner').value = cfg.owner;
    mask.querySelector('#cmn-repo').value = cfg.repo;
    mask.querySelector('#cmn-branch').value = cfg.branch;
    mask.querySelector('#cmn-dir').value = cfg.dir;
    mask.querySelector('#cmn-token').value = cfg.token;
    mask.querySelector('#cmn-direct').checked = cfg.direct;

    const close = () => mask.remove();
    mask.querySelector('#cmn-cancel').onclick = close;
    mask.onclick = (e) => { if (e.target === mask) close(); };
    mask.querySelector('#cmn-save').onclick = () => {
      const next = {
        owner: mask.querySelector('#cmn-owner').value.trim(),
        repo: mask.querySelector('#cmn-repo').value.trim(),
        branch: mask.querySelector('#cmn-branch').value.trim() || 'main',
        dir: mask.querySelector('#cmn-dir').value.trim().replace(/^\/+|\/+$/g, '') || 'problems/lanqiao',
        token: mask.querySelector('#cmn-token').value.trim(),
        direct: mask.querySelector('#cmn-direct').checked,
      };
      if (!next.owner || !next.repo || !next.token) {
        toast('用户名、仓库名、令牌都不能为空', 'err');
        return;
      }
      saveCfg(next);
      close();
      toast('设置已保存，按 Alt+S 试试收录当前题', 'ok');
    };
  }

  /** 页面探测：把"脚本到底看到了什么"摊开，方便你反馈、我调规则 */
  function probe() {
    const diffHits = [];
    document.querySelectorAll('span, div, em, i, b, strong, p').forEach((el) => {
      if (el.children.length > 0) return;
      const t = (el.textContent || '').trim();
      if (t.length <= 4 && DIFF_MAP[t]) diffHits.push(t);
    });
    // 与 pickTags 保持同一口径：只数「标签」锚点容器内的候选，不再统计全页 /tag 链接
    let tagCount = 0;
    const anchors = document.querySelectorAll('span, div, dt, th, label, p');
    for (const el of anchors) {
      if ((el.textContent || '').trim() !== '标签') continue;
      const box = el.parentElement;
      if (box) tagCount = box.querySelectorAll('*').length;
      break;
    }
    return {
      titleRaw: document.title || '(空)',
      diffHits: [...new Set(diffHits)].slice(0, 5),
      tagCount,
      badgeDiff: pickDifficultyFromBadge(),
    };
  }

  /**
   * 确认卡片。canSubmit=false 时退化成只读预览：
   * 先让你看清解析对不对，再去配仓库——否则第一次用的人会卡在"必须先填 Token"上。
   *
   * 难度是手选项：蓝桥 learning 页不渲染难度徽章，页面文本里根本搜不到「中等」，
   * 从 DOM 抓不到就由人选一次，选完记住，下次默认沿用。
   */
  function confirmBox(p, fileName, canSubmit) {
    return new Promise((resolve) => {
      const mask = document.createElement('div');
      mask.className = 'cmn-mask';
      const info = probe();
      let picked = p.difficulty && p.difficulty !== 'unknown'
        ? p.difficulty
        : GM_getValue(LAST_DIFF_KEY, 'unknown');

      mask.innerHTML = `
        <div class="cmn-panel">
          <h3>${canSubmit ? '确认收录信息' : '解析结果预览'}</h3>
          <p>${canSubmit
            ? '这些是从页面自动解析的，抓错就直接改。'
            : '还没配置仓库，先给你看解析结果。哪项不对告诉我，我调规则。'}</p>
          <label>标题</label><input id="cmn-t" type="text"${canSubmit ? '' : ' readonly'}>
          <label>文件名</label><input id="cmn-f" type="text"${canSubmit ? '' : ' readonly'}>
          <label>难度</label>
          <div class="cmn-diffs" id="cmn-d"></div>
          <p class="cmn-hint" id="cmn-dh"></p>
          <div class="cmn-preview" id="cmn-p"></div>
          <div class="cmn-actions">
            <button id="cmn-no">关闭</button>
            <button id="cmn-yes" data-primary>${canSubmit ? '提交到仓库' : '去配置'}</button>
          </div>
        </div>`;
      document.body.appendChild(mask);

      const tIn = mask.querySelector('#cmn-t');
      const fIn = mask.querySelector('#cmn-f');
      const dBox = mask.querySelector('#cmn-d');
      tIn.value = p.title;
      fIn.value = fileName;

      DIFF_OPTS.forEach(([val, cn]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = cn;
        b.dataset.val = val;
        b.setAttribute('aria-pressed', picked === val ? 'true' : 'false');
        b.onclick = () => {
          picked = val;
          Array.prototype.forEach.call(dBox.children, (x) => {
            x.setAttribute('aria-pressed', x.dataset.val === val ? 'true' : 'false');
          });
        };
        dBox.appendChild(b);
      });

      mask.querySelector('#cmn-dh').textContent = p.difficulty === 'unknown'
        ? '页面抓不到难度，按你的选择记录'
        : (info.badgeDiff ? '已从难度徽章解析：' + p.difficulty : '已从页面文本解析：' + p.difficulty);

      mask.querySelector('#cmn-p').textContent = [
        `题号：${p.problemId || '未识别'}`,
        `难度：${p.difficulty}${info.badgeDiff
          ? '（来自徽章 class：' + info.badgeDiff + '）'
          : (info.diffHits.length ? '（命中词：' + info.diffHits.join('、') + '）' : '（页面未渲染难度）')}`,
        `标签：${p.tags.join('、') || '未抓到'}（页面上匹配到 ${info.tagCount} 个候选元素）`,
        `链接：${p.link}`,
        `标签页标题原文：${info.titleRaw}`,
      ].join('\n');

      const done = (v) => { mask.remove(); resolve(v); };
      mask.querySelector('#cmn-no').onclick = () => done(null);
      mask.onclick = (e) => { if (e.target === mask) done(null); };
      mask.querySelector('#cmn-yes').onclick = () => {
        if (!canSubmit) { done({ needConfig: true }); return; }
        GM_setValue(LAST_DIFF_KEY, picked);
        done({
          title: tIn.value.trim() || p.title,
          fileName: fIn.value.trim() || fileName,
          difficulty: picked,
        });
      };
    });
  }

  // ── 主流程 ───────────────────────────────────────────────────
  async function capture() {
    const cfg = readCfg();
    const btn = document.querySelector('.cmn-btn');
    if (btn) btn.dataset.busy = '1';

    try {
      const p = parseProblem();
      if (!p.problemId) {
        throw new Error('没能从网址里识别题号，确认你打开的是题目页');
      }

      const ready = cfgReady(cfg);
      let fileName = buildFileName(p);

      // 直连模式不弹框，难度沿用上次选择（learning 页抓不到，默认 unknown）
      if (cfg.direct && p.difficulty === 'unknown') {
        p.difficulty = GM_getValue(LAST_DIFF_KEY, 'unknown');
      }

      // 未配置时也先给预览，不让"必须先填 Token"挡住解析验证
      if (!ready || !cfg.direct) {
        const input = await confirmBox(p, fileName, ready);
        if (!input) return;                        // 用户关闭
        if (input.needConfig) { openSettings(cfg); return; }
        p.title = input.title;
        fileName = input.fileName;
        if (input.difficulty) p.difficulty = input.difficulty;
        if (!fileName.endsWith('.md')) fileName += '.md';
      }

      if (!ready) return;

      const path = `${cfg.dir}/${fileName}`;

      if (await fileExists(cfg, path)) {
        toast(`仓库里已经有这个文件，没有覆盖：\n${path}`, 'err');
        return;
      }

      const md = buildMarkdown(p);
      const res = await commitFile(
        cfg, path, md,
        `docs(problems): 收录 lanqiao-${p.problemId} ${p.title}`
      );

      const url = res && res.content && res.content.html_url;
      toast(`已收录：${path}` + (url ? `\n${url}` : ''), 'ok');
    } catch (err) {
      toast(String(err && err.message ? err.message : err), 'err');
    } finally {
      if (btn) btn.dataset.busy = '0';
    }
  }

  // ── 注入入口 ─────────────────────────────────────────────────
  function mount() {
    try {
      mountInner();
    } catch (err) {
      console.warn('[错题收录] 注入失败，已跳过，不影响页面：', err);
    }
  }

  function mountInner() {
    if (document.querySelector('.cmn-btn')) return;

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    const btn = document.createElement('button');
    btn.className = 'cmn-btn';
    btn.type = 'button';
    btn.textContent = '收录错题';
    btn.title = '快捷键 Alt+S';
    btn.onclick = capture;
    document.body.appendChild(btn);

    // Alt+S 触发；若光标在输入框里则不拦截，避免影响正常打字
    window.addEventListener('keydown', (e) => {
      // ESC 兜底：任何时候都能关掉可能的残留浮层
      if (e.key === 'Escape') {
        const m = document.querySelector('.cmn-mask');
        if (m) m.remove();
        return;
      }
      if (!e.altKey || e.key.toLowerCase() !== 's') return;
      const tag = (e.target && e.target.tagName) || '';
      if (/^(INPUT|TEXTAREA)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
      e.preventDefault();
      capture();
    });

    // 不在页面加载时自动弹任何浮层：
    // 曾因此导致配置读不到时，全屏遮罩盖住页面，表现为「白屏且点不动」。
    // 需要配置时由用户点击按钮触发，绝不主动遮挡宿主页面。
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
