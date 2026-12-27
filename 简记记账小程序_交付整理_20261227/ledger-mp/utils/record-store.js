// 流水数据层：本地实现，接口与云端表格访问保持一致（list / create / update / remove）。
// 所有方法返回 Promise<{ data, error }>，不会 reject。

const storage = require('./storage');
const format = require('./format');
const { STORAGE_KEYS, RECORD_TYPE, ACCOUNT_IDS, AMOUNT_MAX_CENTS } = require('./constants');

const NOTE_MAX_LENGTH = 40;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const ERROR = {
    INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请检查金额、分类和日期' },
    INVALID_ID: { code: 'INVALID_ID', message: '缺少记录 id' },
    NOT_FOUND_OR_FORBIDDEN: { code: 'NOT_FOUND_OR_FORBIDDEN', message: '这条记录可能已被删除' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '本地存储读写失败' },
};

let idCounter = 0;

function list(options) {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const opts = options || {};
        const items = read.value
            .map(normalizeStored)
            .filter(isUsable)
            .filter(item => matches(item, opts));
        items.sort(compareRecord);
        return { data: items, error: null };
    });
}

function get(id) {
    return run(() => {
        const recordId = String(id || '');
        if (recordId === '') {
            return fail(ERROR.INVALID_ID);
        }
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const found = read.value.map(normalizeStored).filter(isUsable).filter(item => item.id === recordId);
        if (found.length === 0) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }
        return { data: found[0], error: null };
    });
}

function create(payload) {
    return run(() => {
        const writable = toWritable(payload);
        const invalid = validate(writable);
        if (invalid) {
            return { data: null, error: invalid };
        }

        const now = Date.now();
        const record = {
            id: createId(now),
            type: writable.type,
            amount: writable.amount,
            categoryId: writable.categoryId,
            note: writable.note,
            date: writable.date,
            account: writable.account,
            accountFrom: writable.accountFrom,
            accountTo: writable.accountTo,
            sourceId: writable.sourceId || '',
            createdAt: now,
            updatedAt: now,
        };

        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const next = read.value.concat([record]);
        const write = storage.writeArray(STORAGE_KEYS.RECORDS, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: record, error: null };
    });
}

// 批量导入：一次读写写入全部记录，避免几百行时反复读写
function createMany(payloads) {
    return run(() => {
        const list = Array.isArray(payloads) ? payloads : [];
        if (list.length === 0) {
            return { data: { created: 0 }, error: null };
        }
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const now = Date.now();
        const created = [];
        for (let i = 0; i < list.length; i += 1) {
            const writable = toWritable(list[i]);
            const invalid = validate(writable);
            if (invalid) {
                return { data: null, error: invalid };
            }
            created.push({
                id: createId(now + i),
                type: writable.type,
                amount: writable.amount,
                categoryId: writable.categoryId,
                note: writable.note,
                date: writable.date,
                account: writable.account,
                accountFrom: writable.accountFrom,
                accountTo: writable.accountTo,
                sourceId: writable.sourceId || '',
                createdAt: now + i,
                updatedAt: now + i,
            });
        }
        const next = read.value.concat(created);
        const write = storage.writeArray(STORAGE_KEYS.RECORDS, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: { created: created.length }, error: null };
    });
}

