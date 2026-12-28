// The original stores keep their wx interface; only its persistence layer changes.
module.exports = function createStorageAdapter(storage) {
  return {
    getStorageSync(key) {
      const raw = storage.getItem(key);
      return raw == null ? '' : JSON.parse(raw);
    },
    setStorageSync(key, value) {
      storage.setItem(key, JSON.stringify(value));
    },
    removeStorageSync(key) { storage.removeItem(key); },
    applyStorageBatch(values) {
      const entries = Object.entries(values).map(([key,value]) => [key,value === null ? null : JSON.stringify(value)]);
      if (storage.applyBatch) { storage.applyBatch(Object.fromEntries(entries)); return; }
      const before = entries.map(([key]) => [key,storage.getItem(key)]);
      const touched = [];
      try {
        for (const [key,value] of entries) {
          touched.push(key);
          if (value === null) storage.removeItem(key); else storage.setItem(key,value);
        }
      } catch (error) {
        let rollbackFailed = false;
        for (const [key,value] of before.reverse()) {
          if (!touched.includes(key)) continue;
          try { if (value == null) storage.removeItem(key); else storage.setItem(key,value); }
          catch { rollbackFailed = true; }
        }
        throw new Error(rollbackFailed ? '保存和回滚失败，请保留备份文件并重试' : '保存失败，已回滚原数据：'+error.message);
      }
    },
  };
};
