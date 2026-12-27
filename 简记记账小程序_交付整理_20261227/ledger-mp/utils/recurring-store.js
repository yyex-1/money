// 周期记账数据层：模板增删改查 + 按月生成流水。
// 模板形如 { id, type, amount, categoryId, note, dayOfMonth, startMonth, endMonth, lastRunMonth, enabled }
// 去重靠两道锁：lastRunMonth（模板自己记住跑过哪个月）+ 当月是否已存在同 sourceId 的流水。
const storage = require('./storage');
const recordStore = require('./record-store');
const categoryStore = require('./category-store');
const format = require('./format');
const { STORAGE_KEYS, RECORD_TYPE } = require('./constants');

const MONTH_PATTERN = /^\d{4}-\d{2}$/;

const ERROR = {
    INVALID_PAYLOAD: { code: 'INVALID_PAYLOAD', message: '请检查金额、分类和每月日期' },
    INVALID_ID: { code: 'INVALID_ID', message: '缺少周期记账 id' },
    NOT_FOUND: { code: 'NOT_FOUND', message: '这条周期记账可能已被删除' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '本地存储读写失败' },
};

let idCounter = 0;

function list() {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECURRING);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const items = read.value
            .map(normalizeStored)
            .filter(isUsable)
            .sort((left, right) => {
                if (left.dayOfMonth !== right.dayOfMonth) {
                    return left.dayOfMonth - right.dayOfMonth;
                }
                return right.createdAt - left.createdAt;
            });
        return { data: items, error: null };
    });
}

function get(id) {
    const templateId = String(id || '');
    if (templateId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return list().then(result => {
        if (result.error) {
            return result;
        }
        const found = result.data.filter(item => item.id === templateId);
        if (found.length === 0) {
            return { data: null, error: ERROR.NOT_FOUND };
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
        const template = {
            id: createId(now),
            type: writable.type,
            amount: writable.amount,
            categoryId: writable.categoryId,
            note: writable.note,
            dayOfMonth: writable.dayOfMonth,
            startMonth: writable.startMonth || format.currentMonth(),
            endMonth: writable.endMonth || '',
            lastRunMonth: typeof writable.lastRunMonth === 'string' ? writable.lastRunMonth : '',
            enabled: writable.enabled !== false,
            createdAt: now,
            updatedAt: now,
        };

        const read = storage.readArray(STORAGE_KEYS.RECURRING);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const write = storage.writeArray(STORAGE_KEYS.RECURRING, read.value.concat([template]));
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: template, error: null };
    });
}

function update(id, patch) {
    const templateId = String(id || '');
    if (templateId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECURRING);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const source = read.value;
        let index = -1;
        for (let i = 0; i < source.length; i += 1) {
            if (String(source[i] && source[i].id) === templateId) {
                index = i;
                break;
            }
        }
        if (index === -1) {
            return fail(ERROR.NOT_FOUND);
        }

        const current = normalizeStored(source[index]);
        const patchable = toWritable(patch);
        const merged = {
            type: pick(patchable, 'type', current.type),
            amount: pick(patchable, 'amount', current.amount),
            categoryId: pick(patchable, 'categoryId', current.categoryId),
            note: pick(patchable, 'note', current.note),
            dayOfMonth: pick(patchable, 'dayOfMonth', current.dayOfMonth),
            startMonth: pick(patchable, 'startMonth', current.startMonth),
            endMonth: pick(patchable, 'endMonth', current.endMonth),
            enabled: typeof patchable.enabled === 'boolean' ? patchable.enabled : current.enabled,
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
            dayOfMonth: merged.dayOfMonth,
            startMonth: merged.startMonth,
            endMonth: merged.endMonth,
            lastRunMonth: current.lastRunMonth,
            enabled: merged.enabled,
            createdAt: current.createdAt,
            updatedAt: Date.now(),
        };
        source[index] = next;

        const write = storage.writeArray(STORAGE_KEYS.RECURRING, source);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: next, error: null };
    });
}

