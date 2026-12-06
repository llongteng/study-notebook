/* GitHub 私有仓库同步引擎：平时免梯子纯本地离线使用，开启网络/代理后一键增量同步大纲与错题截图。 */
window.StudyCloud = (() => {
  const SCHEMA_VERSION = 2;
  const SNAPSHOT_PATH = 'notebook/snapshot.json';
  const IMAGES_DIR = 'notebook/images/';
  const META_KEY = 'study-notebook:github-meta-v1';
  const CFG_KEY = 'study-notebook:github-config-v1';
  const DEFAULT_REPO = 'llongteng/study-notebook-data';
  const API_BASE = 'https://api.github.com';

  function loadJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; } catch (_) { return fallback; }
  }
  function saveJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }

  function normalizeRepo(raw) {
    let s = String(raw || '').trim();
    s = s.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    const parts = s.split('/').filter(Boolean);
    if (parts.length >= 2) return parts[0] + '/' + parts[1];
    return s;
  }

  function defaultDeviceLabel() {
    const ua = navigator.userAgent || '';
    if (/iPad|Tablet/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone|Android.+Mobile/i.test(ua)) return '手机';
    return '电脑';
  }

  function getConfig() {
    const c = loadJson(CFG_KEY, {});
    return {
      repo: normalizeRepo(c.repo || DEFAULT_REPO),
      branch: typeof c.branch === 'string' ? c.branch.trim() : '',
      token: typeof c.token === 'string' ? c.token.trim() : '',
      deviceLabel: typeof c.deviceLabel === 'string' && c.deviceLabel.trim() ? c.deviceLabel.trim() : defaultDeviceLabel(),
    };
  }

  function restorePersistedConfig(saved) {
    if (!saved || typeof saved !== 'object' || !saved.token) return;
    const cur = loadJson(CFG_KEY, {});
    if (!cur.token) {
      saveJson(CFG_KEY, {
        repo: normalizeRepo(saved.repo || DEFAULT_REPO),
        branch: String(saved.branch || '').trim(),
        token: String(saved.token || '').trim(),
        deviceLabel: String(saved.deviceLabel || defaultDeviceLabel()).trim(),
      });
    }
  }

  function setConfig(next) {
    const cur = getConfig();
    const repo = normalizeRepo(next.repo !== undefined ? next.repo : (cur.repo || DEFAULT_REPO));
    const branch = String(next.branch !== undefined ? next.branch : cur.branch).trim();
    const rawToken = String(next.token ?? '').trim();
    const token = rawToken || cur.token;
    const deviceLabel = String(next.deviceLabel ?? cur.deviceLabel ?? defaultDeviceLabel()).trim() || defaultDeviceLabel();

    if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new Error('仓库格式请填写「用户名/仓库名」，例如 llongteng/study-notebook-data。');
    }
    if (!token) {
      throw new Error('请填写 GitHub Personal Access Token。');
    }
    const merged = { repo, branch, token, deviceLabel };
    saveJson(CFG_KEY, merged);
    if (window.StudyStorage?.saveAuthConfig) {
      window.StudyStorage.saveAuthConfig(merged).catch(() => {});
    }
    return merged;
  }

  function clearConfig() {
    try { localStorage.removeItem(CFG_KEY); } catch (_) {}
    if (window.StudyStorage?.saveAuthConfig) {
      window.StudyStorage.saveAuthConfig(null).catch(() => {});
    }
  }

  function getMeta() {
    return loadJson(META_KEY, { lastLocalEditAt: 0, lastSyncedAt: 0, lastCloudUpdatedAt: 0 });
  }
  function setMeta(patch) {
    const next = { ...getMeta(), ...patch };
    saveJson(META_KEY, next);
    return next;
  }
  function touchLocal() {
    setMeta({ lastLocalEditAt: Date.now() });
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function mimeFromPath(filePath) {
    const lower = String(filePath || '').toLowerCase();
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    return 'image/jpeg';
  }

  function encodeRepoPath(repo, filePath) {
    const [owner, name] = repo.split('/');
    const segs = String(filePath).split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${segs}`;
  }

  async function ghRequest(path, { method = 'GET', body, allow404 = false } = {}) {
    const cfg = getConfig();
    if (!cfg.repo || !cfg.token) {
      throw new Error('请先在设置中填写 GitHub 仓库名与 Token。');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const resp = await fetch(API_BASE + path, {
        method,
        cache: 'no-store',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': 'Bearer ' + cfg.token,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      if (allow404 && resp.status === 404) return null;

      let data = null;
      try { data = await resp.json(); } catch (_) {}

      if (!resp.ok) {
        if (resp.status === 401) throw new Error('GitHub Token 无效或已过期，请在设置中更新 Token。');
        if (resp.status === 403) throw new Error('Token 权限不足或触发限流，请确认已开启该仓库 Contents 的 Read and write 权限。');
        if (resp.status === 404) throw new Error(`未找到仓库「${cfg.repo}」或无权访问，请检查仓库名与 Token 授权范围。`);
        if (resp.status === 409 || resp.status === 422) {
          throw new Error(data?.message ? `GitHub 同步冲突：${data.message}，请重试一次。` : 'GitHub 写入冲突，请重试一次。');
        }
        throw new Error(data?.message || `GitHub 请求失败（HTTP ${resp.status}）。`);
      }
      return data;
    } catch (e) {
      if (e.name === 'AbortError') {
        throw new Error('连接 GitHub 超时，请确认已打开代理工具（梯子）且网络畅通后重试。');
      }
      if (e instanceof TypeError) {
        throw new Error('无法连接 GitHub，请先打开代理工具（梯子）后再点同步。平时离线记录不受影响。');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function readRepoFileBase64(cfg, filePath) {
    const query = cfg.branch ? `?ref=${encodeURIComponent(cfg.branch)}` : '';
    const meta = await ghRequest(encodeRepoPath(cfg.repo, filePath) + query, { allow404: true });
    if (!meta) return null;
    if (meta.content) {
      return { sha: meta.sha, base64: String(meta.content).replace(/\s+/g, '') };
    }
    if (meta.sha) {
      const [owner, name] = cfg.repo.split('/');
      const blob = await ghRequest(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/blobs/${encodeURIComponent(meta.sha)}`);
      return { sha: meta.sha, base64: String(blob?.content || '').replace(/\s+/g, '') };
    }
    return null;
  }

  async function writeRepoFileBase64(cfg, filePath, base64Content, message, existingSha) {
    const payload = {
      message,
      content: base64Content,
      ...(cfg.branch ? { branch: cfg.branch } : {}),
      ...(existingSha ? { sha: existingSha } : {}),
    };
    return ghRequest(encodeRepoPath(cfg.repo, filePath), { method: 'PUT', body: payload });
  }

  async function testConnection() {
    const cfg = getConfig();
    const [owner, name] = cfg.repo.split('/');
    const info = await ghRequest(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
    if (info?.permissions && info.permissions.push === false) {
      throw new Error('可以读取该仓库，但当前 Token 没有写入权限（需勾选 Contents: Read and write）。');
    }
    return {
      fullName: info?.full_name || cfg.repo,
      isPrivate: !!info?.private,
      defaultBranch: info?.default_branch || 'main',
    };
  }

  async function uploadWrongImages(cfg, snapshotCopy) {
    const storage = window.StudyStorage;
    const wrongs = snapshotCopy?.privateContent?.wrongs;
    if (!storage || !Array.isArray(wrongs)) return;

    for (const w of wrongs) {
      if (!w || !w.imageId) continue;
      if (w.cloudFileId && w.cloudFileId.startsWith(IMAGES_DIR)) continue;

      const dataUrl = await storage.getImage(w.imageId);
      if (!dataUrl || !dataUrl.startsWith('data:image/')) continue;
      const comma = dataUrl.indexOf(',');
      if (comma < 0) continue;

      const rawBase64 = dataUrl.slice(comma + 1);
      const ext = storage.extOfDataUrl(dataUrl);
      const remotePath = IMAGES_DIR + w.imageId + ext;

      const query = cfg.branch ? `?ref=${encodeURIComponent(cfg.branch)}` : '';
      const existing = await ghRequest(encodeRepoPath(cfg.repo, remotePath) + query, { allow404: true });
      if (!existing) {
        await writeRepoFileBase64(cfg, remotePath, rawBase64, `sync image ${w.imageId} (${cfg.deviceLabel})`);
      }
      w.cloudFileId = remotePath;
    }
  }

  async function hydrateCloudImages(cloudDoc, snapshot) {
    const storage = window.StudyStorage;
    if (!storage) return;
    const inlineImages = cloudDoc?.payload?.inlineImages;
    if (inlineImages && typeof inlineImages === 'object') {
      await storage.importImagesMap(inlineImages);
    }

    const wrongs = snapshot?.privateContent?.wrongs;
    if (!Array.isArray(wrongs) || !wrongs.length) return;
    const cfg = getConfig();

    for (const w of wrongs) {
      if (!w?.imageId || !w?.cloudFileId || !w.cloudFileId.startsWith(IMAGES_DIR)) continue;
      const cached = await storage.getImage(w.imageId);
      if (cached && cached.startsWith('data:image/')) continue;

      try {
        const remote = await readRepoFileBase64(cfg, w.cloudFileId);
        if (remote && remote.base64) {
          const mime = mimeFromPath(w.cloudFileId);
          await storage.putImage(w.imageId, `data:${mime};base64,${remote.base64}`);
        }
      } catch (_) {
        // 单张图片失败不阻断整体大纲恢复，下次拉取可继续补齐
      }
    }
  }

  async function uploadSnapshot(snapshot) {
    if (!snapshot || !snapshot.privateContent) throw new Error('本地快照数据无效。');
    const cfg = getConfig();
    if (!cfg.repo || !cfg.token) throw new Error('请先在设置中配置 GitHub 仓库与 Token。');

    const snapshotCopy = JSON.parse(JSON.stringify(snapshot));
    await uploadWrongImages(cfg, snapshotCopy);

    const query = cfg.branch ? `?ref=${encodeURIComponent(cfg.branch)}` : '';
    const existingMeta = await ghRequest(encodeRepoPath(cfg.repo, SNAPSHOT_PATH) + query, { allow404: true });

    const updatedAt = Date.now();
    const doc = {
      schemaVersion: SCHEMA_VERSION,
      updatedAt,
      deviceLabel: cfg.deviceLabel,
      payload: { version: 2, snapshot: snapshotCopy },
    };

    const jsonText = JSON.stringify(doc, null, 2);
    await writeRepoFileBase64(
      cfg,
      SNAPSHOT_PATH,
      utf8ToBase64(jsonText),
      `sync study notebook from ${cfg.deviceLabel}`,
      existingMeta?.sha
    );

    setMeta({ lastSyncedAt: updatedAt, lastCloudUpdatedAt: updatedAt, lastLocalEditAt: updatedAt });
    return { doc, snapshot: snapshotCopy };
  }

  function conflictInfo(cloudDoc) {
    const meta = getMeta();
    const cloudAt = Number(cloudDoc?.updatedAt || 0);
    const localAt = Number(meta.lastLocalEditAt || 0);
    const syncedAt = Number(meta.lastSyncedAt || 0);
    const localNewer = localAt > cloudAt && localAt > syncedAt;
    const bothChanged = cloudAt > syncedAt && localAt > syncedAt && cloudAt !== localAt;
    const snap = cloudDoc?.payload?.snapshot || cloudDoc?.payload;
    return {
      cloudAt,
      localAt,
      syncedAt,
      localNewer,
      bothChanged,
      needsConfirm: !!(cloudDoc && (localNewer || bothChanged)),
      cloudDevice: cloudDoc?.deviceLabel || '',
      noteCount: snap?.privateContent?.notes?.length ?? null,
      wrongCount: snap?.privateContent?.wrongs?.length ?? 0,
    };
  }

  async function pullSnapshot() {
    const cfg = getConfig();
    if (!cfg.repo || !cfg.token) throw new Error('请先在设置中配置 GitHub 仓库与 Token。');
    const remote = await readRepoFileBase64(cfg, SNAPSHOT_PATH);
    if (!remote || !remote.base64) {
      throw new Error('GitHub 仓库中还没有学习簿存档，请先在一台设备点击「上传到 GitHub」。');
    }
    let cloudDoc = null;
    try {
      cloudDoc = JSON.parse(base64ToUtf8(remote.base64));
    } catch (_) {
      throw new Error('GitHub 上的存档文件格式无法解析。');
    }
    const payload = cloudDoc?.payload || cloudDoc;
    const snapshot = payload?.snapshot || payload;
    if (!snapshot || !snapshot.privateContent) {
      throw new Error('GitHub 上的快照内容不完整。');
    }
    return { cloudDoc, snapshot, conflict: conflictInfo(cloudDoc) };
  }

  function markPulled(cloudDoc) {
    const cloudAt = Number(cloudDoc?.updatedAt || Date.now());
    setMeta({ lastSyncedAt: Date.now(), lastCloudUpdatedAt: cloudAt, lastLocalEditAt: cloudAt });
  }

  function state() {
    const cfg = getConfig();
    const configured = !!(cfg.repo && cfg.token);
    return {
      provider: 'github',
      status: configured ? 'signed-in' : 'need-config',
      configured,
      repo: cfg.repo,
      branch: cfg.branch,
      tokenMask: cfg.token ? (cfg.token.slice(0, 4) + '••••' + cfg.token.slice(-4)) : '',
      config: cfg,
      meta: getMeta(),
    };
  }

  return {
    getConfig,
    restorePersistedConfig,
    setConfig,
    clearConfig,
    getMeta,
    touchLocal,
    state,
    testConnection,
    uploadSnapshot,
    pullSnapshot,
    hydrateCloudImages,
    markPulled,
    conflictInfo,
  };
})();
