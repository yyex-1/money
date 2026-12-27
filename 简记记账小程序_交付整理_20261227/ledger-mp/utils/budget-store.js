// 预算数据层：只保存「当前这一份」预算，不按月份存档。
// total 为总额（分），0 表示未设置；categoryLimits 为 { 分类 id: 额度分 }。
// 不按月存档是有意为之：进度条只在当月显示，切到历史月份自动隐藏，省掉一整套版本迁移逻辑。

const storage = require('./storage');
const { STORAGE_KEYS, AMOUNT_MAX_CENTS } = require('./constants');

const ERROR = {
    INVALID_AMOUNT: { code: 'INVALID_AMOUNT', message: '金额格式不正确' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '本地存储读写失败' },
};

function get() {
    return run(() => {
        const read = storage.readObject(STORAGE_KEYS.BUDGET);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        return { data: normalize(read.value), error: null };
    });
}

// patch 支持 total / categoryLimits，只覆盖传入的字段
function save(patch) {
    return run(() => {
        const read = storage.readObject(STORAGE_KEYS.BUDGET);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const current = normalize(read.value);
        const source = patch !== null && typeof patch === 'object' ? patch : {};
        const next = {
            total: current.total,
            categoryLimits: current.categoryLimits,
        };

        if (hasOwn(source, 'total')) {
            const total = toCents(source.total);
            if (!total.ok) {
                return fail(ERROR.INVALID_AMOUNT);
            }
            next.total = total.value;
        }

        if (hasOwn(source, 'categoryLimits')) {
            const input = source.categoryLimits !== null && typeof source.categoryLimits === 'object'
                ? source.categoryLimits
                : {};
            const limits = {};
            let invalid = false;
            Object.keys(input).forEach(id => {
                const cents = toCents(input[id]);
                if (!cents.ok) {
                    invalid = true;
                    return;
                }
                if (cents.value > 0) {
                    limits[String(id)] = cents.value;
                }
            });
            if (invalid) {
                return fail(ERROR.INVALID_AMOUNT);
            }
            next.categoryLimits = limits;
        }

        next.updatedAt = Date.now();
        const write = storage.writeObject(STORAGE_KEYS.BUDGET, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: next, error: null };
    });
}

function clear() {
    return run(() => {
        const removed = storage.remove(STORAGE_KEYS.BUDGET);
        if (!removed.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, removed.message);
        }
        return { data: normalize(null), error: null };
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

function hasOwn(source, key) {
    return Object.prototype.hasOwnProperty.call(source, key);
}

// 分：非负、有限、不超上限，取整
function toCents(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > AMOUNT_MAX_CENTS) {
        return { ok: false, value: 0 };
    }
    return { ok: true, value: Math.round(number) };
}

function normalize(raw) {
    const source = raw !== null && typeof raw === 'object' ? raw : {};
    const total = toCents(source.total);
    const input = source.categoryLimits !== null && typeof source.categoryLimits === 'object'
        ? source.categoryLimits
        : {};
    const limits = {};
    Object.keys(input).forEach(id => {
        const cents = toCents(input[id]);
        if (cents.ok && cents.value > 0) {
            limits[String(id)] = cents.value;
        }
    });
    return {
        total: total.ok ? total.value : 0,
        categoryLimits: limits,
        updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : 0,
    };
}

module.exports = {
    get,
    save,
    clear,
};
