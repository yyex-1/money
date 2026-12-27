// 分类数据层：内置分类来自 constants 种子，用户可新增、改名、隐藏、删除自定义分类。
// 内置分类不可删除（避免历史流水丢分类），只能隐藏。

const storage = require('./storage');
const recordStore = require('./record-store');
const { STORAGE_KEYS, DEFAULT_CATEGORIES, RECORD_TYPE, CATEGORY_COLORS } = require('./constants');

const NAME_MAX_LENGTH = 6;

const ERROR = {
    INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请填写分类名称' },
    INVALID_ID: { code: 'INVALID_ID', message: '缺少分类 id' },
    NOT_FOUND_OR_FORBIDDEN: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '这个分类可能已被删除' },
    DUPLICATE_NAME: { code: 'DUPLICATE_NAME', message: '已有同名分类' },
    BUILTIN_LOCKED: { code: 'BUILTIN_LOCKED', message: '内置分类不可删除，可改为隐藏' },
    CATEGORY_IN_USE: { code: 'CATEGORY_IN_USE', message: '该分类下已有流水，请改为隐藏' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '本地存储读写失败' },
};

let idCounter = 0;

// 内置分类的颜色跟种子对齐：旧版本写入的色板不会自动更新，这里做一次性同步
// 只同步 color —— 名称/图标允许用户改过，不能覆盖
function syncBuiltinColors(items) {
    const seedMap = {};
    DEFAULT_CATEGORIES.forEach(item => {
        seedMap[item.id] = item;
    });
    let changed = false;
    const next = items.map(item => {
        const seed = seedMap[item.id];
        if (!seed || item.color === seed.color) {
            return item;
        }
        changed = true;
        return Object.assign({}, item, { color: seed.color });
    });
    return { items: next, changed };
}

// 首次启动写入种子分类；已存在则只做颜色同步
function ensureSeed() {
    const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
    if (read.ok && read.value.length > 0) {
        const synced = syncBuiltinColors(read.value.map(normalizeStored));
        if (synced.changed) {
            storage.writeArray(STORAGE_KEYS.CATEGORIES, synced.items);
        }
        return { data: read.value.length, error: null };
    }
    const seeded = DEFAULT_CATEGORIES.map(item => ({
        id: item.id,
        type: item.type,
        name: item.name,
        icon: item.icon,
        color: item.color,
        sort: item.sort,
        hidden: false,
        builtin: true,
    }));
    const write = storage.writeArray(STORAGE_KEYS.CATEGORIES, seeded);
    if (!write.ok) {
        return { data: 0, error: { code: 'CLIENT_EXCEPTION', message: write.message } };
    }
    return { data: seeded.length, error: null };
}

function list(options) {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const opts = options || {};
        const items = read.value
            .map(normalizeStored)
            .filter(item => item.id !== '')
            .filter(item => (opts.type ? item.type === opts.type : true))
            .filter(item => (opts.includeHidden ? true : !item.hidden));
        items.sort((left, right) => left.sort - right.sort);
        return { data: items, error: null };
    });
}

function get(id) {
    return run(() => {
        const categoryId = String(id || '');
        if (categoryId === '') {
            return fail(ERROR.INVALID_ID);
        }
        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const found = read.value.map(normalizeStored).filter(item => item.id === categoryId);
        if (found.length === 0) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }
        return { data: found[0], error: null };
    });
}

function create(payload) {
    return run(() => {
        const source = payload !== null && typeof payload === 'object' ? payload : {};
        const type = source.type === RECORD_TYPE.INCOME ? RECORD_TYPE.INCOME : RECORD_TYPE.EXPENSE;
        const name = typeof source.name === 'string' ? source.name.trim().slice(0, NAME_MAX_LENGTH) : '';
        if (name === '') {
            return { data: null, error: ERROR.INVALID_PAYLOAD };
        }
        const icon = typeof source.icon === 'string' && source.icon !== '' ? source.icon : '📦';

        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const existing = read.value.map(normalizeStored);
        const duplicated = existing.filter(item => item.type === type && item.name === name && !item.hidden);
        if (duplicated.length > 0) {
            return fail(ERROR.DUPLICATE_NAME);
        }

        const maxSort = existing.reduce((max, item) => (item.sort > max ? item.sort : max), 0);
        const category = {
            id: 'cat_' + String(Date.now()) + String((idCounter += 1) % 1000),
            type,
            name,
            icon,
            color: CATEGORY_COLORS[existing.length % CATEGORY_COLORS.length],
            sort: maxSort + 1,
            hidden: false,
            builtin: false,
        };

        const write = storage.writeArray(STORAGE_KEYS.CATEGORIES, existing.concat([category]));
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: category, error: null };
    });
}

