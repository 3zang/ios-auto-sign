(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function tr(s) { return window.IASI18N ? window.IASI18N.t(s) : s; }
  function fmtTime(t) {
    if (!t) return '-';
    try {
      var locale = window.IASI18N && window.IASI18N.lang === 'en' ? 'en-US' : 'zh-CN';
      return new Date(t).toLocaleString(locale);
    } catch (e) { return String(t); }
  }
  // Localized, fixed-format timestamp: yyyy-MM-dd HH:mm:ss in the viewer's
  // timezone. Used for update / signing times so the format is stable across
  // locales instead of toLocaleString's variable layout.
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDateTime(t) {
    if (!t) return '-';
    try {
      var d = new Date(t);
      if (isNaN(d.getTime())) return String(t);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    } catch (e) { return String(t); }
  }
  function fmtSize(n) { return n ? (n / 1048576).toFixed(1) + ' MB' : '-'; }
  // Zero timestamps (old accounts that predate activity tracking) serialise as
  // 0001-01-01; show a dash instead of that date.
  function fmtUserTime(t) {
    if (!t || String(t).indexOf('0001-01-01') === 0) return '-';
    return fmtDateTime(t);
  }

  // Human-readable server uptime. Built from the boot-time snapshot plus
  // elapsed wall time so it ticks up live without re-fetching the API.
  // Uses explicit locale units instead of i18n partial replacement, so short
  // words like "天" / "小时" can never corrupt other UI strings.
  var uptimeBase = 0, uptimeAnchor = 0;
  function formatUptime(seconds) {
    seconds = Math.max(0, Math.floor(seconds || 0));
    var d = Math.floor(seconds / 86400);
    var h = Math.floor((seconds % 86400) / 3600);
    var m = Math.floor((seconds % 3600) / 60);
    var s = seconds % 60;
    var en = window.IASI18N && window.IASI18N.lang === 'en';
    if (en) {
      if (d) return d + 'd ' + h + 'h ' + m + 'm';
      if (h) return h + 'h ' + m + 'm ' + s + 's';
      return m + 'm ' + s + 's';
    }
    if (d) return d + ' 天 ' + h + ' 小时 ' + m + ' 分钟';
    if (h) return h + ' 小时 ' + m + ' 分钟';
    return m + ' 分钟 ' + s + ' 秒';
  }
  function currentUptime() {
    return uptimeBase + (Date.now() - uptimeAnchor) / 1000;
  }

  // Per-app version update detail: the latest version's changelog, truncated
  // The card only shows a "更多" button; clicking it opens a floating popup
  // (appended to <body>, so it is never clipped by the card's overflow:hidden
  // and never expands the card) with the full changelog. No inline preview.
  function updateDetailHTML(latest) {
    if (!latest || !latest.localized_description) return '';
    var full = String(latest.localized_description);
    return '<div class="app-update">' +
      '<button class="more-btn" type="button" data-i18n-skip data-full="' + esc(full) + '" aria-expanded="false">' + tr('更多') + '</button>' +
    '</div>';
  }

  async function api(path, opts) {
    var res = await fetch(path, opts || {});
    var ct = res.headers.get('content-type') || '';
    var data = ct.indexOf('json') >= 0 ? await res.json() : await res.text();
    if (!res.ok) {
      var err = new Error((data && data.error) || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }
  function json(method, body) {
    return { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) };
  }
  var toastTimer;
  function toast(msg, bad) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (bad ? ' error' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 4200);
  }
  function fail(e) {
    // A guest hitting an authenticated action is not an error to just toast:
    // offer the sign-in dialog so they can continue the same flow.
    if (e && e.status === 401) {
      toast(tr('请先登录后再执行此操作'), true);
      openAuth('login');
      return;
    }
    toast(e.message || String(e), true);
  }

  // Click-to-open popup for the "更多" button: the full changelog is shown in
  // a themed popup appended to <body>, so it is never clipped by the card's
  // overflow:hidden and never expands the card. No native title/hover tooltip.
  var updateTipEl = null, updateTipBtn = null;
  function hideUpdateTip() {
    if (updateTipEl) { updateTipEl.remove(); updateTipEl = null; }
    if (updateTipBtn) {
      updateTipBtn.textContent = tr('更多');
      updateTipBtn.setAttribute('aria-expanded', 'false');
      updateTipBtn.classList.remove('active');
      updateTipBtn = null;
    }
  }
  function showUpdateTip(btn) {
    // Clicking the same button again closes the popup.
    if (updateTipBtn === btn) { hideUpdateTip(); return; }
    hideUpdateTip();
    var text = btn.getAttribute('data-full');
    if (!text) return;
    var tip = document.createElement('div');
    tip.className = 'update-pop';
    tip.setAttribute('data-i18n-skip', ''); // keep the changelog verbatim in EN mode
    var title = document.createElement('div');
    title.className = 'update-pop-title';
    title.textContent = tr('更新详情');
    var body = document.createElement('div');
    body.className = 'update-pop-body';
    body.textContent = text;
    tip.appendChild(title);
    tip.appendChild(body);
    document.body.appendChild(tip);
    // Document coordinates (the popup is absolutely positioned on <body>),
    // so a long changelog can be read by scrolling the page instead of an
    // inner scrollbar. Horizontal position is clamped to the viewport.
    var r = btn.getBoundingClientRect();
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var vx = window.scrollX || window.pageXOffset || 0;
    var vy = window.scrollY || window.pageYOffset || 0;
    var left = r.left + vx + r.width / 2 - tw / 2;
    if (left < vx + 8) left = vx + 8;
    if (left + tw > vx + window.innerWidth - 8) left = Math.max(vx + 8, vx + window.innerWidth - tw - 8);
    var top = r.top + vy - th - 8;
    if (top < vy + 8) top = r.bottom + vy + 8;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    updateTipEl = tip;
    updateTipBtn = btn;
    btn.textContent = tr('收起');
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('active');
  }
  function bindUpdateTips() {
    $$('#panel-apps .more-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        showUpdateTip(btn);
      });
    });
  }
  // Close on outside click, Escape or resize. The popup uses document
  // coordinates, so scrolling keeps it next to its button and must not close
  // it (long changelogs are read by scrolling the page).
  document.addEventListener('click', function (e) {
    if (!updateTipEl) return;
    if (updateTipEl.contains(e.target)) return;
    if (updateTipBtn && updateTipBtn.contains(e.target)) return;
    hideUpdateTip();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hideUpdateTip();
  });
  window.addEventListener('resize', hideUpdateTip);

  var me = null, pub = {};
  var authSetMode = function () {}; // set by bindAuth(), used by openAuth()
  var loaders = {};
  var appFilter = 'all';
  var appSort = 'time';
  var appPage = 1;
  var appPageSize = 12;
  var lastApps = [], lastIcons = [], lastCerts = [];
  var jobArtifacts = [];
  var currentJobs = [];
  var artPage = 1;
  var artPageSize = 10;
  var installPage = 1;
  var installPageSize = 12;
  var installList = [];

  function applySiteTitle(title) {
    var t = String(title || '').trim() || 'iOS 自动签名';
    // tr() translates the default brand name but leaves a custom (user-owned)
    // title untouched, since it is data rather than UI copy.
    var shown = tr(t);
    var el = $('#site-title');
    if (el) el.textContent = shown;
    var authTitle = $('#authDialog h1');
    if (authTitle) authTitle.textContent = shown;
    document.title = tr(t + ' · 控制台');
  }

  // One form, two fields: a segmented control switches between login and
  // registration. The form lives in a dialog opened from the top bar, so a
  // guest can browse the console before deciding to sign in.
  function bindAuth() {
    var mode = 'login';
    var form = $('#auth-form');
    var dlg = $('#authDialog');
    var segs = $$('.auth-seg button');
    function setMode(next) {
      mode = next === 'register' ? 'register' : 'login';
      segs.forEach(function (b) { b.classList.toggle('active', b.dataset.mode === mode); });
      $('#auth-submit').textContent = mode === 'login' ? '登录' : '注册';
      $('#auth-hint').textContent = mode === 'login'
        ? '请输入账号密码以继续。'
        : '首个注册的账号将成为管理员，密码至少 8 位。';
      form.password.setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    }
    authSetMode = setMode;
    segs.forEach(function (b) { b.onclick = function () { setMode(b.dataset.mode); }; });
    setMode('login');
    function closeAuth() {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    }
    $('#authClose').onclick = closeAuth;
    dlg.addEventListener('click', function (e) { if (e.target === dlg) closeAuth(); });
    form.onsubmit = async function (e) {
      e.preventDefault();
      var btn = $('#auth-submit');
      btn.disabled = true;
      try {
        await api('/api/auth/' + mode, json('POST', {
          username: form.username.value, password: form.password.value
        }));
        // Reload so every loader re-runs with the new account scope.
        location.reload();
      } catch (err) {
        fail(err);
        btn.disabled = false;
      }
    };
  }

  function openAuth(mode) {
    var dlg = $('#authDialog');
    if (!dlg) return;
    authSetMode(mode);
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); }
    else dlg.setAttribute('open', '');
  }

  async function switchTab(name) {
    try { sessionStorage.setItem('ias-active-tab', name); } catch (e) { /* storage may be unavailable */ }
    $$('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === name); });
    $$('.panel').forEach(function (p) { p.hidden = p.id !== 'panel-' + name; });
    stopLogPolling();
    try { await loaders[name](); } catch (e) { fail(e); }
  }

  // ---------- overview ----------
  loaders.overview = async function () {
    // Signed-in users keep their own scoped stats. Guests use the aggregate
    // summary endpoint: it exposes counts only, never per-user job records.
    var r = me
      ? await Promise.all([api('/api/sources'), api('/api/apps'), api('/api/jobs'), api('/api/artifacts')])
      : await Promise.all([api('/api/sources'), api('/api/apps'), api('/api/public/summary')]);
    var sources = r[0], apps = r[1];
    var ok, bad, artCount, enabledSources, configuredApps;
    if (me) {
      var jobs = r[2], arts = r[3];
      ok = jobs.filter(function (j) { return j.status === 'succeeded'; }).length;
      bad = jobs.filter(function (j) { return j.status === 'failed'; }).length;
      artCount = arts.length;
      enabledSources = sources.filter(function (s) { return s.enabled; }).length;
      configuredApps = apps.filter(function (x) { return !!x.config; }).length;
    } else {
      var sum = r[2];
      ok = sum.succeeded_jobs;
      bad = sum.failed_jobs;
      artCount = sum.artifacts;
      enabledSources = sum.enabled_sources;
      configuredApps = sum.configured_apps;
    }
    var features = ['订阅源自动轮询', '自定义名称与图标', '证书加密存储', 'Bark 更新提醒', '二维码扫码安装', '版本自动保留'];
    $('#panel-overview').innerHTML =
      '<section class="hero">' +
        '<div class="hero-copy">' +
          '<p class="eyebrow"><span class="eyebrow-dot"></span> AUTO SIGNING · OTA DISTRIBUTION</p>' +
          '<h1>让每一次更新，<br><span>自动签好名。</span></h1>' +
          '<p class="hero-lead">订阅软件源一有新版本，平台就按你设定的名称、图标与证书自动重签名，发布安装包并推送提醒。从同步到安装，全程无需手动操作。</p>' +
          '<div class="hero-actions">' +
            '<button class="button button-primary" type="button" data-hero-tab="apps">配置应用</button>' +
            '<button class="button button-quiet" type="button" data-hero-tab="install">查看可安装应用</button>' +
          '</div>' +
          '<div class="feature-list">' + features.map(function (f) {
            return '<span>' + esc(f) + '</span>';
          }).join('') + '</div>' +
        '</div>' +
        '<div class="hero-panel" aria-label="服务概览">' +
          '<div class="panel-topline"><span class="panel-dot"></span><span>服务概览</span><b class="panel-live">运行中</b></div>' +
          '<div class="hero-stats">' +
            '<div><span>订阅源（启用 / 全部）</span><b>' + enabledSources + ' / ' + sources.length + '</b></div>' +
            '<div><span>应用（已配置 / 全部）</span><b>' + configuredApps + ' / ' + apps.length + '</b></div>' +
            '<div><span>签名成功 / 失败</span><b>' + ok + ' / ' + bad + '</b></div>' +
            '<div><span>已发布产物</span><b>' + artCount + '</b></div>' +
            '<div class="stat-uptime"><span>' + tr('服务器已运行时长') + '</span><b id="uptime-value">' + esc(formatUptime(currentUptime())) + '</b></div>' +
          '</div>' +
          '<div class="server-card">' +
            '<span class="server-icon" aria-hidden="true">↓</span>' +
            '<div><span class="server-label">安装地址</span>' +
              '<a class="server-value server-link mono" href="' + esc(pub.public_base_url) + '/install" target="_blank" rel="noopener" title="' + tr('点击打开安装页') + '">' +
                esc(pub.public_base_url) + '/install</a></div>' +
          '</div>' +
          '<p class="panel-note">plist 生成模式 <b>' + esc(pub.plist_mode) + '</b> · 每应用保留最近 ' +
            pub.keep_versions + ' 个版本 · 每 ' + pub.poll_minutes + ' 分钟轮询一次。</p>' +
        '</div>' +
      '</section>' +
      '<div class="stack">' +
        '<div class="hint">签名程序：<span class="mono">' + esc(pub.zsign_path) +
          '</span> &nbsp;·&nbsp; 默认源：<span class="mono">' + esc(pub.default_source) + '</span></div>' +
        '<div class="muted">流程：订阅源刷新 → 勾选应用并保存配置 → 上传 p12 / 密码 / mobileprovision → 自动签名 → 安装页出现可安装版本。检测到新版本时会按应用推送 Bark 通知，签名任务记录仅保留最近 5 条。</div>' +
      '</div>';
    $$('#panel-overview button[data-hero-tab]').forEach(function (b) {
      b.onclick = function () { switchTab(b.dataset.heroTab); };
    });
  };

  // ---------- sources ----------
  var sourcesCache = [];
  loaders.sources = async function () {
    renderSources(await api('/api/sources'));
  };

  // Predicts the next automatic poll time for a source, mirroring pollLoop's
  // rule: a source is checked when (now - last_checked) >= interval_minutes.
  // Disabled sources are never scheduled; a source that has never been checked
  // is waiting for its first run.
  function nextCheckText(s) {
    if (!s.enabled) return '—';
    if (!s.last_checked_at) return tr('待首次检查');
    var last = new Date(s.last_checked_at);
    if (isNaN(last.getTime())) return '—';
    // Honour this user's own interval; fall back to the source default.
    var interval = s.my_interval || s.interval_minutes || pub.poll_minutes || 30;
    var next = new Date(last.getTime() + interval * 60000);
    return fmtDateTime(next);
  }

  function renderSources(list) {
    sourcesCache = list;
    var rows = list.map(function (s) {
      var myInterval = s.my_interval || 0;
      var effective = myInterval || s.default_interval || s.interval_minutes || pub.poll_minutes || 30;
      var flag = myInterval ? '<span class="interval-flag mine">' + tr('我的') + '</span>' : '<span class="interval-flag def">' + tr('默认') + '</span>';
      var canRename = !!me && (me.role === 'admin' || (s.owner_id && s.owner_id === me.id));
      var nameCell = canRename
        ? '<button type="button" class="source-name source-name-edit" data-action="rename-source" data-id="' + esc(s.id) + '" title="' + tr('点击修改名称') + '"><b>' + esc(s.name) + '</b></button>'
        : '<b>' + esc(s.name) + '</b>';
      return '<tr><td data-i18n-skip>' + nameCell + '</td>' +
        '<td class="mono source-url" title="' + esc(s.url) + '">' + esc(s.url) + '</td>' +
        '<td class="status-cell">' + (s.enabled ? '<span class="tag ok">启用</span>' : '<span class="tag">停用</span>') + '</td>' +
        '<td><div class="stepper" data-id="' + esc(s.id) + '" data-value="' + effective + '">' +
          '<button type="button" class="step-btn" data-step="-1" title="减少" aria-label="减少间隔">−</button>' +
          '<span class="step-val">' + effective + '</span>' +
          '<button type="button" class="step-btn" data-step="1" title="增加" aria-label="增加间隔">+</button>' +
          '<span class="step-unit">' + tr('分钟') + '</span>' +
          ' <button type="button" class="interval-reset" data-id="' + esc(s.id) + '" title="' + tr('恢复为软件源默认间隔') + '">' + flag + '</button>' +
        '</div></td>' +
        '<td>' + esc(fmtTime(s.last_checked_at)) + '</td>' +
        '<td class="mono">' + nextCheckText(s) + '</td>' +
        '<td>' + (s.last_error ? '<span class="tag err">' + esc(s.last_error) + '</span>' : '-') + '</td>' +
        '<td class="source-actions"><div class="row-actions">' +
          '<button data-action="refresh-source" data-id="' + esc(s.id) + '">刷新</button>' +
          '<button data-action="toggle-source" data-id="' + esc(s.id) + '">' + (s.enabled ? '停用' : '启用') + '</button>' +
          '<button class="danger" data-action="delete-source" data-id="' + esc(s.id) + '">删除</button>' +
        '</div></td></tr>';
    }).join('');
    $('#panel-sources').innerHTML =
      '<div class="panel-head"><div>' +
        '<p class="section-kicker">SOURCES</p>' +
        '<h2>订阅软件源</h2></div>' +
        '<button class="button button-primary" type="button" data-action="run-sync">立即执行</button>' +
      '</div>' +
      '<div class="hint" style="margin-bottom:14px">每个账号可独立设置「我的刷新间隔」，互不影响。点击「立即执行」会立即检查所有启用的软件源；发现新版本时自动创建签名任务，并推送 Bark 更新通知。</div>' +
      '<form id="source-form" class="form-row">' +
        '<label>名称<input name="name" placeholder="我的软件源"></label>' +
        '<label class="wide">JSON 地址<input name="url" placeholder="' + esc(pub.default_source) + '" required></label>' +
        '<label>默认轮询（分钟）<input name="interval" type="number" min="1" value="' + pub.poll_minutes + '"></label>' +
        '<label class="inline"><input name="enabled" type="checkbox" checked> 启用</label>' +
        '<button type="submit" class="primary">添加并同步</button>' +
      '</form>' +
      '<table><thead><tr><th>名称</th><th>地址</th><th>状态</th><th>我的刷新间隔</th><th>上次检查</th><th>下次检查</th><th>错误</th><th>操作</th></tr></thead>' +
      '<tbody>' + (rows || '<tr><td colspan="8" class="muted">暂无订阅源</td></tr>') + '</tbody></table>';

    $('#source-form').onsubmit = async function (e) {
      e.preventDefault();
      var f = e.target;
      try {
        await api('/api/sources', json('POST', {
          name: f.name.value || '软件源', url: f.url.value,
          enabled: f.enabled.checked, interval_minutes: Number(f.interval.value) || pub.poll_minutes
        }));
        toast('已添加，后台正在同步元数据');
        await loaders.sources();
      } catch (err) { fail(err); }
    };

    $$('#panel-sources .step-btn').forEach(function (btn) {
      btn.onclick = async function () {
        var wrap = btn.closest('.stepper');
        var id = wrap.getAttribute('data-id');
        var src = sourcesCache.filter(function (s) { return s.id === id; })[0];
        if (!src) return;
        var cur = parseInt(wrap.getAttribute('data-value'), 10);
        if (isNaN(cur)) cur = src.default_interval || src.interval_minutes || 30;
        var next = cur + parseInt(btn.getAttribute('data-step'), 10);
        if (next < 1) next = 1;
        if (next > 1440) next = 1440;
        wrap.setAttribute('data-value', String(next));
        wrap.querySelector('.step-val').textContent = next;
        try {
          var res = await api('/api/sources/' + encodeURIComponent(id) + '/interval', json('PUT', { interval_minutes: next }));
          if (src) src.my_interval = res.my_interval;
          toast(tr('刷新间隔已更新') + '：' + next + ' ' + tr('分钟'));
        } catch (err) {
          wrap.setAttribute('data-value', String(cur));
          wrap.querySelector('.step-val').textContent = cur;
          fail(err);
        }
      };
    });

    $$('#panel-sources .interval-reset').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-id');
        var src = sourcesCache.filter(function (s) { return s.id === id; })[0];
        if (!src) return;
        try {
          var res = await api('/api/sources/' + encodeURIComponent(id) + '/interval', json('PUT', { interval_minutes: 0 }));
          if (src) src.my_interval = res.my_interval || 0;
          toast(tr('已恢复为软件源默认间隔'));
          await loaders.sources();
        } catch (err) { fail(err); }
      };
    });
  }

  // ---------- apps ----------
  // Apps are split into fixed columns. Column membership is assigned once from
  // the view width and never recomputed when a card expands, so other columns
  // cannot reflow or flicker (unlike CSS columns, which rebalance on any change).
  function appColumnCount() {
    var panel = $('#panel-apps');
    var width = panel ? panel.clientWidth : 0;
    if (!width) return 1;
    return Math.max(1, Math.min(4, Math.floor((width + 20) / 320)));
  }
  function appColumns(cards) {
    var cols = appColumnCount();
    var buckets = [];
    for (var i = 0; i < cols; i++) buckets.push([]);
    cards.forEach(function (html, idx) { buckets[idx % cols].push(html); });
    return buckets.filter(function (b) { return b.length; }).map(function (b) {
      return '<div class="app-col">' + b.join('') + '</div>';
    }).join('');
  }

  // Update details differ in length, which would otherwise put each card's
  // "配置签名元数据" toggle on a different baseline. Match every card head to
  // the tallest one; expanding a card must not move the other toggles.
  function alignAppCards() {
    var panel = $('#panel-apps');
    if (!panel || panel.hidden) return;
    var heads = $$('#panel-apps .card').map(function (c) {
      return c.querySelector('.card-head');
    }).filter(Boolean);
    if (!heads.length) return;
    // Clear first, otherwise a previous pass would keep inflating the maximum.
    heads.forEach(function (h) { h.style.minHeight = ''; });
    var max = 0;
    heads.forEach(function (h) {
      var height = h.getBoundingClientRect().height;
      if (height > max) max = height;
    });
    if (max <= 0) return;
    var px = Math.ceil(max) + 'px';
    heads.forEach(function (h) { h.style.minHeight = px; });
  }
  var alignTimer = null;
  var appCols = 0;
  window.addEventListener('resize', function () {
    if (alignTimer) clearTimeout(alignTimer);
    alignTimer = setTimeout(function () {
      alignTimer = null;
      var need = appColumnCount();
      if (need !== appCols) renderApps(lastApps, lastIcons, lastCerts);
      else alignAppCards();
    }, 120);
  });

  loaders.apps = async function () {
    var r = await Promise.all([api('/api/apps'), api('/api/icons'), api('/api/certificates')]);
    lastApps = r[0]; lastIcons = r[1]; lastCerts = r[2];
    renderApps(lastApps, lastIcons, lastCerts);
  };

  function renderApps(apps, icons, certs) {
    hideUpdateTip(); // buttons are re-created below; drop any open popup
    var iconMap = {};
    icons.forEach(function (i) { iconMap[i.id] = i; });
    var iconOpts = icons.filter(function (i) { return i.enabled; }).map(function (i) {
      return '<option value="' + esc(i.id) + '">' + esc(i.label || i.url) + '</option>';
    }).join('');
    var certOpts = certs.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.has_provision ? '' : '（缺描述文件）') + '</option>';
    }).join('');

    var configuredCount = apps.filter(function (row) { return !!row.config; }).length;
    var visible = (appFilter === 'configured'
      ? apps.filter(function (row) { return !!row.config; })
      : apps).slice();
    function appTime(row) {
      var latest = '';
      (row.versions || []).forEach(function (v) {
        var d = String(v.date || '');
        if (d > latest) latest = d;
      });
      return latest || String(row.app.updated_at || '');
    }
    visible.sort(function (x, y) {
      if (appSort === 'name') {
        return String(x.app.name || '').localeCompare(String(y.app.name || ''), 'zh-CN');
      }
      return appTime(y).localeCompare(appTime(x));
    });

    // Paginate the (filtered, sorted) list so a large catalogue stays snappy.
    var appPages = Math.max(1, Math.ceil(visible.length / appPageSize));
    if (appPage > appPages) appPage = appPages;
    if (appPage < 1) appPage = 1;
    var appStart = (appPage - 1) * appPageSize;
    var pageApps = visible.slice(appStart, appStart + appPageSize);

    var cards = pageApps.map(function (row) {
      var a = row.app, c = row.config || {};
      var opts = c.sign_options || {};
      var versions = (row.versions || []).slice().sort(function (x, y) {
        return String(y.date).localeCompare(String(x.date));
      });
      var latest = versions.length ? versions[0] : null;
      var icon = a.icon_url ? '<img src="' + esc(a.icon_url) + '" alt="">' : '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="">';
      var src = c.icon_source || 'original';
      var sourceBadge = '<span class="source-badge" data-i18n-skip>' +
        esc(a.source_name || tr('未知源')) + '</span>';
      var nameHTML = a.release_url
        ? '<a class="name app-name-link" data-i18n-skip href="' + esc(a.release_url) +
          '" target="_blank" rel="noopener noreferrer" title="' + esc(tr('GitHub 发布页')) + '">' + esc(a.name) + '</a>'
        : '<div class="name" data-i18n-skip>' + esc(a.name) + '</div>';
      return '<div class="card">' +
        '<div class="card-head">' + icon + '<div>' +
          '<div class="app-title-row">' + nameHTML + sourceBadge + '</div>' +
          '<div class="sub mono">' + esc(a.bundle_id) + '</div>' +
          '<div class="sub">' + (latest ? '版本 ' + esc(latest.version) : '暂无版本') + '</div>' +
          (latest ? '<div class="sub">' + tr('更新时间') + '：' + esc(fmtDateTime(latest.date || latest.detected_at)) + '</div>' : '') +
          updateDetailHTML(latest) + '</div>' +
          (row.config ? '<button type="button" class="danger card-delete" data-action="delete-app-config" data-id="' + esc(a.id) + '">' + tr('删除配置') + '</button>' : '') +
        '</div>' +
        '<div class="card-body">' +
          '<details><summary>配置签名元数据</summary>' +
          '<form class="app-config stack" data-id="' + esc(a.id) + '" style="margin-top:12px">' +
            '<label class="inline"><input type="checkbox" name="enabled" ' + (c.enabled ? 'checked' : '') + '> 启用自动签名</label>' +
            '<label>显示名称<input name="display_name" value="' + esc(c.display_name || '') + '" placeholder="' + esc(a.name) + '"></label>' +
            '<label>图标来源<select name="icon_source">' +
              '<option value="original"' + (src === 'original' ? ' selected' : '') + '>保持 IPA 原图标（不替换）</option>' +
              '<option value="library"' + (src === 'library' ? ' selected' : '') + '>管理员图标库</option>' +
              '<option value="custom"' + (src === 'custom' ? ' selected' : '') + '>自定义 URL</option>' +
            '</select></label>' +
            '<label class="icon-lib"><span class="icon-lib-label">' + tr('选择图标') + '</span>' +
              '<select name="icon_library_id"><option value="">未选择</option>' + iconOpts + '</select>' +
              '<span class="icon-lib-current"><img class="icon-lib-preview" alt="' + esc(tr('图标预览')) + '" hidden>' +
              '<span class="icon-lib-name"></span></span></label>' +
            '<label class="icon-custom">自定义图标 URL<input name="icon_custom_url" value="' + esc(c.icon_custom_url || '') + '" placeholder="https://.../icon.png"></label>' +
            '<label>证书（p12 + 描述文件）<select name="certificate_id"><option value="">未选择</option>' + certOpts + '</select></label>' +
            '<label>包名覆盖<input name="bundle_id_override" value="' + esc(c.bundle_id_override || '') + '" placeholder="留空则使用 ' + esc(a.bundle_id) + '"></label>' +
            '<label>压缩级别（0-9，留空继承全局）<input name="zip_level" type="number" min="0" max="9" value="' + (opts.zip_level == null ? '' : esc(opts.zip_level)) + '"></label>' +
            '<label class="inline"><input type="checkbox" name="force" ' + (opts.force ? 'checked' : '') + '> 强制签名（-f）</label>' +
            '<label class="inline"><input type="checkbox" name="adhoc" ' + (opts.adhoc ? 'checked' : '') + '> ad-hoc 模式（不使用证书）</label>' +
            '<div class="inline"><button type="submit" class="primary">保存配置</button>' +
              '<button type="button" data-action="sign-app" data-id="' + esc(a.id) + '">立即签名</button></div>' +
          '</form></details>' +
        '</div></div>';
    });

    $('#panel-apps').innerHTML =
      '<div class="panel-head"><div>' +
        '<p class="section-kicker">APPS & SIGNING</p>' +
        '<h2>应用与签名配置</h2></div></div>' +
      '<div class="app-toolbar">' +
        '<div class="filter-seg" role="tablist" aria-label="应用筛选">' +
          '<button type="button" data-app-filter="configured" class="' + (appFilter === 'configured' ? 'active' : '') + '">已配置 ' + configuredCount + '</button>' +
          '<button type="button" data-app-filter="all" class="' + (appFilter === 'all' ? 'active' : '') + '">全部 ' + apps.length + '</button>' +
        '</div>' +
        '<div class="sort-seg" role="group" aria-label="排序方式">' +
          '<span class="sort-label">排序</span>' +
          '<button type="button" data-app-sort="time" class="' + (appSort === 'time' ? 'active' : '') + '">按时间</button>' +
          '<button type="button" data-app-sort="name" class="' + (appSort === 'name' ? 'active' : '') + '">按名称</button>' +
        '</div>' +
      '</div>' +
      '<div class="hint" style="margin-bottom:14px">自定义图标会写入 IPA（zsign -I），因此安装到设备后的桌面图标也会改变。勾选启用并选择证书后，检测到新版本时会自动创建签名任务。</div>' +
      '<div class="card-grid">' + (cards.length
        ? appColumns(cards)
        : '<div class="muted">' + (appFilter === 'configured'
          ? '还没有已配置的应用，切换到「全部」勾选并保存配置。'
          : '暂无应用，请先在「订阅源」中刷新元数据。') + '</div>') + '</div>' +
      (appPages > 1 ? '<div class="pager">' +
        '<button data-page="prev"' + (appPage <= 1 ? ' disabled' : '') + '>' + tr('上一页') + '</button>' +
        '<span class="pager-info">' + tr('第') + ' ' + appPage + ' / ' + appPages + ' ' + tr('页') + ' · ' + tr('共') + ' ' + visible.length + ' ' + tr('条') + '</span>' +
        '<button data-page="next"' + (appPage >= appPages ? ' disabled' : '') + '>' + tr('下一页') + '</button>' +
        '<label class="pager-size">' + tr('每页') + '<select data-page-size>' +
          [6, 12, 24, 48].map(function (n) { return '<option value="' + n + '"' + (n === appPageSize ? ' selected' : '') + '>' + n + '</option>'; }).join('') +
        '</select>' + tr('条') + '</label>' +
      '</div>' : '');

    bindUpdateTips();
    // Expanding a card hides the cards below it in the same column so the config
    // panel gets room. Only a class is toggled: no card is re-rendered and other
    // columns are untouched, so nothing else shifts or flickers. Collapsing
    // restores the hidden cards.
    $$('#panel-apps .card details').forEach(function (d) {
      d.addEventListener('toggle', function () {
        var card = d.closest('.card');
        var col = card.parentElement;
        var siblings = Array.prototype.slice.call(col.children);
        var idx = siblings.indexOf(card);
        for (var i = idx + 1; i < siblings.length; i++) {
          siblings[i].classList.toggle('hidden-below', d.open);
        }
      });
    });
    $$('.app-config').forEach(function (f) {
      var c = f.dataset.id;
      // restore current selections that were rendered as plain options
      var row = apps.find(function (x) { return x.app.id === c; });
      var cfg = (row && row.config) || {};
      if (cfg.icon_library_id) f.icon_library_id.value = cfg.icon_library_id;
      if (cfg.certificate_id) f.certificate_id.value = cfg.certificate_id;
      var iconPreview = f.querySelector('.icon-lib-preview');
      var iconName = f.querySelector('.icon-lib-name');
      function updateIconPreview() {
        var item = iconMap[f.icon_library_id.value];
        if (!item) {
          iconPreview.hidden = true;
          iconPreview.removeAttribute('src');
          iconName.textContent = '';
          return;
        }
        iconPreview.hidden = false;
        iconPreview.src = item.url;
        iconName.textContent = item.label || item.url;
      }
      iconPreview.onerror = function () { iconPreview.hidden = true; };
      f.icon_library_id.onchange = updateIconPreview;
      updateIconPreview();
      function toggle() {
        f.querySelector('.icon-lib').hidden = f.icon_source.value !== 'library';
        f.querySelector('.icon-custom').hidden = f.icon_source.value !== 'custom';
      }
      f.icon_source.onchange = toggle;
      toggle();
      f.onsubmit = async function (e) {
        e.preventDefault();
        var z = f.zip_level.value;
        try {
          await api('/api/apps/' + encodeURIComponent(c) + '/config', json('PUT', {
            enabled: f.enabled.checked,
            display_name: f.display_name.value,
            icon_source: f.icon_source.value,
            icon_library_id: f.icon_library_id.value,
            icon_custom_url: f.icon_custom_url.value,
            bundle_id_override: f.bundle_id_override.value,
            certificate_id: f.certificate_id.value,
            sign_options: {
              zip_level: z === '' ? null : Number(z),
              force: f.force.checked,
              adhoc: f.adhoc.checked
            }
          }));
          toast('配置已保存');
        } catch (err) { fail(err); }
      };
    });
    $$('#panel-apps button[data-app-filter]').forEach(function (b) {
      b.onclick = function () {
        appFilter = b.dataset.appFilter;
        appPage = 1;
        loaders.apps();
      };
    });
    $$('#panel-apps button[data-app-sort]').forEach(function (b) {
      b.onclick = function () {
        appSort = b.dataset.appSort;
        appPage = 1;
        loaders.apps();
      };
    });
    $$('#panel-apps button[data-page]').forEach(function (b) {
      b.onclick = function () {
        if (b.disabled) return;
        if (b.dataset.page === 'prev' && appPage > 1) appPage--;
        else if (b.dataset.page === 'next' && appPage < appPages) appPage++;
        renderApps(lastApps, lastIcons, lastCerts);
        alignAppCards();
      };
    });
    var appSizeSel = $('#panel-apps select[data-page-size]');
    if (appSizeSel) {
      appSizeSel.onchange = function () {
        appPageSize = Number(appSizeSel.value) || 12;
        appPage = 1;
        renderApps(lastApps, lastIcons, lastCerts);
        alignAppCards();
      };
    }
    appCols = appColumnCount();
    alignAppCards();
  }

  // ---------- icon library ----------
  loaders.icons = async function () {
    var list = await api('/api/icons');
    var admin = !!me && me.role === 'admin';
    var rows = list.map(function (i) {
      var thumb = i.url
        ? '<button class="icon-thumb-btn" type="button" data-icon-preview="' + esc(i.id) + '" title="预览图标">' +
            '<img class="icon-thumb" src="' + esc(i.url) + '" alt="预览 ' + esc(i.label || '') + '"></button>'
        : '<span class="muted">-</span>';
      return '<tr><td>' + thumb + '</td><td data-i18n-skip>' + esc(i.label || '-') + '</td>' +
        '<td class="mono">' + esc(i.url) + '</td>' +
        '<td class="status-cell">' + (i.enabled ? '<span class="tag ok">可用</span>' : '<span class="tag">停用</span>') + '</td>' +
        '<td>' + (admin ? '<button class="danger" data-action="delete-icon" data-id="' + esc(i.id) + '">删除</button>' : '') + '</td></tr>';
    }).join('');
    $('#panel-icons').innerHTML = '<p class="section-kicker">ICON LIBRARY</p><h2>图标库</h2>' +
      (admin ? '<form id="icon-form" class="form-row">' +
        '<label>名称<input name="label" placeholder="备用图标 A"></label>' +
        '<label class="wide">图标 URL（建议 HTTPS PNG）<input name="url" required></label>' +
        '<label>实时预览<img id="icon-form-preview" class="form-preview" alt="图标预览" hidden></label>' +
        '<label class="inline"><input type="checkbox" name="enabled" checked> 可用</label>' +
        '<button type="submit" class="primary">添加</button></form>'
        : '<div class="hint" style="margin-bottom:14px">图标库由管理员维护，你可在「应用与配置」中选用。点击缩略图可放大预览。</div>') +
      '<table><thead><tr><th>预览</th><th>名称</th><th>URL</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="5" class="muted">暂无图标</td></tr>') + '</tbody></table>';
    $$('#panel-icons button[data-icon-preview]').forEach(function (b) {
      b.onclick = function () {
        var item = list.find(function (x) { return x.id === b.dataset.iconPreview; });
        if (item) openIconPreview(item);
      };
    });
    if (admin) {
      var preview = $('#icon-form-preview');
      var urlInput = $('#icon-form input[name="url"]');
      preview.onerror = function () { preview.hidden = true; };
      urlInput.addEventListener('input', function () {
        var v = urlInput.value.trim();
        if (!v) { preview.hidden = true; preview.removeAttribute('src'); return; }
        preview.hidden = false;
        preview.src = v;
      });
      $('#icon-form').onsubmit = async function (e) {
        e.preventDefault();
        var f = e.target;
        try {
          await api('/api/icons', json('POST', { label: f.label.value, url: f.url.value, enabled: f.enabled.checked }));
          toast('图标已添加');
          await loaders.icons();
        } catch (err) { fail(err); }
      };
    }
  };

  // ---------- certificates ----------
  loaders.certs = async function () {
    // Newest first, matching jobs/artifacts. The API returns map order, which
    // is unstable, so sort explicitly by upload time with id as a tie-breaker.
    var list = (await api('/api/certificates')).slice().sort(function (a, b) {
      var d = String(b.created_at || '').localeCompare(String(a.created_at || ''));
      return d || String(a.id).localeCompare(String(b.id));
    });
    var rows = list.map(function (c) {
      return '<tr><td data-i18n-skip>' + esc(c.name) + '</td>' +
        '<td>' + (c.has_provision ? '<span class="tag ok">三件套完整</span>' : '<span class="tag err">缺描述文件</span>') + '</td>' +
        '<td>' + esc(fmtTime(c.created_at)) + '</td>' +
        '<td><button class="danger" data-action="delete-cert" data-id="' + esc(c.id) + '">删除</button></td></tr>';
    }).join('');
    $('#panel-certs').innerHTML = '<p class="section-kicker">CERTIFICATES</p><h2>签名证书</h2>' +
      '<div class="hint" style="margin-bottom:14px">正常重签名需要三件套：.p12 证书、证书密码、.mobileprovision 描述文件。三者均使用 AES-256-GCM 加密存储，接口不会返回明文。</div>' +
      '<form id="cert-form" class="form-row">' +
        '<label>名称<input name="name" placeholder="个人开发者证书"></label>' +
        '<label>证书密码<input name="password" type="password"></label>' +
        '<label>.p12 文件<input name="p12" type="file" accept=".p12,.pfx" required></label>' +
        '<label>.mobileprovision<input name="provision" type="file" accept=".mobileprovision,.prov" required></label>' +
        '<button type="submit" class="primary">上传并加密保存</button>' +
      '</form>' +
      '<table><thead><tr><th>名称</th><th>状态</th><th>上传时间</th><th>操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="4" class="muted">暂无证书</td></tr>') + '</tbody></table>';
    $('#cert-form').onsubmit = async function (e) {
      e.preventDefault();
      var f = e.target;
      var fd = new FormData();
      fd.append('name', f.name.value || '我的证书');
      fd.append('password', f.password.value);
      fd.append('p12', f.p12.files[0]);
      fd.append('provision', f.provision.files[0]);
      try {
        await api('/api/certificates', { method: 'POST', body: fd });
        toast('证书已加密保存');
        await loaders.certs();
      } catch (err) { fail(err); }
    };
  };

  // ---------- jobs & artifacts ----------
  loaders.jobs = async function () {
    var r = await Promise.all([api('/api/jobs'), api('/api/artifacts')]);
    currentJobs = r[0].slice().sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); }).slice(0, 5);
    jobArtifacts = r[1].slice().sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
    renderJobs();
  };

  function renderJobs() {
    function tag(st) {
      var cls = st === 'succeeded' ? 'ok' : (st === 'failed' ? 'err' : '');
      return '<span class="tag ' + cls + '">' + esc(st) + '</span>';
    }
    var jrows = currentJobs.map(function (j) {
      var logBtn = j.log
        ? '<button class="chip" type="button" data-action="view-log" data-id="' + esc(j.id) + '">' + tr('查看日志') + '</button>'
        : '<span class="muted">-</span>';
      return '<tr><td class="mono">' + esc(j.id) + '</td><td>' + tag(j.status) + '</td>' +
        '<td>' + esc(fmtTime(j.created_at)) + '</td><td>' + esc(fmtTime(j.finished_at)) + '</td>' +
        '<td class="mono">' + esc(j.error || '-') + '</td><td>' + logBtn + '</td></tr>';
    }).join('');

    var total = jobArtifacts.length;
    var pages = Math.max(1, Math.ceil(total / artPageSize));
    if (artPage > pages) artPage = pages;
    if (artPage < 1) artPage = 1;
    var start = (artPage - 1) * artPageSize;
    var pageArts = jobArtifacts.slice(start, start + artPageSize);
    var arows = pageArts.map(function (a) {
      return '<tr><td data-i18n-skip>' + esc(a.display_name || a.bundle_id) + '</td><td>' + esc(a.version) + '</td>' +
        '<td>' + esc(fmtDateTime(a.created_at)) + '</td><td>' + esc(fmtSize(a.size)) + '</td>' +
        '<td><a class="link" href="/ipa/' + esc(a.id) + '.ipa">下载</a></td>' +
        '<td><button class="danger" data-action="delete-artifact" data-id="' + esc(a.id) + '">' + tr('删除') + '</button></td></tr>';
    }).join('');

    $('#panel-jobs').innerHTML = '<p class="section-kicker">JOBS & ARTIFACTS</p><h2>任务与产物</h2>' +
      '<h2 style="margin-bottom:14px">' + tr('已发布产物') + '（' + tr('每应用保留') + ' ' + pub.keep_versions + ' ' + tr('个版本') + '）</h2>' +
      '<table><thead><tr><th>' + tr('应用') + '</th><th>' + tr('版本') + '</th><th>' + tr('签名时间') + '</th><th>' + tr('大小') + '</th><th>' + tr('下载') + '</th><th>' + tr('操作') + '</th></tr></thead><tbody>' +
      (arows || '<tr><td colspan="6" class="muted">' + tr('暂无产物') + '</td></tr>') + '</tbody></table>' +
      (total > 0 ? '<div class="pager">' +
        '<button data-page="prev"' + (artPage <= 1 ? ' disabled' : '') + '>' + tr('上一页') + '</button>' +
        '<span class="pager-info">' + tr('第') + ' ' + artPage + ' / ' + pages + ' ' + tr('页') + ' · ' + tr('共') + ' ' + total + ' ' + tr('条') + '</span>' +
        '<button data-page="next"' + (artPage >= pages ? ' disabled' : '') + '>' + tr('下一页') + '</button>' +
        '<label class="pager-size">' + tr('每页') + '<select data-page-size>' +
          [5, 10, 20, 50].map(function (n) { return '<option value="' + n + '"' + (n === artPageSize ? ' selected' : '') + '>' + n + '</option>'; }).join('') +
        '</select>' + tr('条') + '</label>' +
      '</div>' : '') +
      '<h2 style="margin-top:26px">' + tr('签名任务') + '（' + tr('仅保留最近 5 条') + '）</h2>' +
      '<table><thead><tr><th>' + tr('任务 ID') + '</th><th>' + tr('状态') + '</th><th>' + tr('创建') + '</th><th>' + tr('完成') + '</th><th>' + tr('错误') + '</th><th>' + tr('日志') + '</th></tr></thead><tbody>' +
      (jrows || '<tr><td colspan="6" class="muted">' + tr('暂无任务') + '</td></tr>') + '</tbody></table>';

    $$('#panel-jobs button[data-page]').forEach(function (b) {
      b.onclick = function () {
        if (b.disabled) return;
        if (b.dataset.page === 'prev' && artPage > 1) artPage--;
        else if (b.dataset.page === 'next' && artPage < pages) artPage++;
        renderJobs();
      };
    });
    var sizeSel = $('#panel-jobs select[data-page-size]');
    if (sizeSel) {
      sizeSel.onchange = function () {
        artPageSize = Number(sizeSel.value) || 10;
        artPage = 1;
        renderJobs();
      };
    }
    $$('#panel-jobs button[data-action="view-log"]').forEach(function (b) {
      b.onclick = function () {
        var job = currentJobs.filter(function (x) { return x.id === b.dataset.id; })[0];
        if (job) openLogDialog(job);
      };
    });
  }

  // ---------- settings centre ----------
  loaders.settings = async function () {
    renderSettings(await api('/api/settings'));
  };

  function renderSettings(st) {
    // Every signed-in user owns their own Bark target. Site-level settings
    // (title, version retention) stay administrator-only.
    var barkHTML =
      '<div><h3>Bark 更新通知（个人）</h3><p class="settings-note">这是你个人的推送配置，仅对你自己生效，其他账号无法查看或修改。订阅源检测到你已开启签名的应用出现新版本时，会推送通知到你的设备。</p></div>' +
      '<label class="inline"><input type="checkbox" name="bark_enabled" ' + (st.bark_enabled ? 'checked' : '') + '> 启用 Bark 推送</label>' +
      '<label>服务器地址<input name="bark_server" value="' + esc(st.bark_server) + '" placeholder="https://api.day.app"></label>' +
      '<label>设备 Key<input name="bark_key" value="' + esc(st.bark_key) + '" placeholder="Bark 推送地址中最后一段"></label>' +
      '<label>通知分组（可选）<input name="bark_group" value="' + esc(st.bark_group) + '" placeholder="iOS 自动签名"></label>' +
      '<label>提示音（可选）<input name="bark_sound" value="' + esc(st.bark_sound) + '" placeholder="default"></label>' +
      '<label>跳转链接（可选）<input name="bark_url" value="' + esc(st.bark_url) + '" placeholder="点击通知后打开的地址，留空则不携带"></label>';

    var plistHTML =
      '<div><h3>安装清单模式</h3><p class="settings-note">内置模式由本服务器直接生成 OTA 安装清单（plist），不依赖任何第三方服务；远程模式把 iOS 指向外部 /genPlist 服务。切换后立即生效。</p></div>' +
      '<label>plist 模式<select name="plist_mode" id="plist-mode">' +
        '<option value="builtin"' + (st.plist_mode !== 'plistserver' ? ' selected' : '') + '>内置生成（推荐）</option>' +
        '<option value="plistserver"' + (st.plist_mode === 'plistserver' ? ' selected' : '') + '>远程服务（/genPlist）</option>' +
      '</select></label>' +
      '<label id="plist-server-field"' + (st.plist_mode === 'plistserver' ? '' : ' style="display:none"') + '>远程服务地址<input name="plist_server_url" value="' + esc(st.plist_server_url || '') + '" placeholder="https://example.com/genPlist"></label>';

    if (!st.editable) {
      $('#panel-settings').innerHTML =
        '<p class="section-kicker">SETTINGS</p><h2>设置中心</h2>' +
        '<div class="hint">当前站点标题：<b>' + esc(st.site_title) + '</b>。全局设置（标题、版本保留、安装清单模式）仅管理员可修改；下方的 Bark 通知为你的个人配置。</div>' +
        '<div class="hint" style="margin-top:14px">当前每应用保留最近 <b>' + (st.keep_versions || pub.keep_versions || 2) + '</b> 个已签名版本；安装清单模式：<b>' + (st.plist_mode === 'plistserver' ? '远程服务' : '内置生成') + '</b>。</div>' +
        '<form id="settings-form" class="stack settings-card">' +
          barkHTML +
          '<div class="settings-actions">' +
            '<button type="submit" class="primary">保存个人通知设置</button>' +
            '<button type="button" id="bark-test">发送测试推送</button>' +
          '</div>' +
        '</form>';
      wireSettingsForm(st);
      return;
    }
    $('#panel-settings').innerHTML =
      '<p class="section-kicker">SETTINGS</p><h2>设置中心</h2>' +
      '<form id="settings-form" class="stack settings-card">' +
        '<div><h3>顶部标题</h3><p class="settings-note">自定义控制台左上角显示的名称，保存后立即生效。</p></div>' +
        '<label>站点标题<input name="site_title" maxlength="60" value="' + esc(st.site_title) + '" placeholder="iOS 自动签名"></label>' +
        '<div class="settings-divider"></div>' +
        '<div><h3>' + tr('版本保留') + '</h3><p class="settings-note">' + tr('每个应用最多保留的已签名版本数量；超过后最旧的版本会被自动清理，对应安装入口一并移除。') + '</p></div>' +
        '<label>' + tr('每应用保留版本数') + '<input name="keep_versions" type="number" min="1" max="50" value="' + (st.keep_versions || pub.keep_versions || 2) + '"></label>' +
        '<div class="settings-divider"></div>' +
        plistHTML +
        '<div class="settings-divider"></div>' +
        barkHTML +
        '<div class="settings-actions">' +
          '<button type="submit" class="primary">保存设置</button>' +
          '<button type="button" id="bark-test">发送测试推送</button>' +
        '</div>' +
      '</form>';
    wireSettingsForm(st);
  }

  function wireSettingsForm(st) {
    var form = $('#settings-form');
    form.onsubmit = async function (e) {
      e.preventDefault();
      var f = e.target;
      var body = {
        bark_enabled: f.bark_enabled.checked,
        bark_server: f.bark_server.value,
        bark_key: f.bark_key.value,
        bark_group: f.bark_group.value,
        bark_sound: f.bark_sound.value,
        bark_url: f.bark_url.value
      };
      if (st.editable) {
        var keep = Number(f.keep_versions.value) || 2;
        if (keep < 1) keep = 1;
        if (keep > 50) keep = 50;
        body.site_title = f.site_title.value;
        body.keep_versions = keep;
        body.plist_mode = f.plist_mode.value;
        body.plist_server_url = f.plist_server_url ? f.plist_server_url.value : '';
      }
      try {
        var out = await api('/api/settings', json('PUT', body));
        if (st.editable) {
          applySiteTitle(out.site_title);
          renderSettings(out);
        }
        toast('设置已保存');
      } catch (err) { fail(err); }
    };
    if (st.editable) {
      var modeSel = $('#plist-mode');
      var serverField = $('#plist-server-field');
      var togglePlistServer = function () {
        if (modeSel && serverField) {
          serverField.style.display = modeSel.value === 'plistserver' ? '' : 'none';
        }
      };
      if (modeSel) modeSel.addEventListener('change', togglePlistServer);
      togglePlistServer();
    }
    var testBtn = $('#bark-test');
    testBtn.onclick = async function () {
      var btn = this;
      btn.disabled = true;
      try {
        await api('/api/settings/bark/test', json('POST', {}));
        toast('测试推送已发送，请查看手机通知');
      } catch (err) { fail(err); }
      btn.disabled = false;
    };
  }

  // ---------- logs ----------
  var logState = { timer: null, lastSeq: 0, filter: 'all', auto: true };

  function stopLogPolling() {
    if (logState.timer) { clearInterval(logState.timer); logState.timer = null; }
  }

  function startLogPolling() {
    stopLogPolling();
    if (!logState.auto) return;
    logState.timer = setInterval(function () {
      api('/api/logs?since=' + logState.lastSeq + '&limit=500').then(function (data) {
        logState.lastSeq = data.seq;
        if (data.entries && data.entries.length) { renderLogEntries(data.entries, true); }
      }).catch(function () { /* transient polling errors are ignored */ });
    }, 3000);
  }

  function logLineHTML(e) {
    return '<div class="log-line log-' + e.level + '">' +
      '<span class="log-seq">#' + e.seq + '</span>' +
      '<span class="log-time">' + esc(e.time) + '</span>' +
      '<span class="log-msg">' + esc(e.message) + '</span></div>';
  }

  function renderLogEntries(entries, append) {
    var box = $('#logBox');
    if (!box) return;
    var atBottom = append ? (box.scrollHeight - box.scrollTop - box.clientHeight < 48) : true;
    var frag = entries.filter(function (e) {
      return logState.filter === 'all' || e.level === logState.filter;
    }).map(logLineHTML).join('');
    if (append) {
      box.insertAdjacentHTML('beforeend', frag);
    } else {
      box.innerHTML = frag;
    }
    if (logState.auto && atBottom) box.scrollTop = box.scrollHeight;
  }

  loaders.logs = async function () {
    var panel = $('#panel-logs');
    if (!me || me.role !== 'admin') {
      // Defence in depth: the API also returns 403, but a non-admin should
      // never reach a working log viewer even if the tab was force-opened.
      panel.innerHTML =
        '<p class="section-kicker">SERVER LOG</p><h2>运行日志</h2>' +
        '<div class="empty-state">' + tr('仅管理员可查看服务器日志') + '</div>';
      return;
    }
    if (!panel.dataset.built) {
      panel.dataset.built = '1';
      panel.innerHTML =
        '<p class="section-kicker">SERVER LOG</p>' +
        '<h2>运行日志</h2>' +
        '<div class="log-toolbar">' +
          '<div class="log-filters" role="group" aria-label="级别筛选">' +
            '<button type="button" class="chip active" data-log-filter="all">' + tr('全部') + '</button>' +
            '<button type="button" class="chip" data-log-filter="info">' + tr('信息') + '</button>' +
            '<button type="button" class="chip" data-log-filter="warn">' + tr('警告') + '</button>' +
            '<button type="button" class="chip" data-log-filter="error">' + tr('错误') + '</button>' +
          '</div>' +
          '<label class="log-auto"><input type="checkbox" id="logAuto" checked> ' + tr('自动刷新') + '</label>' +
          '<button type="button" class="button button-secondary" id="logRefresh">' + tr('刷新') + '</button>' +
          '<button type="button" class="button button-quiet" id="logClear">' + tr('清空视图') + '</button>' +
        '</div>' +
        '<div class="log-box" id="logBox"></div>';
      $$('#panel-logs .chip[data-log-filter]').forEach(function (b) {
        b.onclick = function () {
          $$('#panel-logs .chip[data-log-filter]').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
          logState.filter = b.dataset.logFilter;
          loaders.logs();
        };
      });
      var auto = $('#logAuto');
      auto.onchange = function () {
        logState.auto = auto.checked;
        if (logState.auto) { startLogPolling(); } else { stopLogPolling(); }
      };
      $('#logRefresh').onclick = function () { loaders.logs(); };
      $('#logClear').onclick = function () { var box = $('#logBox'); if (box) box.innerHTML = ''; };
    }
    var data = await api('/api/logs?limit=500');
    logState.lastSeq = data.seq;
    renderLogEntries(data.entries, false);
    startLogPolling();
  };

  // ---------- users (admin only) ----------
  loaders.users = async function () {
    var panel = $('#panel-users');
    if (!me || me.role !== 'admin') {
      panel.innerHTML = '<div class="empty-state">' + tr('仅管理员可查看用户列表') + '</div>';
      return;
    }
    var list = await api('/api/users');
    var rows = list.map(function (u) {
      var roleTag = u.role === 'admin'
        ? '<span class="tag ok">' + tr('管理员') + '</span>'
        : '<span class="tag">' + tr('普通用户') + '</span>';
      var isSelf = u.id === me.id;
      var delBtn = isSelf
        ? '<button class="danger" disabled title="' + tr('不能删除当前登录的账号') + '">' + tr('删除') + '</button>'
        : '<button class="danger" data-action="delete-user" data-id="' + esc(u.id) + '" data-name="' + esc(u.username) + '">' + tr('删除') + '</button>';
      // Prefer the throttled activity timestamp; fall back to the last login
      // for accounts that have not made an authenticated request since upgrade.
      var lastSeen = u.last_seen_at && String(u.last_seen_at).indexOf('0001-01-01') !== 0
        ? u.last_seen_at : u.last_login_at;
      return '<tr>' +
        '<td data-i18n-skip><b>' + esc(u.username) + '</b></td>' +
        '<td>' + roleTag + '</td>' +
        '<td class="mono">' + esc(fmtDateTime(u.created_at)) + '</td>' +
        '<td class="mono">' + esc(fmtUserTime(lastSeen)) + '</td>' +
        '<td>' + delBtn + '</td>' +
      '</tr>';
    }).join('');
    panel.innerHTML =
      '<p class="section-kicker">USERS</p>' +
      '<h2>已注册用户</h2>' +
      '<div class="hint">' + list.length + ' 位用户已注册（按注册时间倒序）。删除用户会同时移除其个人配置、通知设置与登录会话。</div>' +
      '<table><thead><tr><th>用户名</th><th>角色</th><th>注册时间</th><th>' + tr('最后活跃') + '</th><th>' + tr('操作') + '</th></tr></thead>' +
      '<tbody>' + (rows || '<tr><td colspan="5" class="muted">暂无用户</td></tr>') + '</tbody></table>';
  };

  // ---------- install (account scoped, shown as a tab) ----------
  loaders.install = async function () {
    installList = await api('/api/install/apps');
    installList.sort(function (a, b) { return new Date(b.updated_at) - new Date(a.updated_at); });
    renderInstall();
  };

  function renderInstall() {
    var list = installList;
    var head = '<p class="section-kicker">INSTALL</p><h2>安装</h2>' +
      '<div class="hint">仅显示当前账号可安装的应用。请用 iPhone 相机扫描二维码，或在 iOS Safari 中打开安装页。</div>';
    if (!list.length) {
      $('#panel-install').innerHTML = head +
        '<div class="empty-state">暂无可安装的应用。请先在「应用与配置」中启用自动签名并上传证书。</div>';
      return;
    }
    // Paginate the newest-first list so a large catalogue stays snappy.
    var pages = Math.max(1, Math.ceil(list.length / installPageSize));
    if (installPage > pages) installPage = pages;
    if (installPage < 1) installPage = 1;
    var start = (installPage - 1) * installPageSize;
    var pageItems = list.slice(start, start + installPageSize);
    var cards = pageItems.map(function (a) {
      var icon = a.icon_url ? '<img src="' + esc(a.icon_url) + '" alt="">'
        : '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="">';
      return '<div class="card">' +
        '<div class="card-head">' + icon + '<div>' +
          '<div class="app-title-row"><div class="name" data-i18n-skip>' + esc(a.name) + '</div>' +
            '<button class="detail-btn" type="button" data-detail="' + esc(a.id) + '">' + tr('详情') + '</button></div>' +
          '<div class="sub mono">' + esc(a.bundle_id) + '</div></div></div>' +
        '<div class="install-meta">' +
          '<div>版本 <b>' + esc(a.version) + '</b></div>' +
          '<div>更新时间 <b>' + esc(fmtTime(a.updated_at)) + '</b></div>' +
          '<div>大小 <b>' + esc(fmtSize(a.size)) + '</b></div>' +
        '</div>' +
        '<div class="inline install-actions">' +
          '<a class="button button-primary" href="' + esc(a.install_url) + '">安装</a>' +
          '<button class="button button-qr" type="button" data-qr="' + esc(a.id) + '">' +
            '<span class="qr-mini" aria-hidden="true"></span>二维码</button>' +
        '</div></div>';
    }).join('');
    var pager = (pages > 1 ? '<div class="pager">' +
      '<button data-page="prev"' + (installPage <= 1 ? ' disabled' : '') + '>' + tr('上一页') + '</button>' +
      '<span class="pager-info">' + tr('第') + ' ' + installPage + ' / ' + pages + ' ' + tr('页') + ' · ' + tr('共') + ' ' + list.length + ' ' + tr('条') + '</span>' +
      '<button data-page="next"' + (installPage >= pages ? ' disabled' : '') + '>' + tr('下一页') + '</button>' +
      '<label class="pager-size">' + tr('每页') + '<select data-page-size>' +
        [6, 12, 24, 48].map(function (n) { return '<option value="' + n + '"' + (n === installPageSize ? ' selected' : '') + '>' + n + '</option>'; }).join('') +
      '</select>' + tr('条') + '</label>' +
    '</div>' : '');
    $('#panel-install').innerHTML = head + '<div class="card-grid" style="margin-top:18px">' + cards + '</div>' + pager;
    $$('#panel-install button[data-qr]').forEach(function (b) {
      b.onclick = function () {
        var item = list.find(function (x) { return x.id === b.dataset.qr; });
        if (item) openQrDialog(item);
      };
    });
    $$('#panel-install button[data-detail]').forEach(function (b) {
      b.onclick = function () {
        var item = list.find(function (x) { return x.id === b.dataset.detail; });
        if (item) openDetailDialog(item);
      };
    });
    var pagesFinal = Math.max(1, Math.ceil(list.length / installPageSize));
    $$('#panel-install button[data-page]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.page === 'prev' && installPage > 1) installPage--;
        else if (b.dataset.page === 'next' && installPage < pagesFinal) installPage++;
        else return;
        renderInstall();
      };
    });
    var sizeSel = $('#panel-install select[data-page-size]');
    if (sizeSel) {
      sizeSel.onchange = function () {
        installPageSize = Number(sizeSel.value) || 12;
        installPage = 1;
        renderInstall();
      };
    }
  }

  // ---------- app detail / changelog dialog (install tab) ----------
  function closeDetailDialog() {
    var dlg = $('#detailDialog');
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  function openDetailDialog(app) {
    $('#detailDialogTitle').textContent = app.name || '';
    $('#detailDialogBundle').textContent = app.bundle_id || '';
    // changelog 由后端按 DetectedAt 倒序，只展示最新一条更新记录。
    var list = Array.isArray(app.changelog) ? app.changelog : [];
    var latest = list.length ? [list[0]] : [];
    if (!latest.length) {
      $('#detailChangelog').innerHTML = '<div class="changelog-empty">' + tr('暂无更新记录') + '</div>';
    } else {
      $('#detailChangelog').innerHTML = latest.map(function (v) {
        var tag = v.current ? ' <span class="tag ok">' + tr('当前版本') + '</span>' : '';
        var date = v.date ? ' · ' + esc(v.date) : '';
        var desc = v.description ? '<div class="change-desc">' + esc(v.description) + '</div>' : '';
        return '<div class="change-item' + (v.current ? ' current' : '') + '">' +
          '<div class="change-head"><span class="change-version">' + esc(v.version || '-') + '</span>' + tag +
          '<span class="change-date">' + esc(date) + '</span></div>' + desc + '</div>';
      }).join('');
    }
    var dlg = $('#detailDialog');
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function bindDetailDialog() {
    $('#closeDetailButton').onclick = closeDetailDialog;
    $('#detailDialog').addEventListener('click', function (e) {
      if (e.target === $('#detailDialog')) closeDetailDialog();
    });
  }

  // Signing job log: the redacted zsign command, input fingerprints and the
  // full zsign output are stored on the job and shown verbatim.
  function openLogDialog(job) {
    var dlg = $('#logDialog');
    if (!dlg) return;
    $('#logDialogTitle').textContent = tr('签名日志') + ' · ' + (job.id || '');
    $('#logContent').textContent = job.log || tr('暂无日志');
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); }
    else dlg.setAttribute('open', '');
  }
  function closeLogDialog() {
    var dlg = $('#logDialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  }
  function bindLogDialog() {
    $('#closeLogButton').onclick = closeLogDialog;
    $('#logDialog').addEventListener('click', function (e) {
      if (e.target === $('#logDialog')) closeLogDialog();
    });
  }

  // QR is generated locally (qrcode.js) so it works on an offline LAN.
  function makeQrDataURL(text) {
    if (typeof window.qrcode !== 'function') {
      throw new Error('二维码组件未加载');
    }
    var lib = window.qrcode;
    if (lib.stringToBytesFuncs && lib.stringToBytesFuncs['UTF-8']) {
      lib.stringToBytes = lib.stringToBytesFuncs['UTF-8'];
    }
    var qr = lib(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    var n = qr.getModuleCount(), scale = 6, margin = 4;
    var size = (n + margin * 2) * scale;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#1d1d1f';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
        }
      }
    }
    return canvas.toDataURL('image/png');
  }

  function closeQrDialog() {
    var dlg = $('#qrDialog');
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  function openQrDialog(app) {
    try {
      $('#qrImage').src = makeQrDataURL(app.install_url || '');
    } catch (e) {
      fail(e);
      return;
    }
    $('#qrImage').alt = (app.name || '应用') + ' 的安装二维码';
    $('#qrAppName').textContent = app.name || '';
    $('#qrAppVersion').textContent = '版本 ' + (app.version || '-');
    $('#qrCopyLink').onclick = async function () {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(app.install_url || '');
        } else {
          var ta = document.createElement('textarea');
          ta.value = app.install_url || '';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        toast('安装链接已复制');
      } catch (e) { fail(e); }
    };
    var dlg = $('#qrDialog');
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function bindQrDialog() {
    $('#closeQrButton').onclick = closeQrDialog;
    $('#qrDialog').addEventListener('click', function (e) {
      if (e.target === $('#qrDialog')) closeQrDialog();
    });
  }

  // ---------- icon preview dialog ----------
  function closeIconDialog() {
    var dlg = $('#iconDialog');
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  function openIconPreview(icon) {
    var img = $('#iconPreviewImage');
    img.src = icon.url || '';
    img.alt = (icon.label || '图标') + ' 预览';
    $('#iconPreviewName').textContent = icon.label || '未命名图标';
    $('#iconPreviewUrl').textContent = icon.url || '';
    $('#iconOpenLink').href = icon.url || '#';
    var dlg = $('#iconDialog');
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function bindIconDialog() {
    $('#closeIconButton').onclick = closeIconDialog;
    $('#iconDialog').addEventListener('click', function (e) {
      if (e.target === $('#iconDialog')) closeIconDialog();
    });
  }

  // ---------- delegated actions ----------
  document.addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var id = btn.dataset.id;
    try {
      switch (btn.dataset.action) {
        case 'run-sync': {
          btn.disabled = true;
          try {
            var rr = await api('/api/sync/run', json('POST', {}));
            var msg = '立即执行完成：同步 ' + (rr.sources || 0) + ' 个源，新增 ' +
              (rr.new_versions || 0) + ' 个版本，创建 ' + (rr.jobs_created || 0) + ' 个任务';
            var ups = rr.updates || [];
            if (ups.length) {
              msg += '（' + ups.slice(0, 2).map(function (u) {
                return u.app_name + ' ' + u.version;
              }).join('、') + (ups.length > 2 ? ' 等' : '') + '）';
            }
            if ((rr.errors || []).length) msg += '；' + rr.errors.length + ' 个源失败';
            toast(msg);
          } finally {
            btn.disabled = false;
          }
          await loaders.sources();
          break;
        }
        case 'rename-source': {
          var src = sourcesCache.filter(function (s) { return s.id === id; })[0];
          if (!src) throw new Error(tr('订阅源不存在'));
          var cell = btn.parentElement;
          var input = document.createElement('input');
          input.type = 'text';
          input.className = 'source-name-input';
          input.value = src.name || '';
          btn.hidden = true;
          cell.appendChild(input);
          input.focus(); input.select();
          var done = false;
          var finish = async function (save) {
            if (done) return;
            done = true;
            var name = input.value.trim();
            if (!save || !name || name === src.name) {
              input.remove(); btn.hidden = false;
              return;
            }
            input.disabled = true;
            try {
              await api('/api/sources/' + encodeURIComponent(id), json('PUT', {
                name: name, url: src.url,
                enabled: src.enabled, interval_minutes: src.interval_minutes
              }));
              toast(tr('订阅源名称已更新'));
              await loaders.sources();
            } catch (err) {
              input.remove(); btn.hidden = false;
              fail(err);
            }
          };
          input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
            else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
          });
          input.addEventListener('blur', function () { finish(true); });
          break;
        }
        case 'refresh-source': {
          var r = await api('/api/sources/' + encodeURIComponent(id) + '/refresh', json('POST', {}));
          toast('同步完成，新增 ' + (r.sync.new_versions || 0) + ' 个版本，创建 ' + r.jobs_created + ' 个任务');
          await loaders.sources();
          break;
        }
        case 'toggle-source': {
          var sources = await api('/api/sources');
          var src = sources.find(function (x) { return x.id === id; });
          if (!src) throw new Error('订阅源不存在');
          await api('/api/sources/' + encodeURIComponent(id), json('PUT', {
            name: src.name, url: src.url,
            enabled: !src.enabled,
            interval_minutes: src.interval_minutes
          }));
          toast(src.enabled ? '已停用该订阅源' : '已启用该订阅源');
          await loaders.sources();
          break;
        }
        case 'delete-source':
          if (!confirm(tr('删除该订阅源及其元数据？'))) return;
          await api('/api/sources/' + encodeURIComponent(id), { method: 'DELETE' });
          await loaders.sources();
          break;
        case 'sign-app': {
          var j = await api('/api/apps/' + encodeURIComponent(id) + '/sign', json('POST', {}));
          toast('已创建签名任务 ' + j.job_id);
          break;
        }
        case 'delete-app-config':
          if (!confirm(tr('删除该应用的配置？应用与已发布产物会保留，可在「全部」中重新配置。'))) return;
          await api('/api/apps/' + encodeURIComponent(id) + '/config', { method: 'DELETE' });
          toast(tr('已删除配置'));
          await loaders.apps();
          break;
        case 'delete-icon':
          await api('/api/icons/' + encodeURIComponent(id), { method: 'DELETE' });
          await loaders.icons();
          break;
        case 'delete-cert':
          if (!confirm(tr('删除该证书？已签名的应用不受影响。'))) return;
          await api('/api/certificates/' + encodeURIComponent(id), { method: 'DELETE' });
          await loaders.certs();
          break;
        case 'delete-artifact': {
          if (!confirm(tr('删除该产物？对应的安装入口与安装包也会一并移除。'))) return;
          await api('/api/artifacts/' + encodeURIComponent(id), { method: 'DELETE' });
          toast(tr('已删除产物'));
          await loaders.jobs();
          break;
        }
        case 'delete-user': {
          var name = btn.dataset.name || id;
          if (!confirm(tr('确定删除用户「') + name + tr('」？其个人配置、通知设置与登录会话将一并移除，此操作不可撤销。'))) return;
          btn.disabled = true;
          try {
            await api('/api/users/' + encodeURIComponent(id), { method: 'DELETE' });
            toast(tr('已删除用户'));
            await loaders.users();
          } catch (err) {
            btn.disabled = false;
            throw err;
          }
          break;
        }
      }
    } catch (err) { fail(err); }
  });

  // ---------- tutorial ----------
  // Bilingual, data-driven help page. Language switches reload the whole page
  // (see i18n.js), so choosing the copy from IASI18N.lang at render time keeps
  // long-form prose out of the exact-match translation dictionary.
  loaders.tutorial = async function () {
    var en = window.IASI18N && window.IASI18N.lang === 'en';
    var C = en ? {
      kicker: 'GETTING STARTED', title: 'How to use',
      lead: 'From adding a software source to installing on your iPhone, this guide walks through the full flow. Complete the steps in order — each one builds on the previous.',
      flow: ['Register', 'Add source', 'Certificate', 'Configure app', 'Install'],
      flowTail: '5 steps',
      s1: 'Sign in or create an account',
      s1p: 'You can browse the public console without an account. When you are ready to configure, use the Sign in or Register icon in the top bar. The first account to register becomes the administrator; passwords require at least 8 characters.',
      s1l: ['Already registered? Sign in with your username and password.', 'The session stays valid for one month, so you do not need to sign in on every visit.'],
      s2: 'Add a software source',
      s2p: 'Open the Sources tab and add an AltStore-format JSON feed. You can set a name, URL, refresh interval and enabled state for each source. Guests only see the built-in default source; account-added feeds stay private.',
      s2l: ['Click Run now to sync all enabled sources and create signing tasks for newly detected versions.', 'Sources use ETag + SHA256 de-duplication, so a regenerated but unchanged feed will not trigger false update notifications.', 'On first import, historical versions are not pushed — only genuinely new versions notify.'],
      s3: 'Prepare a signing certificate',
      s3p: 'Open the Certificates tab and add a certificate set. A standard re-sign needs all three: a .p12 file, its password, and a .mobileprovision profile. A p12 alone is not enough.',
      s3l: ['All three are stored with AES-256-GCM encryption; the list only shows name, creation time and whether the set is complete — never the plaintext.', 'Alternatively use ad-hoc mode when configuring an app; it needs no certificate but has limited distribution scope.'],
      s3note: 'Certificate set required',
      s3noteb: 'For normal signing you need .p12 + password + .mobileprovision. Ad-hoc mode is the only way to sign without them.',
      s4: 'Configure an app for signing',
      s4p: 'In the Apps & Config tab, find your app and expand Configure signing metadata. Set the options and save.',
      s4l: ['Enable auto-sign so new versions are signed automatically.', 'Set a display name and choose an icon source: the original feed icon, an icon from the library, or a custom URL.', 'Pick a certificate; optionally override the bundle id, set a zip level (0–9), force signing or ad-hoc mode.', 'Only apps that are both enabled and saved will get automatic signing tasks. Use Sign now to trigger one manually.'],
      s4note: 'Custom icons',
      s4noteb: 'Icons are written into the IPA via zsign -I, so the home-screen icon changes after installation too.',
      s5: 'Install on your iPhone',
      s5p: 'Once a task succeeds, the signed IPA appears in the Install tab and on the standalone /install page. Both require sign-in; signed-in users see only their own apps.',
      s5l: ['Open the install link or scan the QR code with the iPhone camera, then confirm the prompt to install.', 'Use Safari on the iOS device — desktop browsers cannot trigger installation.', 'You can add the install page to the Home Screen for one-tap access.'],
      s5note: 'HTTPS is required',
      s5noteb: 'iOS only accepts OTA manifests, IPAs and icons over trusted HTTPS. A LAN HTTP address can produce a link but the device will refuse it. Use a domain with a valid certificate in production.',
      tips: 'Good to know',
      tipsL: [
        ['Bark notifications', 'Everyone can configure their own Bark push in the Settings tab, including sound, group and a tap-through URL.'],
        ['Version retention', 'Each app keeps the latest N signed versions (configurable). Older IPAs and icons are cleaned up automatically.'],
        ['Per-user intervals', 'Source refresh intervals are configured per account and polled independently — administrators do not control everyone else.'],
        ['Install manifest', 'By default the built-in generator creates plists locally with no third-party dependency; administrators can switch modes in Settings.']
      ],
      foot: 'Need more detail? See the project README for configuration fields and the HTTP API.'
    } : {
      kicker: 'GETTING STARTED', title: '使用教程',
      lead: '从添加软件源到在 iPhone 上安装，本指南带你走完整个流程。请按顺序完成，每一步都基于上一步。',
      flow: ['注册登录', '添加订阅源', '准备证书', '配置应用', '安装到手机'],
      flowTail: '共 5 步',
      s1: '注册与登录',
      s1p: '打开控制台后可直接浏览公开内容；需要配置时再点顶部的登录或注册图标。首个注册的账号将成为管理员，密码至少 8 位。',
      s1l: ['已有账号？用用户名和密码登录即可。', '登录有效期为一个月，无需每次访问都重新登录。'],
      s2: '添加订阅源',
      s2p: '进入「订阅源」，添加 AltStore 格式的 JSON 源。每个源可分别设置名称、URL、轮询间隔与启用状态。游客只能看到系统内置的默认源，其他账号添加的源不会展示。',
      s2l: ['点击「立即执行」会同步所有启用的源，并为检测到的新版本创建签名任务。', '源使用 ETag + SHA256 双重去重，内容未变时不会误报新版本。', '首次导入某个源时不会推送历史版本，只有之后真正新增的版本才会提醒。'],
      s3: '准备签名证书',
      s3p: '进入「证书」添加证书。常规重签名需要三件套：.p12 文件、证书密码和 .mobileprovision 描述文件，仅有 p12 无法完成签名。',
      s3l: ['三者均以 AES-256-GCM 加密存储，列表只显示名称、创建时间与是否完整，不会返回明文。', '也可以在配置应用时使用 ad-hoc 模式，无需证书，但适用范围有限。'],
      s3note: '证书三件套',
      s3noteb: '常规签名需要 .p12 + 密码 + .mobileprovision。只有 ad-hoc 模式可以不用证书。',
      s4: '配置应用签名',
      s4p: '在「应用与配置」中找到你的应用，展开「配置签名元数据」，设置好选项后保存。',
      s4l: ['勾选「启用自动签名」，检测到新版本时才会自动重签名。', '设置显示名称，并选择图标来源：保持 IPA 原图标、图标库或自定义 URL。', '选择证书；可选覆盖包名、设置压缩级别（0–9）、强制签名或 ad-hoc 模式。', '只有「已启用 + 已保存配置」的应用才会自动创建签名任务；也可点「立即签名」手动触发。'],
      s4note: '自定义图标',
      s4noteb: '自定义图标会通过 zsign -I 写入 IPA，因此安装到设备后的桌面图标也会改变。',
      s5: '安装到 iPhone',
      s5p: '任务成功后，签名后的 IPA 会出现在「安装」标签页和独立的 /install 页面，两者都需登录并按账号隔离，只显示当前账号的应用。',
      s5l: ['打开安装链接，或用 iPhone 相机扫描二维码，在提示中确认安装。', '请使用 iOS 设备的 Safari 打开，桌面浏览器点击不会触发安装。', '可以把安装页添加到主屏幕，方便一键打开。'],
      s5note: '必须使用 HTTPS',
      s5noteb: 'iOS 仅接受受信任 HTTPS 提供的 manifest、IPA 与图标。局域网 HTTP 地址虽能生成链接，但设备会拒绝安装；生产环境请配置域名与证书。',
      tips: '补充说明',
      tipsL: [
        ['Bark 通知', '每位用户都能在「设置中心」独立配置自己的 Bark 推送，包括声音、分组与跳转 URL。'],
        ['版本保留', '每个应用保留最近 N 个签名版本（可配置），超出的 IPA 与图标会自动清理。'],
        ['独立刷新间隔', '订阅源刷新间隔按账号独立配置、独立轮询，管理员不控制其他人的设置。'],
        ['安装清单', '默认由内置生成器在本地生成 plist，不依赖第三方；管理员可在设置中心切换模式。']
      ],
      foot: '更多细节（配置字段与 HTTP API）请参阅项目 README。'
    };

    function step(n, title, para, list, note) {
      var h = '<section class="tut-section"><h3><span class="tut-num">' + n + '</span>' + esc(title) + '</h3>';
      h += '<div class="tut-card"><p>' + para + '</p>';
      if (list && list.length) {
        h += '<ul>' + list.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>';
      }
      if (note) {
        h += '<div class="tut-note' + (note.warn ? ' warn' : '') + '"><span class="tut-note-ico">' + (note.warn ? '⚠' : 'ⓘ') +
          '</span><span><b>' + esc(note.title) + '：</b>' + note.body + '</span></div>';
      }
      return h + '</div></section>';
    }

    var flow = C.flow.map(function (t, i) {
      return (i ? '<i>→</i>' : '') + '<span><b>' + (i + 1) + '</b>' + esc(t) + '</span>';
    }).join('');

    $('#panel-tutorial').innerHTML =
      '<div class="tutorial">' +
        '<section class="tut-hero">' +
          '<p class="section-kicker">' + esc(C.kicker) + '</p>' +
          '<h2>' + esc(C.title) + '</h2>' +
          '<p>' + esc(C.lead) + '</p>' +
          '<div class="tut-flow">' + flow + '<i>· ' + esc(C.flowTail) + '</i></div>' +
        '</section>' +
        step(1, C.s1, esc(C.s1p), C.s1l.map(esc)) +
        step(2, C.s2, esc(C.s2p), C.s2l.map(esc)) +
        step(3, C.s3, esc(C.s3p), C.s3l.map(esc),
          { title: C.s3note, body: esc(C.s3noteb), warn: true }) +
        step(4, C.s4, esc(C.s4p), C.s4l.map(esc),
          { title: C.s4note, body: esc(C.s4noteb) }) +
        step(5, C.s5, esc(C.s5p), C.s5l.map(esc),
          { title: C.s5note, body: esc(C.s5noteb), warn: true }) +
        '<section class="tut-section"><h3><span class="tut-num">✓</span>' + esc(C.tips) + '</h3>' +
          '<div class="tut-grid2">' + C.tipsL.map(function (kv) {
            return '<div class="tut-card"><dl class="tut-kv"><dt>' + esc(kv[0]) + '</dt><dd>' + esc(kv[1]) + '</dd></dl></div>';
          }).join('') + '</div>' +
        '</section>' +
        '<p class="tut-foot">' + esc(C.foot) + '</p>' +
      '</div>';
  };

  // ---------- boot ----------
  (async function boot() {
    // Bind auth forms unconditionally: a form that is visible for any reason
    // must never fall back to a native GET submit.
    bindAuth();
    bindQrDialog();
    bindIconDialog();
    bindDetailDialog();
    bindLogDialog();
    // A 401 here is the normal guest path, not an error: the console is
    // browseable without an account, but account-scoped tabs stay hidden.
    try { me = await api('/api/me'); } catch (e) { me = null; }
    $('#app').hidden = false;
    // Only the account name is shown; repeating the role produced "admin · admin".
    if (me) $('#who').textContent = me.username;
    // Guest-hidden tabs are the account-scoped ones. Admin tabs stay hidden
    // for ordinary signed-in users as before.
    var guestTabs = ['certs', 'jobs', 'settings', 'logs', 'users'];
    $$('.tab').forEach(function (b) {
      var hide = me
        ? (b.dataset.role === 'admin' && me.role !== 'admin')
        : guestTabs.indexOf(b.dataset.tab) >= 0;
      b.hidden = hide;
      b.style.display = hide ? 'none' : '';
    });
    $('#who').hidden = !me;
    $('#logout').hidden = !me;
    $('#loginBtn').hidden = !!me;
    $('#registerBtn').hidden = !!me;
    try { pub = await api('/api/config/public'); } catch (e) { pub = {}; }
    // Anchor the live uptime display to the value reported at boot.
    uptimeBase = Number(pub.uptime_seconds) || 0;
    uptimeAnchor = Date.now();
    applySiteTitle(pub.site_title);
    if (pub.version) {
      var badge = $('#app-version');
      if (badge) badge.textContent = pub.version;
    }
    $('#loginBtn').onclick = function () { openAuth('login'); };
    $('#registerBtn').onclick = function () { openAuth('register'); };
    $('#logout').onclick = async function () {
      await api('/api/auth/logout', json('POST', {}));
      location.reload();
    };
    $$('.tab').forEach(function (b) {
      b.onclick = function () { switchTab(b.dataset.tab); };
    });
    // Clicking the top-left brand/logo returns to the home (overview) tab.
    var brand = $('.topbar .brand');
    if (brand) {
      brand.setAttribute('role', 'link');
      brand.setAttribute('tabindex', '0');
      brand.setAttribute('title', tr('返回首页'));
      brand.style.cursor = 'pointer';
      var goHome = function () { switchTab('overview'); };
      brand.addEventListener('click', goHome);
      brand.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
      });
    }
    var initialTab = 'overview';
    try {
      var remembered = sessionStorage.getItem('ias-active-tab');
      var match = remembered && $$('.tab').filter(function (b) {
        return b.dataset.tab === remembered && !b.hidden;
      })[0];
      if (match) initialTab = remembered;
    } catch (e) { /* storage may be unavailable */ }
    await switchTab(initialTab);
    // Keep the overview uptime stat ticking without re-fetching the API.
    setInterval(function () {
      var el = $('#uptime-value');
      if (el) el.textContent = formatUptime(currentUptime());
    }, 1000);
  })();
})();
