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
    onlyPending: false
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

  /* ── 删除 ───────────────────────────── */

  /* Token 只放 sessionStorage：关掉标签页即失效。
     绝不放 localStorage 或写死在代码里——Pages 是公开的，
     任何人都能拿到前端的 token，那等于把删除权交给全网。 */
  var TOKEN_KEY = 'cmn_pat';

  function apiBase() {
    var base = repoBase();
    var m = base && base.match(/github\.com\/([^\/]+)\/([^\/]+)/);
    return m ? 'https://api.github.com/repos/' + m[1] + '/' + m[2] : '';
  }

  function askToken() {
    var t = window.prompt(
      '删除需要 GitHub Token（权限：Contents 读写）。\n' +
      '它只保存在当前标签页，关掉即清除，不会上传到任何地方。\n\n' +
      '不想在这里输入？取消后可以去 GitHub 网页删除。'
    );
    return t ? t.trim() : '';
  }

  function dropRecord(path) {
    state.all = state.all.filter(function (r) { return r.path !== path; });
    renderStats();
    renderPlatforms();
    renderTags();
    renderList();
  }

  function deleteProblem(rec) {
    var api = apiBase();
    if (!api) {
      window.alert('本地预览模式下不支持删除，请在线上页面操作。');
      return;
    }

    var token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (!token) {
      token = askToken();
      if (!token) return;
      sessionStorage.setItem(TOKEN_KEY, token);
    }

    if (!window.confirm('确定删除「' + rec.problem_id + ' ' + rec.title + '」？\n\n' +
      '删除后索引约 1 分钟内更新；文件历史在 GitHub 上仍可找回。')) return;

    var path = rec.path.split('/').map(encodeURIComponent).join('/');
    var url = api + '/contents/' + path;
    var headers = {
      'Authorization': 'Bearer ' + token,
      'Accept': 'application/vnd.github+json'
    };

    fetch(url + '?ref=main', { headers: headers })
      .then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; });
      })
      .then(function (res) {
        if (!res.ok) {
          throw new Error(res.status === 401 ? 'Token 无效或已过期（401）'
            : res.status === 403 ? 'Token 权限不足（403）'
            : (res.data && res.data.message) || ('HTTP ' + res.status));
        }
        return fetch(url, {
          method: 'DELETE',
          headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
          body: JSON.stringify({
            message: 'docs(problems): 删除 ' + rec.problem_id + ' ' + rec.title,
            sha: res.data.sha,
            branch: 'main'
          })
        });
      })
      .then(function (r) {
        if (!r.ok) {
          return r.json().then(function (d) {
            throw new Error((d && d.message) || ('HTTP ' + r.status));
          });
        }
        dropRecord(rec.path);
        window.alert('已删除。索引会在 1 分钟内自动更新，刷新页面即可看到。');
      })
      .catch(function (err) {
        var msg = String(err && err.message ? err.message : err);
        if (msg.indexOf('401') !== -1) sessionStorage.removeItem(TOKEN_KEY);
        window.alert('删除失败：' + msg);
      });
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