function update(id, patch) {
    const categoryId = String(id || '');
    if (categoryId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const source = read.value;
        const index = findIndex(source, categoryId);
        if (index === -1) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }
        const current = normalizeStored(source[index]);
        const patchSource = patch !== null && typeof patch === 'object' ? patch : {};
        const next = {
            id: current.id,
            type: current.type,
            name: typeof patchSource.name === 'string' && patchSource.name.trim() !== ''
                ? patchSource.name.trim().slice(0, NAME_MAX_LENGTH)
                : current.name,
            icon: typeof patchSource.icon === 'string' && patchSource.icon !== '' ? patchSource.icon : current.icon,
            color: typeof patchSource.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(patchSource.color)
                ? patchSource.color
                : current.color,
            color: current.color,
            sort: current.sort,
            hidden: typeof patchSource.hidden === 'boolean' ? patchSource.hidden : current.hidden,
            builtin: current.builtin,
        };
        source[index] = next;
        const write = storage.writeArray(STORAGE_KEYS.CATEGORIES, source);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: next, error: null };
    });
}

function setHidden(id, hidden) {
    return update(id, { hidden: hidden === true });
}

function remove(id) {
    const categoryId = String(id || '');
    if (categoryId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const source = read.value;
        const index = findIndex(source, categoryId);
        if (index === -1) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }
        const current = normalizeStored(source[index]);
        if (current.builtin) {
            return fail(ERROR.BUILTIN_LOCKED);
        }
        return recordStore.countByCategory(categoryId).then(counted => {
            if (counted.error) {
                return fail(ERROR.CLIENT_EXCEPTION, counted.error.message);
            }
            if (counted.data > 0) {
                return fail(ERROR.CATEGORY_IN_USE);
            }
            const next = source.filter(item => String(item && item.id) !== categoryId);
            const write = storage.writeArray(STORAGE_KEYS.CATEGORIES, next);
            if (!write.ok) {
                return fail(ERROR.CLIENT_EXCEPTION, write.message);
            }
            return { data: { removed: 1 }, error: null };
        });
    });
}

/* ---------- 内部工具 ---------- */

function run(executor) {
    return Promise.resolve()
        .then(executor)
        .catch(error => ({
            data: null,
            error: { code: 'CLIENT_EXCEPTION', message: messageOf(error, ERROR.CLIENT_EXCEPTION.message) },
        }));
}

function fail(template, message) {
    return {
        data: null,
        error: {
            code: template.code,
            message: message && message !== '' ? message : template.message,
        },
    };
}

function messageOf(error, fallback) {
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message !== '') {
        return error.message;
    }
    return fallback;
}

function normalizeStored(item) {
    const source = item !== null && typeof item === 'object' ? item : {};
    return {
        id: String(source.id || ''),
        type: source.type === RECORD_TYPE.INCOME ? RECORD_TYPE.INCOME : RECORD_TYPE.EXPENSE,
        name: typeof source.name === 'string' ? source.name : '',
        icon: typeof source.icon === 'string' && source.icon !== '' ? source.icon : '📦',
        color: typeof source.color === 'string' && source.color !== '' ? source.color : '#9A9A9A',
        sort: typeof source.sort === 'number' ? source.sort : 99,
        hidden: source.hidden === true,
        builtin: source.builtin === true,
    };
}

function findIndex(items, categoryId) {
    for (let i = 0; i < items.length; i += 1) {
        if (String(items[i] && items[i].id) === categoryId) {
            return i;
        }
    }
    return -1;
}

module.exports = {
    ensureSeed,
    list,
    get,
    create,
    update,
    setHidden,
    remove,
};
