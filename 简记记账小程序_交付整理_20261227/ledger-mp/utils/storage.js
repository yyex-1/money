// 本地存储封装：只做「读写 + 异常兜底」，不承载业务。
// Skyline 下同样使用 wx.getStorageSync / wx.setStorageSync，单条上限 1MB、总上限 10MB。

function readArray(key) {
    try {
        const value = wx.getStorageSync(key);
        if (Array.isArray(value)) {
            return { value, ok: true, message: '' };
        }
        return { value: [], ok: true, message: '' };
    } catch (error) {
        return { value: [], ok: false, message: toMessage(error) };
    }
}

function readText(key, fallback) {
    try {
        const value = wx.getStorageSync(key);
        return { value: typeof value === 'string' ? value : fallback, ok: true, message: '' };
    } catch (error) {
        return { value: fallback, ok: false, message: toMessage(error) };
    }
}

// 对象读取：缺失、类型不符（含数组）一律返回 null，由调用方给默认值
function readObject(key) {
    try {
        const value = wx.getStorageSync(key);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            return { value, ok: true, message: '' };
        }
        return { value: null, ok: true, message: '' };
    } catch (error) {
        return { value: null, ok: false, message: toMessage(error) };
    }
}

function writeObject(key, value) {
    try {
        wx.setStorageSync(key, value);
        return { ok: true, message: '' };
    } catch (error) {
        return { ok: false, message: toMessage(error) };
    }
}

function writeArray(key, list) {
    try {
        wx.setStorageSync(key, list);
        return { ok: true, message: '' };
    } catch (error) {
        return { ok: false, message: toMessage(error) };
    }
}

function writeText(key, text) {
    try {
        wx.setStorageSync(key, text);
        return { ok: true, message: '' };
    } catch (error) {
        return { ok: false, message: toMessage(error) };
    }
}

function remove(key) {
    try {
        wx.removeStorageSync(key);
        return { ok: true, message: '' };
    } catch (error) {
        return { ok: false, message: toMessage(error) };
    }
}

function toMessage(error) {
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message !== '') {
        return error.message;
    }
    return '本地存储读写失败';
}

module.exports = {
    readArray,
    readText,
    readObject,
    writeArray,
    writeText,
    writeObject,
    remove,
};
