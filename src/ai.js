/* 实时搜索、GitHub 私有仓库多端同步面板、本地带图备份与本机扩展设置。 */
window.StudyAI = {
  create({ root, escape: esc, library, snapshot, restoreSnapshot, updateSnapshotSilently, navigate, closeSettings }) {
    const localFile = location.protocol === 'file:';
    let settings = { nickname: '我', active: null, configs: [] };
    let service = localFile ? 'offline' : 'loading';
    let notice = '', error = '', busy = false;
    let query = '', searchOpen = false, syncPopoverOpen = false;
    let editing = null, removing = null, importing = null;
    let cloudConfirmPull = null, clearingGithub = false, editingGithub = false;
    let ghDraft = { repo: 'llongteng/study-notebook-data', token: '', deviceLabel: '' };
    let configKeyDraft = '', connecting = false;
    let refresh = () => {};

    const el = selector => root.querySelector(selector);
    const cloud = () => window.StudyCloud;
    const storage = () => window.StudyStorage;

    function cloudState() {
      const c = cloud();
      if (!c) {
        return {
          status: 'need-config', configured: false, repo: '', branch: '', tokenMask: '',
          config: { repo: '', branch: '', token: '', deviceLabel: '' }, meta: {},
        };
      }
      return c.state();
    }

    function fillGhDraftFromConfig() {
      const st = cloudState();
      ghDraft.repo = st.config.repo || 'llongteng/study-notebook-data';
      ghDraft.deviceLabel = st.config.deviceLabel || '';
      ghDraft.token = '';
    }

    function autoCommitDraftIfNeeded() {
      if (ghDraft.token && ghDraft.token.trim() && cloud()) {
        cloud().setConfig({ repo: ghDraft.repo, token: ghDraft.token, deviceLabel: ghDraft.deviceLabel });
        fillGhDraftFromConfig();
        editingGithub = false;
      }
    }

    function draw() {
      syncHeaderWidgets();
      if (root.dataset.module === 'settings') {
        refresh();
        if (editing && el('#sa-config-key')) el('#sa-config-key').value = configKeyDraft;
        if (el('#sa-gh-token')) el('#sa-gh-token').value = ghDraft.token;
      } else {
        syncSearch();
      }
    }

    async function reconnect(silent = false) {
      if (localFile || connecting || busy) return;
      connecting = true;
      if (!silent) { service = 'loading'; error = ''; draw(); }
      try {
        settings = await request('/api/settings');
        service = 'ready';
      } catch (_) {
        service = 'offline';
      } finally {
        connecting = false;
        draw();
      }
    }

    async function request(path, body) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      try {
        const response = await fetch(path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Study-Client': 'local' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '请求未成功，请重试。');
        return data;
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('请求超时，请稍后重试。');
        if (e instanceof TypeError) {
          service = 'offline';
          throw new Error('本机服务未连接。若需管理本机 API Key，请双击「启动学习簿.command」后重试。');
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }

    function syncHeaderWidgets() {
      const dot = el('#sa-sync-dot');
      const pop = el('#sa-sync-popover');
      const st = cloudState();
      if (dot) dot.classList.toggle('online', !!st.configured);
      if (!pop) return;
      pop.hidden = !syncPopoverOpen;
      if (!syncPopoverOpen) return;

      const fmt = ts => ts
        ? new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        : '尚未同步';

      if (st.configured) {
        pop.innerHTML = `
          <p><strong>${esc(st.repo)}</strong><br>上次同步：${esc(fmt(st.meta?.lastSyncedAt))}<br><span style="font-size:11px">同步时请打开代理，平时记录无需开启</span></p>
          ${error ? `<div class="sa-error" style="margin-bottom:8px">${esc(error)}</div>` : ''}
          ${notice ? `<div class="sa-notice" style="margin-bottom:8px">${esc(notice)}</div>` : ''}
          <div class="sa-sync-popover-actions">
            <button type="button" class="sa-btn-primary" data-sa-action="cloud-upload" ${busy ? 'disabled' : ''}>${busy ? '同步中…' : '上传到 GitHub'}</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cloud-pull" ${busy ? 'disabled' : ''}>从 GitHub 拉取</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="open-settings">同步设置</button>
          </div>
        `;
      } else {
        pop.innerHTML = `
          <p>平时离线免代理秒开；配置 GitHub 私有仓库后，打开代理即可一键同步多端大纲与错题截图。</p>
          <div class="sa-sync-popover-actions">
            <button type="button" class="sa-btn-primary" data-sa-action="open-settings">去配置 GitHub 同步</button>
          </div>
        `;
      }
    }

    function syncSearch() {
      const dropdown = el('#sa-search-results');
      const input = el('#sa-quick-query');
      if (!dropdown || !input) return;
      if (document.activeElement !== input) input.value = query;
      const q = query.trim().toLocaleLowerCase();
      if (!searchOpen || !q) {
        dropdown.hidden = true;
        dropdown.innerHTML = '';
        return;
      }
      const keywords = q.split(/\s+/).filter(Boolean);
      const docs = library();
      const hits = docs.filter(d => keywords.every(k => (d.title + ' ' + d.sub + ' ' + d.content).toLocaleLowerCase().includes(k))).slice(0, 12);
      dropdown.hidden = false;
      dropdown.innerHTML = hits.length
        ? hits.map(d => `
            <button type="button" class="sa-hit" data-sa-open="${esc(d.id)}">
              <span class="sa-hit-title">${esc(d.title)}</span>
              <span class="sa-hit-sub">${esc(d.sub)}</span>
            </button>
          `).join('')
        : `<div class="sa-search-empty">未找到匹配内容</div>`;
    }

    function validateBackup(data) {
      const s = data?.snapshot || data;
      const p = s?.privateContent;
      const validText = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 80;
      if (!p || !Array.isArray(p.subjects) || !p.subjects.length || !p.subjects.every(validText) || new Set(p.subjects).size !== p.subjects.length) {
        throw new Error('备份文件缺少有效的科目目录。');
      }
      if (!Array.isArray(p.topics) || !p.topics.every(t => t && /^[a-zA-Z0-9_-]+$/.test(t.id) && validText(t.name) && p.subjects.includes(t.subject)) || new Set(p.topics.map(t => t.id)).size !== p.topics.length) {
        throw new Error('备份文件缺少有效的章节目录。');
      }
      if (!Array.isArray(p.notes) || !p.notes.every(n => n && /^[a-zA-Z0-9_-]+$/.test(n.id) && typeof n.title === 'string' && typeof n.body === 'string' && p.topics.some(t => t.id === n.topic))) {
        throw new Error('备份文件中的知识点记录格式不正确。');
      }
      if (p.wrongs !== undefined) {
        if (!Array.isArray(p.wrongs) || !p.wrongs.every(w => w && /^[a-zA-Z0-9_-]+$/.test(w.id) && typeof w.noteId === 'string' && typeof w.reason === 'string')) {
          throw new Error('备份文件中的错题记录格式不正确。');
        }
      }
      return { snapshot: s, images: (data && typeof data.images === 'object' && data.images) ? data.images : (data?.inlineImages || null) };
    }

    function messagesHtml() {
      return (error ? `<div class="sa-error" role="alert">${esc(error)}</div>` : '') +
        (notice ? `<div class="sa-notice" role="status">${esc(notice)}</div>` : '');
    }

    function githubCardHtml() {
      const st = cloudState();
      const meta = st.meta || {};
      const fmt = ts => ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '尚未同步';

      let syncOpsHtml = '';
      if (st.configured) {
        syncOpsHtml = `
          <div class="sa-status-box">
            <strong>已持久保存：${esc(st.repo)}（Token ${esc(st.tokenMask)} 已记住，无需重复填写）</strong>
            <span>最近同步：${esc(fmt(meta.lastSyncedAt))} · 本地改动：${esc(fmt(meta.lastLocalEditAt))}</span>
          </div>
          <div class="sa-actions">
            <button type="button" class="sa-btn-primary" data-sa-action="cloud-upload" ${busy ? 'disabled' : ''}>${busy ? '正在同步…' : '上传到 GitHub（含错题截图）'}</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cloud-pull" ${busy ? 'disabled' : ''}>从 GitHub 拉取</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cloud-test" ${busy ? 'disabled' : ''}>测试连接</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cloud-toggle-edit" ${busy ? 'disabled' : ''}>${editingGithub ? '收起参数' : '修改仓库 / Token'}</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cloud-ask-clear" ${busy ? 'disabled' : ''}>清除</button>
          </div>
        `;
        if (clearingGithub) {
          syncOpsHtml += `
            <div class="sa-confirm-box">
              <div>确认清除当前设备上保存的 GitHub 仓库与 Token？（本地学习记录与云端仓库文件均不会删除）</div>
              <div class="sa-actions">
                <button type="button" class="sa-btn-primary" data-sa-action="cloud-confirm-clear">确认清除</button>
                <button type="button" class="sa-btn-secondary" data-sa-action="cloud-cancel-clear">取消</button>
              </div>
            </div>
          `;
        }
        if (cloudConfirmPull) {
          const conf = cloudConfirmPull.conflict || {};
          const tip = conf.bothChanged ? '本地和 GitHub 云端都有新改动' : (conf.localNewer ? '当前设备本地修改时间比云端更新' : '将用 GitHub 云端数据覆盖当前设备');
          syncOpsHtml += `
            <div class="sa-confirm-box">
              <div><strong>${esc(tip)}</strong>（云端存档来自：${esc(conf.cloudDevice || '未知设备')}）。确认用云端版本覆盖本地吗？</div>
              <div class="sa-actions">
                <button type="button" class="sa-btn-primary" data-sa-action="cloud-confirm-pull">确认覆盖并拉取</button>
                <button type="button" class="sa-btn-secondary" data-sa-action="cloud-cancel-pull">取消</button>
              </div>
            </div>
          `;
        }
      }

      const showForm = !st.configured || editingGithub;
      return `
        <section class="sa-card">
          <h2>GitHub 私有仓库同步（手机 / iPad / 电脑 · 永久免费）</h2>
          <p class="sa-section-desc">仓库与 Token 保存一次后永久记住在本设备本地数据库中（注意：Safari 浏览器与「主屏幕图标」在苹果系统中是两个独立空间，固定用一个入口即可）。平时记录<strong>无需开启梯子</strong>，同步时再开。</p>
          ${syncOpsHtml}
          ${showForm ? `<form id="sa-github-config-form" class="sa-form-grid" style="${st.configured ? 'margin-top:16px;padding-top:16px;border-top:1px solid var(--nb-border)' : ''}">
            <div class="sa-field">
              <label for="sa-gh-repo">存放数据的 GitHub 仓库（已默认填好）</label>
              <input id="sa-gh-repo" name="repo" value="${esc(ghDraft.repo)}" placeholder="llongteng/study-notebook-data" autocomplete="off" required>
            </div>
            <div class="sa-field">
              <label for="sa-gh-token">GitHub Personal Access Token${st.configured ? `（已保存 ${esc(st.tokenMask)}，留空保持不变）` : '（粘贴一次即永久记住）'}</label>
              <input id="sa-gh-token" name="token" type="password" autocomplete="new-password" spellcheck="false" placeholder="${st.configured ? '如需更换再粘贴新 Token' : '粘贴你的 github_pat_... 专属 Token'}" ${st.configured ? '' : 'required'}>
            </div>
            <div class="sa-field">
              <label for="sa-gh-device">当前设备名称</label>
              <input id="sa-gh-device" name="deviceLabel" value="${esc(ghDraft.deviceLabel)}" placeholder="电脑 / iPad / 手机" autocomplete="off">
            </div>
            <div class="sa-actions" style="margin-top:2px">
              <button type="submit" class="sa-btn-primary" ${busy ? 'disabled' : ''}>保存并记住</button>
            </div>
          </form>` : ''}
        </section>
      `;
    }

    function configFormHtml() {
      if (!editing) return '';
      return `
        <form id="sa-config-form" class="sa-form-grid" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--nb-border)">
          <h3>${editing.id ? '修改 API 配置' : '添加 API 配置'}</h3>
          <div class="sa-field"><label for="sa-config-name">配置名称</label><input id="sa-config-name" name="name" maxlength="60" value="${esc(editing.name || '')}" placeholder="例如：个人 DeepSeek" required></div>
          <div class="sa-field"><label for="sa-config-model">模型名称</label><input id="sa-config-model" name="model" list="sa-models" maxlength="100" value="${esc(editing.model || 'deepseek-flash')}" required><datalist id="sa-models"><option value="deepseek-flash"></option><option value="deepseek-chat"></option></datalist></div>
          <div class="sa-field"><label for="sa-config-key">API Key${editing.id ? '（留空保留原密钥）' : ''}</label><input id="sa-config-key" name="key" type="password" autocomplete="new-password" spellcheck="false" maxlength="500" placeholder="${editing.id ? '已保存 ' + esc(editing.keyMask) : '粘贴 DeepSeek API Key'}" ${editing.id ? '' : 'required'}></div>
          <div class="sa-actions">
            <button type="submit" class="sa-btn-primary" ${busy ? 'disabled' : ''}>保存配置</button>
            <button type="button" class="sa-btn-secondary" data-sa-action="cancel-config">取消</button>
          </div>
        </form>
      `;
    }

    function localServiceCardHtml() {
      const canEditLocal = service === 'ready' && !settings.readOnly;
      return `
        <details class="sa-card sa-advanced" ${editing || removing ? 'open' : ''}>
          <summary>
            <span>本机服务与扩展设置（可选）</span>
            <span style="font-size:11px">展开 ▾</span>
          </summary>
          <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--nb-border)">
            ${service !== 'ready' ? `<p class="sa-disclosure" style="margin-top:0;margin-bottom:12px">当前为纯前端网页运行模式（无需启动本机 Python 服务即可正常学习与 GitHub 同步；本机服务仅用于在本机保存扩展 API Key）。${localFile ? '' : '<button type="button" class="sa-btn-secondary" style="margin-left:8px;padding:3px 9px;min-height:26px" data-sa-action="reconnect">连接本机服务</button>'}</p>` : ''}
            <form id="sa-profile-form" class="sa-form-grid" style="margin-top:0;margin-bottom:18px">
              <div class="sa-field"><label for="sa-nickname">本机昵称</label><input id="sa-nickname" name="nickname" value="${esc(settings.nickname)}" maxlength="30" required ${!canEditLocal ? 'disabled' : ''}></div>
              <div class="sa-actions" style="margin-top:0"><button type="submit" class="sa-btn-secondary" ${busy || !canEditLocal ? 'disabled' : ''}>保存昵称</button></div>
            </form>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">
              <strong style="font-size:13px">DeepSeek API 配置</strong>
              <button type="button" class="sa-btn-secondary" data-sa-action="add-config" ${busy || !canEditLocal ? 'disabled' : ''}>＋ 添加配置</button>
            </div>
            <div>
              ${settings.configs.map(c => `
                <div class="sa-config-item">
                  <div>
                    <strong>${esc(c.name)}</strong>${settings.active === c.id ? '<span class="sa-badge">使用中</span>' : ''}
                    <div style="color:var(--nb-muted);margin-top:2px">${esc(c.model)} · ${esc(c.keyMask)}</div>
                  </div>
                  <div class="sa-actions" style="margin-top:0">
                    <button type="button" class="sa-btn-secondary" data-sa-action="activate" data-sa-id="${c.id}" ${busy || settings.active === c.id ? 'disabled' : ''}>启用</button>
                    <button type="button" class="sa-btn-secondary" data-sa-action="test" data-sa-id="${c.id}" ${busy ? 'disabled' : ''}>测试</button>
                    <button type="button" class="sa-btn-secondary" data-sa-action="edit-config" data-sa-id="${c.id}" ${busy ? 'disabled' : ''}>修改</button>
                    <button type="button" class="sa-btn-secondary" data-sa-action="remove" data-sa-id="${c.id}" ${busy ? 'disabled' : ''}>移除</button>
                  </div>
                  ${removing === c.id ? `
                    <div class="sa-confirm-box" style="width:100%">
                      <span>确认移除「${esc(c.name)}」？</span>
                      <button type="button" class="sa-btn-primary" style="margin-left:8px" data-sa-action="confirm-remove" data-sa-id="${c.id}">确认移除</button>
                      <button type="button" class="sa-btn-secondary" style="margin-left:6px" data-sa-action="cancel-remove">取消</button>
                    </div>
                  ` : ''}
                </div>
              `).join('') || `<p class="sa-disclosure">暂无本机 API 配置。</p>`}
            </div>
            ${configFormHtml()}
          </div>
        </details>
      `;
    }

    function settingsView() {
      return `
        <div class="sa-page">
          <div class="sa-back-row">
            <button type="button" class="nb-text-btn" data-sa-action="close-settings">← 返回学习簿</button>
          </div>
          <div class="sa-heading">
            <h1>设置与多端同步</h1>
            <p>平时免梯子本地离线秒开；需要同步时开启代理即可通过 GitHub 同步所有大纲与错题截图。</p>
          </div>
          ${messagesHtml()}
          ${githubCardHtml()}
          <section class="sa-card">
            <h2>本地数据备份（含错题截图）</h2>
            <p class="sa-section-desc">将全部科目章节、知识点总结、错题截图与错因打包导出为单个 JSON 文件，不含任何密钥或 Token，可随时离线导入恢复。</p>
            <div class="sa-actions">
              <button type="button" class="sa-btn-secondary" data-sa-action="export" ${busy ? 'disabled' : ''}>导出完整备份</button>
              <label class="sa-btn-secondary sa-import-label">导入备份文件<input type="file" id="sa-import" accept="application/json,.json"></label>
              <button type="button" class="sa-btn-secondary" data-sa-action="force-reload-app" ${busy ? 'disabled' : ''}>刷新应用版本</button>
            </div>
            ${importing ? `
              <div class="sa-confirm-box">
                <div>已读取备份文件，导入将替换当前设备上的学习记录。是否继续？</div>
                <div class="sa-actions">
                  <button type="button" class="sa-btn-primary" data-sa-action="confirm-import">确认导入</button>
                  <button type="button" class="sa-btn-secondary" data-sa-action="cancel-import">取消</button>
                </div>
              </div>
            ` : ''}
          </section>
          ${localServiceCardHtml()}
        </div>
      `;
    }

    function showToast(msg) {
      const fb = root.querySelector('#sc-feedback');
      if (!fb || !msg) return;
      fb.textContent = msg;
      setTimeout(() => { if (fb.textContent === msg) fb.textContent = ''; }, 3200);
    }

    async function action(task) {
      if (busy) return;
      busy = true; error = ''; notice = ''; draw();
      try { await task(); } catch (e) {
        error = e.message || '操作失败，请重试。';
        showToast(error);
      }
      finally { busy = false; draw(); }
    }

    async function applyPulledData(validatedSnapshot, cloudDoc) {
      if (cloud()) {
        await cloud().hydrateCloudImages(cloudDoc, validatedSnapshot);
        cloud().markPulled(cloudDoc);
      }
      restoreSnapshot(validatedSnapshot);
      cloudConfirmPull = null;
    }

    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (searchOpen) { searchOpen = false; syncSearch(); }
        if (syncPopoverOpen) { syncPopoverOpen = false; syncHeaderWidgets(); }
      }
    });

    document.addEventListener('click', event => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const searchWrap = el('.sa-search-wrap');
      const syncWrap = el('.sa-sync-wrap');
      if (searchOpen && searchWrap && !path.includes(searchWrap) && !searchWrap.contains(event.target)) {
        searchOpen = false;
        syncSearch();
      }
      if (syncPopoverOpen && syncWrap && !path.includes(syncWrap) && !syncWrap.contains(event.target)) {
        syncPopoverOpen = false;
        syncHeaderWidgets();
      }
    });

    root.addEventListener('input', event => {
      const id = event.target.id;
      if (id === 'sa-quick-query') {
        query = event.target.value;
        searchOpen = !!query.trim();
        syncSearch();
        return;
      }
      if (editing && id === 'sa-config-name') editing.name = event.target.value;
      if (editing && id === 'sa-config-model') editing.model = event.target.value;
      if (editing && id === 'sa-config-key') configKeyDraft = event.target.value;
      if (id === 'sa-gh-repo') ghDraft.repo = event.target.value;
      if (id === 'sa-gh-token') ghDraft.token = event.target.value;
      if (id === 'sa-gh-device') ghDraft.deviceLabel = event.target.value;
    });

    root.addEventListener('focusin', event => {
      if (event.target.id === 'sa-quick-query' && query.trim()) {
        searchOpen = true;
        syncSearch();
      }
    });

    root.addEventListener('change', async event => {
      if (event.target.id === 'sa-import' && event.target.files[0]) {
        try {
          const file = event.target.files[0];
          if (file.size > 50_000_000) throw new Error('备份文件超过 50MB。');
          importing = validateBackup(JSON.parse(await file.text()));
          error = ''; notice = '';
        } catch (e) {
          error = e.message || '无法读取备份文件。';
          importing = null;
        }
        event.target.value = '';
        draw();
      }
    });

    root.addEventListener('submit', event => {
      const id = event.target.id || '';
      if (!id.startsWith('sa-')) return;
      event.preventDefault();
      if (id === 'sa-quick-form') {
        searchOpen = !!query.trim();
        syncSearch();
        return;
      }
      if (id === 'sa-config-form') {
        const data = Object.fromEntries(new FormData(event.target));
        if (editing.id) data.id = editing.id;
        action(async () => {
          settings = await request('/api/settings/config', data);
          editing = null; configKeyDraft = '';
          notice = 'API 配置已保存。';
        });
      }
      if (id === 'sa-profile-form') {
        const data = Object.fromEntries(new FormData(event.target));
        action(async () => {
          settings = await request('/api/settings/profile', data);
          notice = '昵称已保存。';
        });
      }
      if (id === 'sa-github-config-form') {
        const data = Object.fromEntries(new FormData(event.target));
        action(async () => {
          if (!cloud()) throw new Error('同步模块未加载。');
          cloud().setConfig(data);
          fillGhDraftFromConfig();
          clearingGithub = false;
          editingGithub = false;
          notice = '仓库与 Token 已持久记住在本设备，以后无需重复填写！';
          showToast(notice);
        });
      }
    });

    root.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const d = button.dataset;

      if (d.saOpen) {
        searchOpen = false;
        query = '';
        syncSearch();
        navigate(d.saOpen);
        return;
      }

      const a = d.saAction;
      const id = d.saId;
      if (!a) return;
      error = ''; notice = '';

      if (a === 'toggle-sync-popover') {
        syncPopoverOpen = !syncPopoverOpen;
        syncHeaderWidgets();
        return;
      }
      if (a === 'open-settings') {
        syncPopoverOpen = false;
        syncHeaderWidgets();
        navigate('SETTINGS');
        return;
      }
      if (a === 'close-settings') {
        closeSettings();
        return;
      }
      if (a === 'reconnect') { reconnect(); return; }
      if (a === 'add-config') { editing = {}; configKeyDraft = ''; }
      else if (a === 'edit-config') { editing = { ...settings.configs.find(c => c.id === id) }; configKeyDraft = ''; }
      else if (a === 'cancel-config') { editing = null; configKeyDraft = ''; }
      else if (a === 'remove') removing = id;
      else if (a === 'cancel-remove') removing = null;
      else if (a === 'activate') {
        return action(async () => {
          settings = await request('/api/settings/activate', { id });
          notice = '已切换当前 API 配置。';
        });
      } else if (a === 'test') {
        return action(async () => {
          notice = (await request('/api/settings/test', { id })).message;
        });
      } else if (a === 'confirm-remove') {
        return action(async () => {
          settings = await request('/api/settings/remove', { id });
          removing = null; editing = null; configKeyDraft = '';
          notice = '已移除该配置。';
        });
      } else if (a === 'export') {
        return action(async () => {
          const snap = snapshot();
          const wrongs = snap?.privateContent?.wrongs || [];
          const imageIds = wrongs.map(w => w.imageId).filter(Boolean);
          const images = storage() ? await storage().exportImagesMap(imageIds) : {};
          const blob = new Blob([JSON.stringify({ version: 2, snapshot: snap, images }, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = '学习簿备份-' + new Date().toISOString().slice(0, 10) + '.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          notice = '完整备份（含错题截图）已导出。';
        });
      } else if (a === 'confirm-import') {
        return action(async () => {
          if (!importing) return;
          if (importing.images && storage()) {
            await storage().importImagesMap(importing.images);
          }
          restoreSnapshot(importing.snapshot);
          importing = null;
          if (cloud()) cloud().touchLocal();
          notice = '学习记录与错题截图已导入。';
        });
      } else if (a === 'cancel-import') {
        importing = null;
      } else if (a === 'cloud-toggle-edit') {
        editingGithub = !editingGithub;
      } else if (a === 'cloud-test') {
        return action(async () => {
          if (!cloud()) throw new Error('同步模块未加载。');
          autoCommitDraftIfNeeded();
          const info = await cloud().testConnection();
          notice = `连接成功：${info.fullName}（${info.isPrivate ? '私有仓库' : '公开仓库'}，读写正常）。`;
          showToast(notice);
        });
      } else if (a === 'cloud-ask-clear') {
        clearingGithub = true;
      } else if (a === 'cloud-cancel-clear') {
        clearingGithub = false;
      } else if (a === 'cloud-confirm-clear') {
        if (cloud()) cloud().clearConfig();
        fillGhDraftFromConfig();
        clearingGithub = false;
        editingGithub = false;
        cloudConfirmPull = null;
        notice = '已清除此设备上的 GitHub 同步配置。';
      } else if (a === 'force-reload-app') {
        return action(async () => {
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map(r => r.unregister()));
          }
          if (typeof caches !== 'undefined') {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
          }
          location.replace(location.pathname + '?v=' + Date.now());
        });
      } else if (a === 'cloud-upload') {
        return action(async () => {
          if (!cloud()) throw new Error('同步模块未加载。');
          autoCommitDraftIfNeeded();
          const res = await cloud().uploadSnapshot(snapshot());
          if (res?.snapshot && updateSnapshotSilently) {
            updateSnapshotSilently(res.snapshot);
          }
          syncPopoverOpen = false;
          notice = '已同步上传至 GitHub 仓库。';
          showToast(notice);
        });
      } else if (a === 'cloud-pull') {
        return action(async () => {
          if (!cloud()) throw new Error('同步模块未加载。');
          autoCommitDraftIfNeeded();
          const res = await cloud().pullSnapshot();
          const validated = validateBackup(res.cloudDoc.payload || { snapshot: res.snapshot });
          if (res.conflict.needsConfirm) {
            syncPopoverOpen = false;
            cloudConfirmPull = { snapshot: validated.snapshot, cloudDoc: res.cloudDoc, conflict: res.conflict };
            if (root.dataset.module !== 'settings') navigate('SETTINGS');
            notice = '本地与 GitHub 云端存在差异，请确认是否覆盖。';
            return;
          }
          await applyPulledData(validated.snapshot, res.cloudDoc);
          syncPopoverOpen = false;
          notice = '已从 GitHub 拉取最新大纲与错题截图。';
          showToast(notice);
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {});
          }
        });
      } else if (a === 'cloud-confirm-pull') {
        return action(async () => {
          if (!cloudConfirmPull) throw new Error('没有待确认的云端数据。');
          await applyPulledData(cloudConfirmPull.snapshot, cloudConfirmPull.cloudDoc);
          notice = '已用 GitHub 云端数据更新当前设备。';
          showToast(notice);
        });
      } else if (a === 'cloud-cancel-pull') {
        cloudConfirmPull = null;
      }
      draw();
    });

    return {
      view: () => settingsView(),
      syncSearch,
      syncHeaderWidgets,
      refreshConfig() {
        fillGhDraftFromConfig();
        draw();
      },
      init(render) {
        refresh = render;
        // 仅在本机/内网环境静默探测本机 Python 服务，线上 GitHub Pages 打开时零后台请求
        if (!localFile && (location.hostname === '127.0.0.1' || location.hostname === 'localhost' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname))) {
          reconnect(true);
        } else {
          service = 'offline';
        }
        fillGhDraftFromConfig();
        syncHeaderWidgets();
        window.addEventListener('focus', () => {
          if (service === 'offline' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
            reconnect(true);
          }
        });
      },
    };
  },
};
