/* 错题复盘 · 页面逻辑
   数据来源：同目录下的 index.json（由 scripts/generate_index.py 生成）
   无依赖、无网络请求（除了读本地这个 json） */

(function () {
  'use strict';

  var state = {
    all: [],
    q: '',
    platform: '',
    tag: '',
    onlyDue: false,
    onlyPending: false,
    selected: new Set()
  };

  var $ = function (id) { return document.getElementById(id); };

  /* ── 工具 ───────────────────────────── */

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function isDue(r) {
    return !!r.next_review && r.next_review <= todayStr();
  }

  function isPending(r) {
    return r.mistake_type === 'pending' || !r.has_note;
  }

  function dots(n) {
    n = Math.max(0, Math.min(3, n || 0));
    return '●'.repeat(n) + '○'.repeat(3 - n);
  }

  /* 在 GitHub Pages 上自动推断仓库地址；本地预览时返回空，隐藏复盘链接 */
  function repoBase() {
    var host = location.hostname;
    if (host.slice(-10) !== '.github.io') return '';   // 注意前面那个点
    var user = host.split('.')[0];
    var repo = location.pathname.split('/').filter(Boolean)[0] || '';
    // 根路径意味着这是 user.github.io 主页仓库，只有用户名、没有仓库名
    return repo
      ? 'https://github.com/' + user + '/' + repo
      : 'https://github.com/' + user;
  }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /* ── 渲染：统计 ─────────────────────── */

  function renderStats() {
    var box = $('stats');
    box.textContent = '';

    var total = state.all.length;
    var due = state.all.filter(isDue).length;
    var pending = state.all.filter(isPending).length;

    var items = [
      { label: '收录', value: total },
      { label: '该复习', value: due, cls: due > 0 ? 'is-due' : '' },
      { label: '待补错因', value: pending }
    ];

    items.forEach(function (it) {
      var s = make('span', 'stat' + (it.cls ? ' ' + it.cls : ''));
      s.appendChild(document.createTextNode(it.label + ' '));
      s.appendChild(make('b', '', it.value));
      box.appendChild(s);
    });
  }

  /* ── 渲染：筛选按钮 ─────────────────── */

  function countBy(records, key) {
    var map = {};
    records.forEach(function (r) {
      var v = r[key];
      if (!v) return;
      map[v] = (map[v] || 0) + 1;
    });
    return map;
  }

  function renderPlatforms() {
    var box = $('platform-filter');
    box.textContent = '';

    var counts = countBy(state.all, 'platform_cn');
    var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });

    var all = make('button', 'chip', '全部');
    all.type = 'button';
    all.setAttribute('aria-pressed', state.platform === '' ? 'true' : 'false');
    all.onclick = function () { state.platform = ''; renderPlatforms(); renderList(); };
    box.appendChild(all);

    names.forEach(function (name) {
      var b = make('button', 'chip', name);
      b.type = 'button';
      b.setAttribute('aria-pressed', state.platform === name ? 'true' : 'false');
      b.appendChild(make('span', 'n', counts[name]));
      b.onclick = function () {
        state.platform = state.platform === name ? '' : name;
        renderPlatforms();
        renderList();
      };
      box.appendChild(b);
    });
  }

  function renderTags() {
    var box = $('tag-filter');
    box.textContent = '';

    var counts = {};
    state.all.forEach(function (r) {
      (r.tags || []).forEach(function (t) {
        counts[t] = (counts[t] || 0) + 1;
      });
    });

    var names = Object.keys(counts).sort(function (a, b) {
      if (counts[b] !== counts[a]) return counts[b] - counts[a];
      return a.localeCompare(b, 'zh');
    }).slice(0, 12);

    if (!names.length) { $('tag-row').hidden = true; return; }

    names.forEach(function (name) {
      var b = make('button', 'chip', name);
      b.type = 'button';
      b.setAttribute('aria-pressed', state.tag === name ? 'true' : 'false');
      b.appendChild(make('span', 'n', counts[name]));
      b.onclick = function () {
        state.tag = state.tag === name ? '' : name;
        renderTags();
        renderList();
      };
      box.appendChild(b);
    });
  }

  /* ── 删除：密码保管库 + 批量 ─────────── */

  /* 本机只存密文 { v, salt, iv, ct }；明文 token 只活在内存变量里，刷新即清空。
     绝不明文落盘 —— Pages 是公开站点，localStorage 里的明文等于公开。 */
  var VAULT_KEY = 'cmn_vault';
  var unlocked = '';

  function apiBase() {
    var base = repoBase();
    var m = base && base.match(/github\.com\/([^\/]+)\/([^\/]+)/);
    return m ? 'https://api.github.com/repos/' + m[1] + '/' + m[2] : '';
  }

  /* base64 <-> Uint8Array，用于存取密文 */
  function b64(buf) {
    var bytes = new Uint8Array(buf), str = '';
    for (var i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return btoa(str);
  }
  function unb64(text) {
    var bin = atob(text), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* PBKDF2 迭代 31 万次把密码派生为 AES-GCM 密钥，拉高离线暴力破解成本 */
  function deriveKey(password, salt) {
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (baseKey) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: 310000, hash: 'SHA-256' },
          baseKey,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      });
  }

  function sealToken(token, password) {
    var salt = crypto.getRandomValues(new Uint8Array(16));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return deriveKey(password, salt).then(function (key) {
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key,
        new TextEncoder().encode(token));
    }).then(function (ct) {
      return { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
    });
  }

  /* 密码错时 AES-GCM 的解密会直接失败，不是字符串比对 —— 无法绕过 */
  function openVault(vault, password) {
    return deriveKey(password, unb64(vault.salt)).then(function (key) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv) }, key, unb64(vault.ct));
    }).then(function (pt) {
      return new TextDecoder().decode(pt);
    });
  }

  function loadVault() {
    try { return JSON.parse(localStorage.getItem(VAULT_KEY) || 'null'); }
    catch (e) { return null; }
  }
  function saveVault(v) { localStorage.setItem(VAULT_KEY, JSON.stringify(v)); }

  /* 密码对话框：setup = 首次填 token 并设密码，unlock = 只输密码 */
  function vaultDialog(mode) {
    return new Promise(function (resolve) {
      var isSetup = mode === 'setup';
      var mask = document.createElement('div');
      mask.className = 'modal-mask';
      mask.innerHTML =
        '<div class="modal">' +
          '<h3>' + (isSetup ? '首次设置删除密码' : '输入密码') + '</h3>' +
          '<p>' + (isSetup
            ? '密码只用于在本机加密保存 Token，不上传。忘记密码只能清空后重新设置。'
            : '解锁后才能删除。密码只在本机校验。') + '</p>' +
          (isSetup
            ? '<label>GitHub Token（需要 Contents 读写）</label>' +
              '<input id="v-token" type="password" placeholder="github_pat_..." autocomplete="off">'
            : '') +
          '<label>密码</label>' +
          '<input id="v-pass" type="password" placeholder="至少 6 位" autocomplete="off">' +
          (isSetup ? '<label>再输一次</label><input id="v-pass2" type="password" autocomplete="off">' : '') +
          '<p class="modal-err" id="v-err"></p>' +
          '<div class="modal-actions">' +
            '<button type="button" id="v-cancel">取消</button>' +
            '<button type="button" id="v-ok" class="primary">' +
              (isSetup ? '设置并解锁' : '解锁') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(mask);

      var err = mask.querySelector('#v-err');
      function close(val) { mask.remove(); resolve(val); }

      mask.querySelector('#v-cancel').onclick = function () { close(false); };
      mask.onclick = function (e) { if (e.target === mask) close(false); };

      mask.querySelector('#v-ok').onclick = function () {
        err.textContent = '';
        var pass = mask.querySelector('#v-pass').value;
        if (pass.length < 6) { err.textContent = '密码至少 6 位'; return; }

        if (isSetup) {
          var token = mask.querySelector('#v-token').value.trim();
          var pass2 = mask.querySelector('#v-pass2').value;
          if (!token) { err.textContent = 'Token 不能为空'; return; }
          if (pass !== pass2) { err.textContent = '两次输入的密码不一致'; return; }
          sealToken(token, pass).then(function (vault) {
            saveVault(vault);
            unlocked = token;
            close(true);
          }).catch(function (e) { err.textContent = '设置失败：' + e.message; });
        } else {
          var v = loadVault();
          if (!v) { err.textContent = '本机没有保存过密码'; return; }
          openVault(v, pass).then(function (token) {
            unlocked = token;
            close(true);
          }).catch(function () { err.textContent = '密码错误'; });
        }
      };
    });
  }

  /* force=true 用于批量删除：必须重新验证，不沿用已解锁状态 */
  function ensureUnlocked(force) {
    if (force) unlocked = '';
    if (unlocked) return Promise.resolve(unlocked);
    return vaultDialog(loadVault() ? 'unlock' : 'setup').then(function (ok) {
      return ok ? unlocked : '';
    });
  }

  function dropRecord(path) {
    state.all = state.all.filter(function (r) { return r.path !== path; });
    state.selected.delete(path);
    renderStats();
    renderPlatforms();
    renderTags();
    renderList();
  }

  /* 单个文件：先取 sha 再 DELETE，GitHub Contents API 的固定两步 */
  function deleteOne(api, token, rec) {
    var segs = rec.path.split('/').map(encodeURIComponent).join('/');
    var url = api + '/contents/' + segs;
    var headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json'
    };

    return fetch(url + '?ref=main', { headers: headers }).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          throw new Error(r.status === 401 ? 'Token 无效或已过期'
            : r.status === 403 ? 'Token 权限不足'
            : (d && d.message) || ('HTTP ' + r.status));
        });
      }
      return r.json();
    }).then(function (info) {
      return fetch(url, {
        method: 'DELETE',
        headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
        body: JSON.stringify({
          message: 'docs(problems): 删除 ' + rec.problem_id + ' ' + rec.title,
          sha: info.sha,
          branch: 'main'
        })
      });
    }).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          throw new Error((d && d.message) || ('HTTP ' + r.status));
        });
      }
    });
  }

  /* ── 编辑正文 ───────────────────────── */

  /* GitHub 返回的 content 是 base64，直接 atob 会让中文变乱码，
     必须先还原成字节再按 UTF-8 解码 */
  function b64ToUtf8(b64) {
    var bin = atob(String(b64).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function utf8ToB64(text) {
    var bytes = new TextEncoder().encode(text), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  /* ── 表单式编辑 ─────────────────────── */

  function fmGet(fm, key) {
    var m = fm.match(new RegExp('^' + key + ':\\s*(.*)$', 'm'));
    return m ? m[1].trim() : '';
  }

  function fmSet(fm, key, value) {
    var re = new RegExp('^(' + key + ':\\s*).*$', 'm');
    return re.test(fm) ? fm.replace(re, '$1' + value) : (fm + '\n' + key + ': ' + value);
  }

  /* 把文档拆成：front matter / 开头（标题与一句话）/ 各 ## 小节。
     只改小节内容与几个字段值，其余字节原样保留，避免整篇格式漂移。 */
  function parseDoc(text) {
    /* 统一成 LF：仓库的 .gitattributes 要求 LF，但 GitHub API 提交
       不会走本地 git 的换行符规范化，所以必须在这里统一 */
    text = String(text).replace(/\r\n?/g, '\n');

    var m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    var fm = m ? m[1] : '';
    var rest = m ? text.slice(m[0].length) : text;

    var idx = rest.search(/^## /m);
    var head = idx >= 0 ? rest.slice(0, idx) : rest;
    var bodyPart = idx >= 0 ? rest.slice(idx) : '';

    var sections = [];
    if (bodyPart) {
      bodyPart.split(/\n(?=## )/).forEach(function (chunk) {
        var mm = chunk.match(/^## (.+?)\r?\n([\s\S]*)$/);
        if (!mm) return;
        sections.push({
          name: mm[1].trim(),
          content: mm[2].replace(/^\n/, '').replace(/\n+$/, '')
        });
      });
    }
    return { fm: fm, head: head, sections: sections };
  }

  function buildDoc(doc) {
    var out = '---\n' + doc.fm + '\n---\n' + doc.head;
    doc.sections.forEach(function (sec) {
      out += '## ' + sec.name + '\n\n' + sec.content + '\n\n';
    });
    return out.replace(/\n+$/, '\n');
  }

  function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  var TYPE_OPTS = [
    ['wrong-approach', '思路错'],
    ['misread', '看错题'],
    ['edge-case', '边界漏'],
    ['complexity', '复杂度超限'],
    ['implementation-bug', '实现 bug'],
    ['knowledge-gap', '知识点空白'],
    ['template-mistake', '模板记错'],
    ['strategy', '策略失误'],
    ['pending', '待归类'],
    ['other', '其他']
  ];
  var MASTERY_OPTS = [['0', '0 完全不会'], ['1', '1 看题解能做'], ['2', '2 独立但慢'], ['3', '3 能讲清']];

  function showEditor(rec, token, url, info) {
    var original = b64ToUtf8(info.content);
    var doc = parseDoc(original);

    var typeVal = fmGet(doc.fm, 'mistake_type').replace(/^["']|["']$/g, '') || 'pending';
    var masteryVal = fmGet(doc.fm, 'mastery').replace(/^["']|["']$/g, '') || '0';
    var tagsVal = fmGet(doc.fm, 'tags').replace(/^\[|\]$/g, '').split(',')
      .map(function (t) { return t.trim(); }).filter(Boolean);

    var mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML =
      '<div class="form-modal">' +
        '<div class="form-head">' +
          '<h3>' + escapeHtml(rec.problem_id) + ' · ' + escapeHtml(rec.title) + '</h3>' +
          '<span>填完保存，约 1 分钟生效</span>' +
        '</div>' +
        '<div class="form-body">' +
          '<div class="field-row">' +
            '<div class="field"><label>错因类型</label><select id="f-type"></select></div>' +
            '<div class="field"><label>掌握度</label><select id="f-mastery"></select></div>' +
          '</div>' +
          '<div class="field"><label>标签（逗号分隔，可留空）</label>' +
            '<input id="f-tags" type="text" placeholder="分块, 数据结构"></div>' +
          '<div id="f-sections"></div>' +
        '</div>' +
        '<div class="form-foot">' +
          '<span class="editor-status"></span>' +
          '<button type="button" id="f-cancel">取消</button>' +
          '<button type="button" id="f-save" class="primary">保存</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    var typeSel = mask.querySelector('#f-type');
    TYPE_OPTS.forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt[0]; o.textContent = opt[1];
      if (opt[0] === typeVal) o.selected = true;
      typeSel.appendChild(o);
    });

    var masSel = mask.querySelector('#f-mastery');
    MASTERY_OPTS.forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt[0]; o.textContent = opt[1];
      if (opt[0] === masteryVal) o.selected = true;
      masSel.appendChild(o);
    });

    mask.querySelector('#f-tags').value = tagsVal.join(', ');

    var box = mask.querySelector('#f-sections');
    var areas = [];
    doc.sections.forEach(function (sec, i) {
      var wrap = document.createElement('div');
      wrap.className = 'field';
      var label = document.createElement('label');
      label.textContent = sec.name;
      var ta = document.createElement('textarea');
      ta.rows = Math.min(14, Math.max(3, sec.content.split('\n').length + 1));
      ta.value = sec.content;
      wrap.appendChild(label);
      wrap.appendChild(ta);
      box.appendChild(wrap);
      areas.push(ta);
    });

    var status = mask.querySelector('.editor-status');
    var dirty = false;
    mask.addEventListener('input', function () { dirty = true; status.textContent = '未保存'; });

    function close() { mask.remove(); }
    mask.querySelector('#f-cancel').onclick = function () {
      if (dirty && !window.confirm('有未保存的修改，确定关闭？')) return;
      close();
    };

    mask.querySelector('#f-save').onclick = function () {
      doc.sections.forEach(function (sec, i) {
        sec.content = areas[i].value.replace(/\n+$/, '');
      });

      doc.fm = fmSet(doc.fm, 'mistake_type', typeSel.value);
      doc.fm = fmSet(doc.fm, 'mastery', masSel.value);

      var tags = mask.querySelector('#f-tags').value.split(',')
        .map(function (t) { return t.trim(); }).filter(Boolean);
      doc.fm = fmSet(doc.fm, 'tags', tags.length ? '[' + tags.join(', ') + ']' : '[]');

      var next = buildDoc(doc);
      if (next === original) { status.textContent = '没有改动'; return; }

      status.textContent = '保存中…';
      fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          message: 'docs(problems): 更新 ' + rec.problem_id + ' ' + rec.title,
          content: utf8ToB64(next),
          sha: info.sha,
          branch: 'main'
        })
      }).then(function (r) {
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            throw new Error(r.status === 409
              ? '文件已被其他地方修改，请关闭后重新打开'
              : (d && d.message) || ('HTTP ' + r.status));
          });
        }
        original = next;
        dirty = false;
        status.textContent = '已保存，索引约 1 分钟后更新';
        setTimeout(close, 1000);
      }).catch(function (e) {
        status.textContent = '保存失败：' + (e && e.message ? e.message : e);
      });
    };

    mask.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        mask.querySelector('#f-save').click();
      }
    });
  }

  function editProblem(rec) {
    var api = apiBase();
    if (!api) { window.alert('本地预览不支持编辑，请在线上页面操作。'); return; }

    ensureUnlocked(false).then(function (token) {
      if (!token) return;
      var segs = rec.path.split('/').map(encodeURIComponent).join('/');
      var url = api + '/contents/' + segs;

      return fetch(url + '?ref=main', {
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json'
        }
      }).then(function (r) {
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            throw new Error(r.status === 401 ? 'Token 无效或已过期'
              : r.status === 403 ? 'Token 权限不足'
              : (d && d.message) || ('HTTP ' + r.status));
          });
        }
        return r.json();
      }).then(function (info) {
        showEditor(rec, token, url, info);
      });
    }).catch(function (e) {
      window.alert('打开失败：' + (e && e.message ? e.message : e));
    });
  }

  function deleteProblem(rec) {
    var api = apiBase();
    if (!api) { window.alert('本地预览不支持删除，请在线上页面操作。'); return; }

    ensureUnlocked(false).then(function (token) {
      if (!token) return;
      if (!window.confirm('确定删除「' + rec.problem_id + ' ' + rec.title + '」？\n\n' +
        '删除后索引约 1 分钟内更新；文件历史在 GitHub 仍可找回。')) return;
      return deleteOne(api, token, rec).then(function () {
        dropRecord(rec.path);
        updateBulk();
        window.alert('已删除。索引约 1 分钟内自动更新。');
      });
    }).catch(function (e) {
      window.alert('删除失败：' + (e && e.message ? e.message : e));
    });
  }

  function deleteSelected() {
    var api = apiBase();
    if (!api) return;
    var recs = state.all.filter(function (r) { return state.selected.has(r.path); });
    if (!recs.length) return;

    ensureUnlocked(true).then(function (token) {
      if (!token) return;
      if (!window.confirm('将删除 ' + recs.length + ' 个文件，无法撤销。\n\n确定继续？')) return;

      var ok = 0, fail = [];
      return recs.reduce(function (chain, rec) {
        return chain.then(function () {
          return deleteOne(api, token, rec).then(function () {
            dropRecord(rec.path);
            ok++;
          }).catch(function (e) {
            fail.push(rec.problem_id + '：' + (e && e.message ? e.message : e));
          }).then(function () {
            /* 串行 + 间隔 150ms，避免触发 GitHub 的次级速率限制 */
            return new Promise(function (r) { setTimeout(r, 150); });
          });
        });
      }, Promise.resolve()).then(function () {
        updateBulk();
        renderList();
        window.alert('删除完成：成功 ' + ok + ' 个' +
          (fail.length ? '，失败 ' + fail.length + ' 个\n\n' + fail.join('\n') : '') +
          '\n\n索引约 1 分钟内自动更新。');
      });
    }).catch(function (e) {
      window.alert('批量删除中断：' + (e && e.message ? e.message : e));
    });
  }

  function updateBulk() {
    var bar = $('bulk');
    if (!bar) return;
    var n = state.selected.size;
    bar.hidden = n === 0;
    $('bulk-count').textContent = '已选 ' + n + ' 项';
  }

  /* ── 渲染：卡片列表 ─────────────────── */

  function matched() {
    var q = state.q.trim().toLowerCase();

    return state.all.filter(function (r) {
      if (state.platform && r.platform_cn !== state.platform) return false;
      if (state.tag && (r.tags || []).indexOf(state.tag) === -1) return false;
      if (state.onlyDue && !isDue(r)) return false;
      if (state.onlyPending && !isPending(r)) return false;
      if (!q) return true;

      var hay = [r.problem_id, r.title, (r.tags || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    }).sort(function (a, b) {
      // 该复习的排前面，其次按下次复习日期，最后按题号
      var da = isDue(a) ? 0 : 1;
      var db = isDue(b) ? 0 : 1;
      if (da !== db) return da - db;
      if (a.next_review !== b.next_review) return a.next_review < b.next_review ? -1 : 1;
      return String(a.problem_id).localeCompare(String(b.problem_id));
    });
  }

  function card(r) {
    var base = repoBase();

    var wrap = make('article', 'card');

    var top = make('div', 'card-top');

    var pick = make('input');
    pick.type = 'checkbox';
    pick.className = 'pick';
    pick.checked = state.selected.has(r.path);
    pick.title = '选中后可批量删除';
    pick.onchange = function () {
      if (pick.checked) state.selected.add(r.path);
      else state.selected.delete(r.path);
      updateBulk();
    };
    top.appendChild(pick);

    top.appendChild(make('span', 'card-id', r.problem_id));

    var title = make('a', 'card-title', r.title);
    title.href = r.link;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    top.appendChild(title);

    if (r.difficulty && r.difficulty !== 'unknown') {
      top.appendChild(make('span', 'badge ' + r.difficulty, r.difficulty_cn));
    }
    wrap.appendChild(top);

    var meta = make('div', 'card-meta');

    var tagList = r.tags || [];
    tagList.forEach(function (t) {
      meta.appendChild(make('span', 'tag', t));
    });

    // 没有标签时不要单独留一个分隔点
    if (tagList.length) meta.appendChild(make('span', 'sep', '·'));
    meta.appendChild(make('span', 'dots', dots(r.mastery)));

    meta.appendChild(make('span', 'sep', '·'));

    if (isDue(r)) {
      meta.appendChild(make('span', 'due', r.next_review + ' 该复习'));
    } else {
      meta.appendChild(make('span', 'due-ok', '下次 ' + r.next_review));
    }

    if (isPending(r)) {
      meta.appendChild(make('span', 'sep', '·'));
      meta.appendChild(make('span', 'warn', '错因待补'));
    }

    if (base) {
      meta.appendChild(make('span', 'sep', '·'));
      var link = make('a', '', '看复盘');
      link.href = base + '/blob/main/' + r.path;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      meta.appendChild(link);

      // 删除：静态站没有后端，只能跳转到 GitHub 的删除确认页。
      // 不在页面里存 token —— 那等于把删除权限公开给所有访客。
      meta.appendChild(make('span', 'sep', '·'));
      var edit = make('button', 'act', '编辑');
      edit.type = 'button';
      edit.title = '在网页上直接改正文';
      edit.onclick = function () { editProblem(r); };
      meta.appendChild(edit);

      meta.appendChild(make('span', 'sep', '·'));
      var del = make('button', 'del', '删除');
      del.type = 'button';
      del.title = '直接删除（首次需输入 Token，仅存本标签页）';
      del.onclick = function () { deleteProblem(r); };
      meta.appendChild(del);
    }

    wrap.appendChild(meta);
    return wrap;
  }

  function renderList() {
    var box = $('list');
    var rows = matched();
    box.textContent = '';

    rows.forEach(function (r) { box.appendChild(card(r)); });

    $('empty').hidden = rows.length > 0;
    updateBulk();
  }

  /* ── 启动 ───────────────────────────── */

  function bindControls() {
    $('q').addEventListener('input', function (e) {
      state.q = e.target.value;
      renderList();
    });
    $('only-due').addEventListener('change', function (e) {
      state.onlyDue = e.target.checked;
      renderList();
    });
    $('only-pending').addEventListener('change', function (e) {
      state.onlyPending = e.target.checked;
      renderList();
    });

    $('bulk-all').onclick = function () {
      matched().forEach(function (r) { state.selected.add(r.path); });
      renderList();
    };
    $('bulk-clear').onclick = function () {
      state.selected.clear();
      renderList();
    };
    $('bulk-del').onclick = deleteSelected;
  }

  function boot(data) {
    state.all = data.records || [];

    renderStats();
    renderPlatforms();
    renderTags();
    bindControls();
    renderList();

    var base = repoBase();
    var repoLink = $('repo-link');
    if (base) {
      repoLink.href = base;
      repoLink.textContent = base.replace('https://github.com/', '');
    } else {
      repoLink.href = '../';
      repoLink.textContent = '本地预览';
    }

    $('generated').textContent = '索引生成于 ' + (data.generated_at || '未知') + ' · 共 ' + (data.count || 0) + ' 条';
  }

  function fail(msg) {
    var box = $('list');
    box.textContent = '';
    var p = make('p', 'empty');
    p.textContent = msg;
    box.appendChild(p);
  }

  fetch('index.json', { cache: 'no-store' })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(boot)
    .catch(function (err) {
      fail('加载 index.json 失败（' + err.message + '）。请运行 python scripts/generate_index.py 生成数据，并通过 http 服务访问本页。');
    });
})();