function remove(id) {
    const templateId = String(id || '');
    if (templateId === '') {
        return Promise.resolve({ data: null, error: ERROR.INVALID_ID });
    }
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.RECURRING);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const next = read.value.filter(item => String(item && item.id) !== templateId);
        if (next.length === read.value.length) {
            return fail(ERROR.NOT_FOUND);
        }
        const write = storage.writeArray(STORAGE_KEYS.RECURRING, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        // 已经生成的历史流水保持不动，只是不再继续生成
        return { data: { removed: 1 }, error: null };
    });
}

function toggle(id, enabled) {
    return update(id, { enabled: enabled !== false });
}

// 生成指定月份的流水。只处理已开启、在起止月份内、且当月还没生成过的模板。
function materialize(month, options) {
    const opts = options || {};
    const targetMonth = MONTH_PATTERN.test(String(month || '')) ? String(month) : format.currentMonth();
    const today = format.parseDateParts(opts.today) ? opts.today : format.currentDate();

    return Promise.all([
        list(),
        categoryStore.list({ includeHidden: true }),
        recordStore.list({ month: targetMonth }),
    ]).then(results => {
        const templatesResult = results[0];
        const categoriesResult = results[1];
        const recordsResult = results[2];

        if (templatesResult.error) {
            return { data: null, error: templatesResult.error };
        }
        if (recordsResult.error) {
            return { data: null, error: recordsResult.error };
        }

        const templates = templatesResult.data.filter(item => item.enabled);
        const summary = { month: targetMonth, created: 0, skipped: 0, stale: 0, future: 0 };
        if (templates.length === 0) {
            return { data: summary, error: null };
        }

        const categoryMap = {};
        (categoriesResult.error ? [] : categoriesResult.data).forEach(item => {
            categoryMap[item.id] = true;
        });

        const existing = {};
        (recordsResult.data || []).forEach(record => {
            if (record.sourceId) {
                existing[record.sourceId] = true;
            }
        });

        return templates.reduce((chain, template) => chain.then(() => {
            if (template.startMonth && targetMonth < template.startMonth) {
                summary.skipped += 1;
                return null;
            }
            if (template.endMonth && targetMonth > template.endMonth) {
                summary.skipped += 1;
                return null;
            }
            if (template.lastRunMonth === targetMonth || existing[template.id]) {
                summary.skipped += 1;
                return null;
            }
            if (!categoryMap[template.categoryId]) {
                summary.stale += 1;
                return null;
            }

            const date = dateForMonth(targetMonth, template.dayOfMonth);
            if (date === '' || date > today) {
                // 还没到日子，等到了再生成；不写 lastRunMonth，下次进入还会重试
                summary.future += 1;
                return null;
            }

            return recordStore.create({
                type: template.type,
                amount: template.amount,
                categoryId: template.categoryId,
                note: template.note,
                date,
                sourceId: template.id,
            }).then(created => {
                if (created.error) {
                    summary.skipped += 1;
                    return null;
                }
                summary.created += 1;
                existing[template.id] = true;
                markRun(template.id, targetMonth);
                return null;
            });
        }), Promise.resolve()).then(() => ({ data: summary, error: null }));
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

function pick(source, key, fallback) {
    return source[key] === undefined ? fallback : source[key];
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
        writable.note = typeof source.note === 'string' ? source.note.trim().slice(0, 40) : '';
    }
    if (Object.prototype.hasOwnProperty.call(source, 'dayOfMonth')) {
        writable.dayOfMonth = typeof source.dayOfMonth === 'number' ? Math.round(source.dayOfMonth) : NaN;
    }
    if (Object.prototype.hasOwnProperty.call(source, 'startMonth')) {
        writable.startMonth = String(source.startMonth || '');
    }
    if (Object.prototype.hasOwnProperty.call(source, 'endMonth')) {
        writable.endMonth = String(source.endMonth || '');
    }
    if (Object.prototype.hasOwnProperty.call(source, 'lastRunMonth')) {
        writable.lastRunMonth = String(source.lastRunMonth || '');
    }
    if (Object.prototype.hasOwnProperty.call(source, 'enabled')) {
        writable.enabled = source.enabled !== false;
    }
    return writable;
}

function validate(template) {
    if (template.type !== RECORD_TYPE.EXPENSE && template.type !== RECORD_TYPE.INCOME) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择支出或收入' };
    }
    if (typeof template.amount !== 'number' || !Number.isFinite(template.amount) || template.amount <= 0) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请输入大于 0 的金额' };
    }
    if (typeof template.categoryId !== 'string' || template.categoryId === '') {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '请选择分类' };
    }
    if (!(template.dayOfMonth >= 1 && template.dayOfMonth <= 31)) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '每月日期要在 1 到 31 之间' };
    }
    if (template.startMonth && !MONTH_PATTERN.test(template.startMonth)) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '开始月份格式不对' };
    }
    if (template.endMonth && !MONTH_PATTERN.test(template.endMonth)) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '结束月份格式不对' };
    }
    if (template.endMonth && template.startMonth && template.endMonth < template.startMonth) {
        return { code: ERROR.INVALID_PAYLOAD.code, message: '结束月份不能早于开始月份' };
    }
    return null;
}

