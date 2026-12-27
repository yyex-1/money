// 目标数据层：自选起止日期的「存钱 / 省钱」目标，不再限定在某一个月。
//   存钱：区间内累计结余（收入-支出）攒到目标额 → 攒够即终止，进度冻结在达成那天；
//         也可以不设目标额，到期（或一直）只记录一共攒了多少。
//   省钱：区间内总支出不超过上限，到期判定守没守住。
// 完成状态不落库：渲染时由流水实时推算，改账、删账后进度与完成日自动跟着对。
const storage = require('./storage');
const format = require('./format');
const { STORAGE_KEYS, AMOUNT_MAX_CENTS } = require('./constants');

const KINDS = ['save', 'spend'];
const KIND_TEXT = { save: '存钱', spend: '省钱' };

const ERROR = {
    INVALID_TITLE: { code: 'INVALID_TITLE', message: '先给目标起个名字（1~20 字）' },
    INVALID_KIND: { code: 'INVALID_KIND', message: '目标类型不正确' },
    INVALID_AMOUNT: { code: 'INVALID_AMOUNT', message: '金额要大于 0' },
    INVALID_DATE: { code: 'INVALID_DATE', message: '日期格式不正确' },
    INVALID_RANGE: { code: 'INVALID_RANGE', message: '终止日不能早于起始日' },
    NOT_FOUND: { code: 'NOT_FOUND', message: '目标不存在或已被删除' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '本地存储读写失败' },
};

function list() {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.GOALS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        return { data: read.value.map(normalize).filter(item => item !== null), error: null };
    });
}

function create(payload) {
    return run(() => {
        const source = payload !== null && typeof payload === 'object' ? payload : {};

        const title = typeof source.title === 'string' ? source.title.trim() : '';
        if (title === '' || title.length > 20) {
            return fail(ERROR.INVALID_TITLE);
        }
        if (KINDS.indexOf(source.kind) === -1) {
            return fail(ERROR.INVALID_KIND);
        }

        // 存钱目标可以不填金额（只记录攒了多少）；省钱目标必须有一个上限
        const target = toCents(source.target);
        if (!target.ok) {
            return fail(ERROR.INVALID_AMOUNT);
        }
        if (source.kind === 'spend' && target.value <= 0) {
            return fail(ERROR.INVALID_AMOUNT, '省钱目标要给一个上限金额');
        }

        const today = format.currentDate();
        const startDate = isDate(source.startDate) ? String(source.startDate) : today;
        const rawEnd = source.endDate === null || source.endDate === undefined ? '' : String(source.endDate);
        const endDate = rawEnd === '' ? '' : (isDate(rawEnd) ? rawEnd : null);
        if (endDate === null) {
            return fail(ERROR.INVALID_DATE, '终止日格式不正确');
        }
        if (endDate !== '' && endDate < startDate) {
            return fail(ERROR.INVALID_RANGE);
        }
        if (!startDate) {
            return fail(ERROR.INVALID_DATE);
        }

        const createdAt = isDate(source.createdAt) ? String(source.createdAt) : today;

        const read = storage.readArray(STORAGE_KEYS.GOALS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const goals = read.value.map(normalize).filter(item => item !== null);
        const goal = {
            id: 'goal-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
            title,
            kind: source.kind,
            target: target.value,
            startDate,
            endDate,
            createdAt,
            updatedAt: Date.now(),
        };
        goals.push(goal);
        const write = storage.writeArray(STORAGE_KEYS.GOALS, goals);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: goal, error: null };
    });
}

function remove(id) {
    return run(() => {
        const read = storage.readArray(STORAGE_KEYS.GOALS);
        if (!read.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, read.message);
        }
        const goals = read.value.map(normalize).filter(item => item !== null);
        const next = goals.filter(item => item.id !== String(id));
        if (next.length === goals.length) {
            return fail(ERROR.NOT_FOUND);
        }
        const write = storage.writeArray(STORAGE_KEYS.GOALS, next);
        if (!write.ok) {
            return fail(ERROR.CLIENT_EXCEPTION, write.message);
        }
        return { data: { removed: goals.length - next.length }, error: null };
    });
}

/* ——— 进度推算：目标 + 流水 → 展示行 ———
 * records 传全部流水即可（内部按目标区间与今天裁剪），按 date 升序处理。
 * today 为 'YYYY-MM-DD'。 */
function decorate(goals, records, today) {
    const now = isDate(today) ? String(today) : format.currentDate();
    return (goals || []).map(goal => compute(goal, records, now));
}