function update(id, patch) {
    const recordId = String(id || '');
    if (recordId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const source = read.value;
        const index = findIndex(source, recordId);
        if (index === -1) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }

        const current = normalizeStored(source[index]);
        const patchable = toWritable(patch);
        const merged = {
            type: patchable.type === undefined ? current.type : patchable.type,
            amount: patchable.amount === undefined ? current.amount : patchable.amount,
            categoryId: patchable.categoryId === undefined ? current.categoryId : patchable.categoryId,
            note: patchable.note === undefined ? current.note : patchable.note,
            date: patchable.date === undefined ? current.date : patchable.date,
            account: patchable.account === undefined ? current.account : patchable.account,
            accountFrom: patchable.accountFrom === undefined ? current.accountFrom : patchable.accountFrom,
            accountTo: patchable.accountTo === undefined ? current.accountTo : patchable.accountTo,
        };

        const invalid = validate(merged);
        if (invalid) {
            return { data: null, error: invalid };
        }

        const next = {
            id: current.id,
            type: merged.type,
            amount: merged.amount,
            categoryId: merged.categoryId,
            note: merged.note,
            date: merged.date,
            account: merged.account,
            accountFrom: merged.accountFrom,
            accountTo: merged.accountTo,
            sourceId: current.sourceId,
            createdAt: current.createdAt,
            updatedAt: Date.now(),
        };
        source[index] = next;

        const write = storage.writeArray(STORAGE_KEYS.RECORDS, source);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: next, error: null };
    });
}

function remove(id) {
    const recordId = String(id || '');
    if (recordId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const source = read.value;
        const next = source.filter(item => String(item && item.id) !== recordId);
        if (next.length === source.length) {
            return fail(ERROR.NOT_FOUND_OR_FORBIDDEN);
        }
        const write = storage.writeArray(STORAGE_KEYS.RECORDS, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: { removed: source.length - next.length }, error: null };
    });
}

function clearAll() {
    return run(() => {
        const write = storage.writeArray(STORAGE_KEYS.RECORDS, []);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: { cleared: true }, error: null };
    });
}

function countByCategory(categoryId) {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECORDS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const target = String(categoryId || '');
        const count = read.value.filter(item => item && String(item.categoryId) === target).length;
        return { data: count, error: null };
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

function toWritable(payload) {
    const source = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const writable = {};
    if (Object.prototype.hasOwnProperty.call(source, 'type')) {
        writable.type = String(source.type);
    }
    if (Object.prototype.hasOwnProperty.call(source, 'amount')) {
        writable.amount = typeof source.amount === 'number' ? Math.round(source.amount) : NaN;
    }
    if (Object.prototype.hasOwnProperty.call(source, 'categoryId')) {
        writable.categoryId = String(source.categoryId || '');
    }
    if (Object.prototype.hasOwnProperty.call(source, 'note')) {
        writable.note = typeof source.note === 'string' ? source.note.trim().slice(0, NOTE_MAX_LENGTH) : '';
    }
    if (Object.prototype.hasOwnProperty.call(source, 'date')) {
        writable.date = String(source.date || '');
    }
    // 周期记账生成的记录会带上模板 id，用于同月去重；普通记录为空串
    if (Object.prototype.hasOwnProperty.call(source, 'sourceId')) {
        writable.sourceId = String(source.sourceId || '');
    }
    // 轻量账户：只接受四个固定账户 id，别的值一律丢弃（写成空串，历史记录不受影响）
    if (Object.prototype.hasOwnProperty.call(source, 'account')) {
        writable.account = ACCOUNT_IDS.indexOf(String(source.account || '')) !== -1 ? String(source.account) : '';
    }
    // 转账专用：转出 / 转入账户
    if (Object.prototype.hasOwnProperty.call(source, 'accountFrom')) {
        writable.accountFrom = ACCOUNT_IDS.indexOf(String(source.accountFrom || '')) !== -1 ? String(source.accountFrom) : '';
    }
    if (Object.prototype.hasOwnProperty.call(source, 'accountTo')) {
        writable.accountTo = ACCOUNT_IDS.indexOf(String(source.accountTo || '')) !== -1 ? String(source.accountTo) : '';
    }
    return writable;
}

function validate(record) {
    if (record.type === RECORD_TYPE.TRANSFER) {
        if (typeof record.amount !== 'number' || !Number.isFinite(record.amount) || record.amount <= 0) {
            return { code: ERROR.INVALID_PAYLOAD.code, message: '请输入大于 0 的金额' };
        }
        if (record.amount > AMOUNT_MAX_CENTS) {
            return { code: ERROR.INVALID_PAYLOAD.code, message: '单笔金额超出上限' };
        }
        if (record.accountFrom === '' || record.accountTo === '') {
            return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择转出和转入账户' };
        }
        if (record.accountFrom === record.accountTo) {
            return { code: ERROR.INVALID_PAYLOAD.code, message: '转出和转入不能是同一个账户' };
        }
        if (typeof record.date !== 'string' || !isRealDate(record.date)) {
            return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择有效日期' };
        }
        return null;
    }
    if (record.type !== RECORD_TYPE.EXPENSE && record.type !== RECORD_TYPE.INCOME) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择支出或收入' };
    }
    if (typeof record.amount !== 'number' || !Number.isFinite(record.amount) || record.amount <= 0) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请输入大于 0 的金额' };
    }
    if (record.amount > AMOUNT_MAX_CENTS) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '单笔金额超出上限' };
    }
    if (typeof record.categoryId !== 'string' || record.categoryId === '') {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择分类' };
    }
    if (typeof record.date !== 'string' || !isRealDate(record.date)) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择有效日期' };
    }
    return null;
}