function normalizeStored(item) {
    const source = item !== null && typeof item === 'object' ? item : {};
    const dayOfMonth = Number(source.dayOfMonth);
    return {
        id: String(source.id || ''),
        type: String(source.type || ''),
        amount: typeof source.amount === 'number' ? Math.round(source.amount) : 0,
        categoryId: String(source.categoryId || ''),
        note: typeof source.note === 'string' ? source.note : '',
        dayOfMonth: Number.isFinite(dayOfMonth) ? Math.round(dayOfMonth) : 0,
        startMonth: typeof source.startMonth === 'string' ? source.startMonth : '',
        endMonth: typeof source.endMonth === 'string' ? source.endMonth : '',
        lastRunMonth: typeof source.lastRunMonth === 'string' ? source.lastRunMonth : '',
        enabled: source.enabled !== false,
        createdAt: typeof source.createdAt === 'number' ? source.createdAt : 0,
        updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : 0,
    };
}

function isUsable(template) {
    return template.id !== ''
        && (template.type === RECORD_TYPE.EXPENSE || template.type === RECORD_TYPE.INCOME)
        && template.amount > 0
        && template.categoryId !== ''
        && template.dayOfMonth >= 1
        && template.dayOfMonth <= 31;
}

// 31 号的模板遇到 2 月落在当月最后一天，不会丢账也不会跳到下个月
function dateForMonth(month, dayOfMonth) {
    const parts = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!parts) {
        return '';
    }
    const year = Number(parts[1]);
    const monthIndex = Number(parts[2]);
    if (!(monthIndex >= 1 && monthIndex <= 12)) {
        return '';
    }
    const lastDay = new Date(year, monthIndex, 0).getDate();
    const day = Math.min(dayOfMonth, lastDay);
    return month + '-' + format.pad2(day);
}

function markRun(templateId, month) {
    const read = storage.readArray(STORAGE_KEYS.RECURRING);
    if (!read.ok) {
        return;
    }
    const next = read.value.map(item => {
        if (String(item && item.id) === templateId) {
            return Object.assign({}, item, { lastRunMonth: month, updatedAt: Date.now() });
        }
        return item;
    });
    storage.writeArray(STORAGE_KEYS.RECURRING, next);
}

function createId(timestamp) {
    idCounter = (idCounter + 1) % 100000;
    return 'c' + String(timestamp) + String(idCounter);
}

module.exports = {
    list,
    get,
    create,
    update,
    remove,
    toggle,
    materialize,
    dateForMonth,
};