function compute(goal, records, today) {
    const hasTarget = goal.target > 0;
    const notStarted = goal.startDate > today;
    const ended = goal.endDate !== '' && today > goal.endDate;

    const rangeRecords = (records || [])
        .filter(item => item && typeof item.date === 'string'
            && item.date >= goal.startDate
            && (goal.endDate === '' || item.date <= goal.endDate)
            && item.date <= today)
        .slice()
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    let progress = 0;
    let completedAt = null;

    if (goal.kind === 'save') {
        let cum = 0;
        for (let i = 0; i < rangeRecords.length; i += 1) {
            const record = rangeRecords[i];
            cum += record.type === 'income' ? record.amount : -record.amount;
            if (hasTarget && cum >= goal.target) {
                completedAt = record.date;
                // 攒够即终止：后面的流水不再计入，进度停在达成那天
                break;
            }
        }
        progress = cum;
    } else {
        rangeRecords.forEach(record => {
            if (record.type === 'expense') {
                progress += record.amount;
            }
        });
        // 省钱目标到期才判定；守住了记在终止日那天
        if (ended && progress <= goal.target) {
            completedAt = goal.endDate;
        }
    }

    const done = completedAt !== null;
    // 「没达成」只在设了目标额时才有意义；没设金额的存钱目标到期只算「已结束」
    const failed = ended && !done && (goal.kind === 'spend' || hasTarget);
    // 省钱目标已经花超就不必等到期：当场就是「已超支」，否则会出现「已花 1,300 / 上限 1,000 · 进行中」
    const over = goal.kind === 'spend' && hasTarget && progress > goal.target;
    const percent = hasTarget
        ? Math.max(0, Math.min(100, Math.round((progress / goal.target) * 100)))
        : 0;

    let stateText = '进行中';
    if (notStarted) {
        stateText = '未开始';
    } else if (done) {
        stateText = goal.kind === 'spend' ? '已守住' : '已达成';
    } else if (over) {
        stateText = '已超支';
    } else if (ended) {
        if (goal.kind === 'spend') {
            stateText = '已超支';
        } else {
            stateText = hasTarget ? '未达成' : '已结束';
        }
    }

    let progressText = '';
    let gapText = '';
    if (goal.kind === 'spend') {
        progressText = '已花 ¥' + format.formatAmount(progress) + ' / 上限 ¥' + format.formatAmount(goal.target);
        gapText = '还可用 ¥' + format.formatAmount(Math.max(goal.target - progress, 0));
    } else if (hasTarget) {
        progressText = '已攒 ¥' + format.formatAmount(Math.max(progress, 0)) + ' / ¥' + format.formatAmount(goal.target);
        gapText = done
            ? '目标达成'
            : '还差 ¥' + format.formatAmount(Math.max(goal.target - progress, 0));
    } else {
        progressText = progress < 0
            ? '净支出 ¥' + format.formatAmount(-progress)
            : '已攒 ¥' + format.formatAmount(progress);
        gapText = '未设目标额';
    }

    const deadline = deadlineTextOf(goal, today, notStarted, ended);

    // 行尾那句话：达成 / 到期 / 开始 / 剩余天数，一处说清目标处在什么阶段
    let footText = deadline;
    if (done) {
        footText = format.dateLabel(completedAt) + (goal.kind === 'spend' ? ' 守住' : ' 达成');
    } else if (failed) {
        footText = format.dateLabel(goal.endDate) + (goal.kind === 'spend' ? ' 到期超支' : ' 到期未达成');
    } else if (ended) {
        footText = format.dateLabel(goal.endDate) + ' 结束';
    } else if (notStarted) {
        footText = format.dateLabel(goal.startDate) + ' 开始';
    }

    return {
        id: goal.id,
        title: goal.title,
        kind: goal.kind,
        kindText: KIND_TEXT[goal.kind],
        target: goal.target,
        targetText: hasTarget ? format.formatAmount(goal.target) : '',
        hasTarget,
        startDate: goal.startDate,
        startDateLabel: format.dateLabel(goal.startDate),
        endDate: goal.endDate,
        endDateLabel: goal.endDate !== '' ? format.dateLabel(goal.endDate) : '',
        rangeText: dateRangeText(goal.startDate, goal.endDate),
        deadlineText: deadline,
        footText,
        createdAt: goal.createdAt,
        createdAtLabel: format.dateLabel(goal.createdAt),
        progress,
        progressText,
        gapText,
        percent,
        percentText: hasTarget ? percent + '%' : '记录中',
        done,
        failed,
        over,
        notStarted,
        ended,
        completedAt,
        completedAtLabel: completedAt ? format.dateLabel(completedAt) : '',
        stateText,
        barWidth: hasTarget
            ? Math.max(percent, done ? 100 : (percent < 3 && progress > 0 ? 3 : percent)) + '%'
            : '0%',
        barColor: done ? '#2E9E77' : '#D43C33',
    };
}

