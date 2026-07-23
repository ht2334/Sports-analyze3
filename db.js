// db.js — IndexedDB storage layer for MotionLab
// Stores: videos (blob + metadata + thumbnail), analyses (per-frame landmark/metric data)

const DB_NAME = 'motionlab-db';
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('videos')) {
        const store = db.createObjectStore('videos', { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('analyses')) {
        db.createObjectStore('analyses', { keyPath: 'videoId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, storeNames, mode = 'readonly') {
  return db.transaction(storeNames, mode);
}

export const DB = {
  async addVideo(video) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = tx(db, ['videos'], 'readwrite');
      t.objectStore('videos').put(video);
      t.oncomplete = () => resolve(video);
      t.onerror = () => reject(t.error);
    });
  },

  async getVideo(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = tx(db, ['videos']).objectStore('videos').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async listVideos() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = tx(db, ['videos']).objectStore('videos').getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async updateVideoMeta(id, patch) {
    const video = await this.getVideo(id);
    if (!video) return null;
    Object.assign(video, patch);
    return this.addVideo(video);
  },

  async deleteVideo(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = tx(db, ['videos', 'analyses'], 'readwrite');
      t.objectStore('videos').delete(id);
      t.objectStore('analyses').delete(id);
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
    });
  },

  async saveAnalysis(videoId, analysis) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = tx(db, ['analyses'], 'readwrite');
      t.objectStore('analyses').put({ videoId, ...analysis, savedAt: Date.now() });
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
    });
  },

  async getAnalysis(videoId) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = tx(db, ['analyses']).objectStore('analyses').get(videoId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },
};

export function uid() {
  return 'v_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}