// 格式对不代表日期存在：'2026-02-30'、'2026-13-01' 都会通过正则，但会让日历和统计错位
function isRealDate(dateText) {
    if (typeof dateText !== 'string' || !DATE_PATTERN.test(dateText)) {
        return false;
    }
    const parts = format.parseDateParts(dateText);
    if (!parts || parts.month < 1 || parts.month > 12) {
        return false;
    }
    const lastDay = new Date(parts.year, parts.month, 0).getDate();
    return parts.day >= 1 && parts.day <= lastDay;
}

function normalizeStored(item) {
    const source = item !== null && typeof item === 'object' ? item : {};
    return {
        id: String(source.id || ''),
        type: String(source.type || ''),
        amount: typeof source.amount === 'number' ? Math.round(source.amount) : 0,
        categoryId: String(source.categoryId || ''),
        note: typeof source.note === 'string' ? source.note : '',
        date: typeof source.date === 'string' ? source.date : '',
        account: ACCOUNT_IDS.indexOf(String(source.account || '')) !== -1 ? String(source.account) : '',
        accountFrom: ACCOUNT_IDS.indexOf(String(source.accountFrom || '')) !== -1 ? String(source.accountFrom) : '',
        accountTo: ACCOUNT_IDS.indexOf(String(source.accountTo || '')) !== -1 ? String(source.accountTo) : '',
        sourceId: typeof source.sourceId === 'string' ? source.sourceId : '',
        createdAt: typeof source.createdAt === 'number' ? source.createdAt : 0,
        updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : 0,
    };
}

function isUsable(record) {
    return record.id !== ''
        && (record.type === RECORD_TYPE.EXPENSE
            || record.type === RECORD_TYPE.INCOME
            || record.type === RECORD_TYPE.TRANSFER)
        && record.amount > 0
        && isRealDate(record.date);
}

function matches(record, opts) {
    if (opts.month && record.date.slice(0, 7) !== opts.month) {
        return false;
    }
    if (opts.type && record.type !== opts.type) {
        return false;
    }
    if (opts.categoryId && record.categoryId !== opts.categoryId) {
        return false;
    }
    return true;
}

function compareRecord(left, right) {
    if (left.date !== right.date) {
        return left.date < right.date ? 1 : -1;
    }
    return right.createdAt - left.createdAt;
}

function findIndex(items, recordId) {
    for (let i = 0; i < items.length; i += 1) {
        if (String(items[i] && items[i].id) === recordId) {
            return i;
        }
    }
    return -1;
}

function createId(timestamp) {
    idCounter = (idCounter + 1) % 100000;
    return 'r' + String(timestamp) + String(idCounter);
}

module.exports = {
    list,
    get,
    create,
    createMany,
    update,
    remove,
    clearAll,
    countByCategory,
};
