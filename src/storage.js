/* 本地大容量存储（IndexedDB + localStorage 兼容迁移）与题目截图清晰压缩。 */
(() => {
  const LEGACY_KEY = 'codex:visualization-widget-state-v2:' + JSON.stringify([
    location.protocol === 'file:' ? location.pathname : '/',
    location.protocol === 'file:' ? location.search : '',
  ]);
  const DB_NAME = 'study-notebook-v1';
  const DB_VERSION = 1;
  const SNAPSHOT_STORE = 'snapshots';
  const IMAGE_STORE = 'images';

  const imageCache = new Map();
  let dbPromise = null;

  let bootSnapshot = null;
  try {
    bootSnapshot = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
  } catch (_) {}

  function openDB() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    dbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
            db.createObjectStore(SNAPSHOT_STORE);
          }
          if (!db.objectStoreNames.contains(IMAGE_STORE)) {
            db.createObjectStore(IMAGE_STORE, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function idbGet(storeName, key) {
    const db = await openDB();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbPut(storeName, value, key) {
    const db = await openDB();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        if (key !== undefined) store.put(value, key);
        else store.put(value);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function idbDelete(storeName, key) {
    const db = await openDB();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function loadAllImages() {
    const db = await openDB();
    if (!db) return;
    await new Promise(resolve => {
      try {
        const tx = db.transaction(IMAGE_STORE, 'readonly');
        const req = tx.objectStore(IMAGE_STORE).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          for (const row of rows) {
            if (row && typeof row.id === 'string' && typeof row.dataUrl === 'string') {
              imageCache.set(row.id, row.dataUrl);
            }
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  async function init() {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
    await loadAllImages();
    const savedAuth = await idbGet(SNAPSHOT_STORE, 'github_auth');
    if (savedAuth && typeof savedAuth === 'object' && window.StudyCloud?.restorePersistedConfig) {
      window.StudyCloud.restorePersistedConfig(savedAuth);
    }
    const savedInIdb = await idbGet(SNAPSHOT_STORE, 'main');
    if (savedInIdb && typeof savedInIdb === 'object') {
      window.openai.widgetState = savedInIdb;
      return savedInIdb;
    }
    if (bootSnapshot && typeof bootSnapshot === 'object') {
      await idbPut(SNAPSHOT_STORE, bootSnapshot, 'main');
      return bootSnapshot;
    }
    return null;
  }

  async function saveSnapshot(next) {
    window.openai.widgetState = next;
    const savedIdb = await idbPut(SNAPSHOT_STORE, next, 'main');
    let savedLs = false;
    try {
      localStorage.setItem(LEGACY_KEY, JSON.stringify(next));
      savedLs = true;
    } catch (_) {
      // IndexedDB 已成功保存结构化数据时不阻断使用
    }
    if (!savedIdb && !savedLs) {
      const status = document.getElementById('sc-feedback');
      if (status) status.textContent = '浏览器存储空间不足，请在设置中导出备份。';
      throw new Error('浏览器本地存储写入失败');
    }
  }

  async function putImage(id, dataUrl) {
    if (!id || !dataUrl) return;
    imageCache.set(id, dataUrl);
    await idbPut(IMAGE_STORE, { id, dataUrl, updatedAt: Date.now() });
  }

  function setRuntimeImageUrl(id, url) {
    if (!id || !url) return;
    if (!imageCache.has(id)) imageCache.set(id, url);
  }

  function getImageSync(id) {
    return id ? (imageCache.get(id) || '') : '';
  }

  async function getImage(id) {
    if (!id) return '';
    if (imageCache.has(id)) return imageCache.get(id);
    const row = await idbGet(IMAGE_STORE, id);
    if (row && typeof row.dataUrl === 'string') {
      imageCache.set(id, row.dataUrl);
      return row.dataUrl;
    }
    return '';
  }

  async function deleteImage(id) {
    if (!id) return;
    imageCache.delete(id);
    await idbDelete(IMAGE_STORE, id);
  }

  function dataUrlToBlob(dataUrl) {
    const str = String(dataUrl || '');
    if (!str.startsWith('data:')) return null;
    const comma = str.indexOf(',');
    if (comma < 0) return null;
    const header = str.slice(0, comma);
    const base64 = str.slice(comma + 1);
    const match = header.match(/:(.*?);/);
    const mime = match ? match[1] : 'image/jpeg';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function extOfDataUrl(dataUrl) {
    if (String(dataUrl).startsWith('data:image/webp')) return '.webp';
    if (String(dataUrl).startsWith('data:image/png')) return '.png';
    if (String(dataUrl).startsWith('data:image/svg+xml')) return '.svg';
    return '.jpg';
  }

  async function compressImage(file, maxSide = 1600, quality = 0.82) {
    if (!file || !file.type || !file.type.startsWith('image/')) {
      throw new Error('请选择有效的图片文件。');
    }
    if (file.size > 25 * 1024 * 1024) {
      throw new Error('原图超过 25MB，请裁剪截图后再添加。');
    }
    const rawDataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片失败。'));
      reader.readAsDataURL(file);
    });
    if (file.type === 'image/svg+xml') {
      return { dataUrl: rawDataUrl };
    }
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片格式无法解析。'));
      el.src = rawDataUrl;
    });
    let width = img.naturalWidth || img.width || 1;
    let height = img.naturalHeight || img.height || 1;
    if (width > maxSide || height > maxSide) {
      const ratio = Math.min(maxSide / width, maxSide / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    let out = canvas.toDataURL('image/webp', quality);
    if (!out.startsWith('data:image/webp')) {
      out = canvas.toDataURL('image/jpeg', quality);
    }
    return { dataUrl: out };
  }

  async function exportImagesMap(imageIds) {
    const map = {};
    for (const id of imageIds || []) {
      if (!id) continue;
      const dataUrl = await getImage(id);
      if (dataUrl && dataUrl.startsWith('data:image/')) {
        map[id] = dataUrl;
      }
    }
    return map;
  }

  async function importImagesMap(map) {
    if (!map || typeof map !== 'object') return;
    for (const [id, dataUrl] of Object.entries(map)) {
      if (typeof id === 'string' && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        await putImage(id, dataUrl);
      }
    }
  }

  async function saveAuthConfig(cfg) {
    if (!cfg) {
      await idbDelete(SNAPSHOT_STORE, 'github_auth');
      return;
    }
    await idbPut(SNAPSHOT_STORE, cfg, 'github_auth');
  }

  window.StudyStorage = {
    init,
    saveSnapshot,
    saveAuthConfig,
    putImage,
    setRuntimeImageUrl,
    getImageSync,
    getImage,
    deleteImage,
    dataUrlToBlob,
    extOfDataUrl,
    compressImage,
    exportImagesMap,
    importImagesMap,
  };

  window.openai = {
    widgetState: bootSnapshot,
    async setWidgetState(next) {
      await saveSnapshot(next);
    },
  };
})();