/* ——— 区间与月份的交叠判断：明细 / 统计 / 日历只看与当前月有关的目标 ——— */
function overlapsMonth(goal, month) {
    const start = String(month) + '-01';
    const end = lastDayOfMonth(month);
    if (goal.startDate > end) {
        return false;
    }
    if (goal.endDate !== '' && goal.endDate < start) {
        return false;
    }
    return true;
}

function dateRangeText(startDate, endDate) {
    const startParts = format.parseDateParts(startDate);
    const endParts = endDate !== '' ? format.parseDateParts(endDate) : null;
    let left = format.dateLabel(startDate);
    if (startParts && endParts && startParts.year !== endParts.year) {
        left = startParts.year + '年' + left;
    }
    if (endDate === '') {
        return left + ' 起';
    }
    let right = format.dateLabel(endDate);
    if (startParts && endParts && startParts.year !== endParts.year) {
        right = endParts.year + '年' + right;
    }
    return left + ' — ' + right;
}

function deadlineTextOf(goal, today, notStarted, ended) {
    if (goal.endDate === '') {
        return '不设终止日';
    }
    if (notStarted) {
        return goal.endDate === goal.startDate ? '仅这一天' : '共 ' + (dayDiff(goal.startDate, goal.endDate) + 1) + ' 天';
    }
    if (ended) {
        return format.dateLabel(goal.endDate) + ' 已到期';
    }
    const left = dayDiff(today, goal.endDate);
    return left === 0 ? '今天到期' : '还剩 ' + left + ' 天';
}

function dayDiff(fromDate, toDate) {
    const from = format.parseDateParts(fromDate);
    const to = format.parseDateParts(toDate);
    if (!from || !to) {
        return 0;
    }
    const a = Date.UTC(from.year, from.month - 1, from.day);
    const b = Date.UTC(to.year, to.month - 1, to.day);
    return Math.round((b - a) / 86400000);
}

function lastDayOfMonth(month) {
    const value = format.padMonth(month);
    const year = Number(value.slice(0, 4));
    const index = Number(value.slice(5, 7));
    return value + '-' + format.pad2(new Date(year, index, 0).getDate());
}

/* ---------- 内部工具（与 budget-store 同一套兜底） ---------- */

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

function toCents(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > AMOUNT_MAX_CENTS) {
        return { ok: false, value: 0 };
    }
    return { ok: true, value: Math.round(number) };
}

function isDate(value) {
    const text = String(value || '');
    const parts = format.parseDateParts(text);
    if (!parts) {
        return false;
    }
    const date = new Date(parts.year, parts.month - 1, parts.day);
    return date.getFullYear() === parts.year
        && date.getMonth() === parts.month - 1
        && date.getDate() === parts.day;
}

/* 读取时做一次兼容：旧数据只有 month，换算成「当月 1 日 → 月末」的区间 */
function normalize(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const target = toCents(raw.target);
    if (title === '' || KINDS.indexOf(raw.kind) === -1 || !target.ok) {
        return null;
    }
    if (raw.kind === 'spend' && target.value <= 0) {
        return null;
    }

    let startDate = isDate(raw.startDate) ? String(raw.startDate) : '';
    let endDate = '';
    if (startDate === '') {
        // 旧版按月目标：month → 整月区间
        if (!/^(\d{4})-(0[1-9]|1[0-2])$/.test(String(raw.month))) {
            return null;
        }
        startDate = String(raw.month) + '-01';
        endDate = lastDayOfMonth(raw.month);
    } else if (raw.endDate !== undefined && raw.endDate !== null && String(raw.endDate) !== '') {
        if (!isDate(raw.endDate)) {
            return null;
        }
        endDate = String(raw.endDate);
        if (endDate < startDate) {
            return null;
        }
    }

    return {
        id: String(raw.id || 'goal-' + Date.now()),
        title,
        kind: raw.kind,
        target: target.value,
        startDate,
        endDate,
        createdAt: isDate(raw.createdAt) ? String(raw.createdAt) : format.currentDate(),
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    };
}

module.exports = {
    KINDS,
    KIND_TEXT,
    list,
    create,
    remove,
    decorate,
    overlapsMonth,
    dateRangeText,
    lastDayOfMonth,
};
