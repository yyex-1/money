// The original stores keep their wx interface; only its persistence layer changes.
module.exports = function createStorageAdapter(storage) {
  return {
    getStorageSync(key) {
      const raw = storage.getItem(key);
      return raw === null ? '' : JSON.parse(raw);
    },
    setStorageSync(key, value) {
      storage.setItem(key, JSON.stringify(value));
    },
    removeStorageSync(key) { storage.removeItem(key); },
  };
};
