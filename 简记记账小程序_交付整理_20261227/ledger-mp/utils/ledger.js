// 纯聚合函数：把流水数组算成页面直接可渲染的结构，页面不做计算。

const {
    pad2,
    formatAmount,
    formatAmountPlain,
    monthShortLabel,
    dateLabel,
    weekdayLabel,
    shiftMonth,
    parseDateParts,
    padMonth,
    currentDate,
    isSameMonth,
} = require('./format');
const { ACCOUNTS } = require('./constants');

function buildCategoryMap(categories) {
    const map = {};
    (Array.isArray(categories) ? categories : []).forEach(item => {
        if (item && item.id) {
            map[item.id] = item;
        }
    });
    return map;
}

function findCategory(categoryMap, categoryId) {
    if (categoryMap && categoryMap[categoryId]) {
        return categoryMap[categoryId];
    }
    return {
        id: '',
        name: '未分类',
        icon: '📦',
        color: '#9A9A9A',
    };
}

function decorateRecord(record, categoryMap) {
    // 转账：不挂分类，展示「转出 → 转入」，金额中性色
    if (record.type === 'transfer') {
        const from = accountById(record.accountFrom);
        const to = accountById(record.accountTo);
        return {
            id: record.id,
            date: record.date,
            type: record.type,
            name: (from.name || '转出') + ' → ' + (to.name || '转入'),
            icon: '🔁',
            bgColor: hexToRgba('#6E6E6E', 0.16),
            note: record.note || '',
            amountText: formatAmount(record.amount),
            amountClass: 'amount-transfer',
        };
    }
    const category = findCategory(categoryMap, record.categoryId);
    const isIncome = record.type === 'income';
    return {
        id: record.id,
        date: record.date,
        type: record.type,
        name: category.name,
        icon: category.icon,
        bgColor: hexToRgba(category.color, 0.16),
        note: record.note || '',
        amountText: (isIncome ? '+' : '-') + formatAmount(record.amount),
        amountClass: isIncome ? 'amount-in' : 'amount-out',
    };
}

function accountById(id) {
    return ACCOUNTS.find(item => item.id === id) || { id: '', name: '', icon: '' };
}

// 轻量账户余额 = 期初基准 + 基准之后的流水（收入加、支出减、转账从 from 搬到 to）。
//
// 2026-11-26：原来从 0 起累加全部标注账户的记录，导致新用户记一笔就从 ¥0.00
// 跳成负数、想对上真实钱包只能手动补历史账，而且漏记一笔就永久偏掉。
// 现在每个账户可设一次「当前余额」作为锚点，之后只累加 createdAt > at 的流水；
// 基准之前的历史（含没有 createdAt 的旧记录）自动不再计入，不用补账。
//
// baselines: { [accountId]: { amount: 分, at: 校准时间戳 ms } }
// 未设基准的账户保持旧语义（从 0 起、全部标注账户的记录都算），完全向后兼容。
function accountBalances(records, baselines) {
    const baselineMap = (baselines && typeof baselines === 'object' && !Array.isArray(baselines))
        ? baselines : {};
    const starts = {};
    const sinceAt = {};
    const hasBaseline = {};
    ACCOUNTS.forEach(item => {
        const base = baselineMap[item.id];
        const valid = !!(base && Number.isFinite(base.amount));
        hasBaseline[item.id] = valid;
        starts[item.id] = valid ? Math.round(base.amount) : 0;
        sinceAt[item.id] = valid && Number.isFinite(base.at) ? base.at : 0;
    });

    const balances = {};
    ACCOUNTS.forEach(item => {
        balances[item.id] = starts[item.id];
    });

    (Array.isArray(records) ? records : []).forEach(record => {
        if (!record || !Number.isFinite(record.amount) || record.amount <= 0) {
            return;
        }
        const createdAt = Number.isFinite(record.createdAt) ? record.createdAt : 0;
        // 没设基准 → 旧语义不过滤；设了基准 → 只认校准之后新记的流水。
        // 转账按 from / to 各自的基准时间分别判断，避免两边锚点不一致时算错。
        const countIn = id => balances[id] !== undefined
            && (!hasBaseline[id] || createdAt > sinceAt[id]);
        if (record.type === 'income' && countIn(record.account)) {
            balances[record.account] += record.amount;
        } else if (record.type === 'expense' && countIn(record.account)) {
            balances[record.account] -= record.amount;
        } else if (record.type === 'transfer') {
            if (countIn(record.accountFrom)) {
                balances[record.accountFrom] -= record.amount;
            }
            if (countIn(record.accountTo)) {
                balances[record.accountTo] += record.amount;
            }
        }
    });

    return ACCOUNTS.map(item => {
        const delta = balances[item.id] - starts[item.id];
        return {
            id: item.id,
            name: item.name,
            icon: item.icon,
            badge: item.badge,
            tone: item.tone,
            toneBg: item.toneBg,
            balance: balances[item.id],
            balanceText: formatAmount(balances[item.id]),
            negative: balances[item.id] < 0,
            hasBaseline: hasBaseline[item.id],
            delta,
            deltaText: formatAmount(delta),
            deltaUp: delta > 0,
            deltaDown: delta < 0,
            baselineAt: sinceAt[item.id],
        };
    });
}

function sumByType(records, type) {
    return records.reduce((total, item) => (item.type === type ? total + item.amount : total), 0);
}

function monthSummary(records) {
    const expense = sumByType(records, 'expense');
    const income = sumByType(records, 'income');
    return {
        expense,
        income,
        balance: income - expense,
        count: records.length,
        expenseText: formatAmount(expense),
        incomeText: formatAmount(income),
        balanceText: formatAmount(Math.abs(income - expense)),
        balanceNegative: income - expense < 0,
    };
}

// '2026-11-01' -> '2026年11月1日'：搜索结果会跨年月，必须带年
function fullDateLabel(dateText) {
    const parts = parseDateParts(dateText);
    if (!parts) {
        return dateText || '';
    }
    return String(parts.year) + '年' + String(parts.month) + '月' + String(parts.day) + '日';
}

function groupByDate(records, categoryMap, options) {
    const opts = options || {};
    const buckets = {};
    const order = [];

    records.forEach(record => {
        if (!buckets[record.date]) {
            buckets[record.date] = {
                date: record.date,
                dateLabel: opts.showYear ? fullDateLabel(record.date) : dateLabel(record.date),
                weekday: weekdayLabel(record.date),
                expense: 0,
                income: 0,
                items: [],
            };
            order.push(record.date);
        }
        const bucket = buckets[record.date];
        bucket.items.push(decorateRecord(record, categoryMap));
        // 转账既不是支出也不是收入，只进明细行，不进日汇总
        if (record.type === 'income') {
            bucket.income += record.amount;
        } else if (record.type === 'expense') {
            bucket.expense += record.amount;
        }
    });

    return order.map(date => {
        const bucket = buckets[date];
        const parts = [];
        if (bucket.expense > 0) {
            parts.push('支出 ' + formatAmount(bucket.expense));
        }
        if (bucket.income > 0) {
            parts.push('收入 ' + formatAmount(bucket.income));
        }
        return {
            date: bucket.date,
            dateLabel: bucket.dateLabel,
            weekday: bucket.weekday,
            summaryText: parts.join(' · '),
            // 数值金额：给周汇总等上层聚合用，装饰后的 items 里只有展示文本
            expense: bucket.expense,
            income: bucket.income,
            items: bucket.items,
        };
    });
}

// 搜索：多个关键词按「都要命中」处理（空格分隔），命中备注、分类名、金额、日期或收支类型。
// 纯过滤，不做排序——传入的流水已是按日期倒序，过滤后顺序不变。
const NUMERIC_TOKEN = /^\d+(?:\.\d{0,2})?$/;

function searchRecords(records, categoryMap, keyword) {
    const source = Array.isArray(records) ? records : [];
    const raw = String(keyword === undefined || keyword === null ? '' : keyword).trim();
    const tokens = raw.toLowerCase().split(/\s+/).filter(token => token !== '');
    if (tokens.length === 0) {
        return { records: [], count: 0, keyword: '' };
    }
    const matched = source.filter(record => tokens.every(token => tokenMatches(record, categoryMap, token)));
    return { records: matched, count: matched.length, keyword: raw };
}

// 数字关键词优先当金额看（25 命中 25.00、25.50），其次当备注里的数字，
// 长度够了才当日期（2026、202611）——避免搜「25」把 2025 年的账全翻出来。
function tokenMatches(record, categoryMap, token) {
    const category = findCategory(categoryMap, record.categoryId);
    const note = String(record.note || '').toLowerCase();
    const name = String(category.name || '').toLowerCase();
    const typeText = record.type === 'income' ? '收入' : (record.type === 'transfer' ? '转账' : '支出');
    const dates = [String(record.date || ''), dateLabel(record.date), fullDateLabel(record.date)];

    if (amountMatches(record, token)) {
        return true;
    }

    if (NUMERIC_TOKEN.test(token)) {
        if (note.indexOf(token) !== -1) {
            return true;
        }
        if (token.length >= 4) {
            return dates.some(field => field.indexOf(token) !== -1);
        }
        return false;
    }

    if (note.indexOf(token) !== -1 || name.indexOf(token) !== -1 || typeText.indexOf(token) !== -1) {
        return true;
    }
    return dates.some(field => field.indexOf(token) !== -1);
}

// 金额按「前缀 + 小数点边界」匹配：25 命中 25.00，但不命中 250.00
function amountMatches(record, token) {
    const plain = formatAmountPlain(record.amount);
    if (plain.indexOf(token) === 0) {
        if (token.indexOf('.') !== -1) {
            return true;
        }
        const rest = plain.charAt(token.length);
        if (rest === '' || rest === '.') {
            return true;
        }
    }
    if (token.indexOf(',') !== -1) {
        return formatAmount(record.amount).indexOf(token) !== -1;
    }
    return false;
}

function categoryRank(records, categoryMap, type) {
    const filtered = records.filter(record => record.type === type);
    const total = sumByType(filtered, type);
    const buckets = {};
    const keys = [];

    filtered.forEach(record => {
        const key = record.categoryId || 'unknown';
        if (!buckets[key]) {
            buckets[key] = { categoryId: key, amount: 0, count: 0 };
            keys.push(key);
        }
        buckets[key].amount += record.amount;
        buckets[key].count += 1;
    });

    const rows = keys.map(key => {
        const bucket = buckets[key];
        const category = findCategory(categoryMap, bucket.categoryId);
        const percent = total > 0 ? Math.round((bucket.amount / total) * 100) : 0;
        return {
            id: bucket.categoryId,
            name: category.name,
            icon: category.icon,
            color: category.color,
            bgColor: hexToRgba(category.color, 0.16),
            barColor: hexToRgba(category.color, 0.85),
            amountText: formatAmount(bucket.amount),
            countText: bucket.count + ' 笔',
            percentText: percent + '%',
            barWidth: Math.max(percent, 3) + '%',
            amount: bucket.amount,
        };
    });

    rows.sort((left, right) => right.amount - left.amount);
    return { rows, total, totalText: formatAmount(total) };
}

function monthlyTrend(allRecords, endMonth, monthCount) {
    const size = monthCount && monthCount > 0 ? monthCount : 6;
    const months = [];
    for (let i = size - 1; i >= 0; i -= 1) {
        months.push(shiftMonth(endMonth, -i));
    }

    const totals = months.map(month => ({
        month,
        label: monthShortLabel(month),
        expense: 0,
        income: 0,
        current: month === endMonth,
    }));

    allRecords.forEach(record => {
        const index = months.indexOf(record.date.slice(0, 7));
        if (index === -1) {
            return;
        }
        if (record.type === 'income') {
            totals[index].income += record.amount;
        } else if (record.type === 'expense') {
            totals[index].expense += record.amount;
        }
    });

    let max = 1;
    totals.forEach(item => {
        if (item.expense > max) {
            max = item.expense;
        }
    });

    return totals.map(item => ({
        month: item.month,
        label: item.label,
        amountText: formatAmount(item.expense),
        barHeight: item.expense > 0 ? Math.max(Math.round((item.expense / max) * 100), 6) : 2,
        isEmpty: item.expense === 0,
        current: item.current,
    }));
}

/* ---------- 年度对比 ---------- */

function yearOfDate(dateText) {
    return typeof dateText === 'string' ? dateText.slice(0, 4) : '';
}

// 有流水的年份，由近到远；无数据返回空数组
function availableYears(allRecords) {
    const seen = {};
    allRecords.forEach(record => {
        const year = yearOfDate(record.date);
        if (/^\d{4}$/.test(year)) {
            seen[year] = true;
        }
    });
    return Object.keys(seen).map(Number).sort((left, right) => right - left);
}

function recordsOfYear(allRecords, year) {
    const key = String(year);
    return allRecords.filter(record => yearOfDate(record.date) === key);
}

// 同比：基数为 0 时不编百分比，只说「新增」；支出涨=坏，收入涨=好
function yearDelta(current, previous, kind) {
    const diff = current - previous;
    if (previous === 0) {
        if (current === 0) {
            return { text: '—', trend: 'flat' };
        }
        return {
            text: kind === 'income' ? '新增收入' : '新增支出',
            trend: kind === 'income' ? 'good' : 'bad',
        };
    }
    const percent = Math.round((Math.abs(diff) * 1000) / previous) / 10;
    if (percent < 0.1) {
        return { text: '持平', trend: 'flat' };
    }
    return {
        text: (diff > 0 ? '↑' : '↓') + String(percent) + '%',
        trend: (kind === 'income' ? diff > 0 : diff < 0) ? 'good' : 'bad',
    };
}

function yearCompare(allRecords, year, prevYear) {
    const current = monthSummary(recordsOfYear(allRecords, year));
    const previous = monthSummary(recordsOfYear(allRecords, prevYear));
    return {
        current,
        previous,
        prevEmpty: previous.count === 0,
        expenseDelta: yearDelta(current.expense, previous.expense, 'expense'),
        incomeDelta: yearDelta(current.income, previous.income, 'income'),
    };
}

// 12 个月双柱：两年共用一条基准高度，柱子才有可比性
function monthlyCompare(allRecords, year, prevYear, type) {
    const rows = [];
    for (let month = 1; month <= 12; month += 1) {
        rows.push({ label: String(month), current: 0, prev: 0 });
    }
    const currentKey = String(year);
    const prevKey = String(prevYear);

    allRecords.forEach(record => {
        if (record.type !== type) {
            return;
        }
        const month = Number(record.date.slice(5, 7));
        if (!(month >= 1 && month <= 12)) {
            return;
        }
        const key = yearOfDate(record.date);
        if (key === currentKey) {
            rows[month - 1].current += record.amount;
        } else if (key === prevKey) {
            rows[month - 1].prev += record.amount;
        }
    });

    let max = 0;
    rows.forEach(row => {
        if (row.current > max) {
            max = row.current;
        }
        if (row.prev > max) {
            max = row.prev;
        }
    });
    const base = max > 0 ? max : 1;

    const now = new Date();
    const nowYear = now.getFullYear();
    const nowMonth = now.getMonth() + 1;

    return rows.map((row, index) => ({
        label: row.label,
        currentText: formatAmount(row.current),
        prevText: formatAmount(row.prev),
        currentHeight: row.current > 0 ? Math.max(Math.round((row.current / base) * 100), 4) : 0,
        prevHeight: row.prev > 0 ? Math.max(Math.round((row.prev / base) * 100), 4) : 0,
        hasCurrent: row.current > 0,
        hasPrev: row.prev > 0,
        future: year === nowYear && index + 1 > nowMonth,
    }));
}

// 分类年度对比：只要两年中任意一年有数据就保留，便于看出「某个分类消失了」
function categoryYearCompare(allRecords, categoryMap, type, year, prevYear) {
    const buckets = {};
    const order = [];
    const currentKey = String(year);
    const prevKey = String(prevYear);

    allRecords.forEach(record => {
        if (record.type !== type) {
            return;
        }
        const key = yearOfDate(record.date);
        if (key !== currentKey && key !== prevKey) {
            return;
        }
        const id = record.categoryId || 'unknown';
        if (!buckets[id]) {
            buckets[id] = { id, current: 0, prev: 0, count: 0 };
            order.push(id);
        }
        if (key === currentKey) {
            buckets[id].current += record.amount;
            buckets[id].count += 1;
        } else {
            buckets[id].prev += record.amount;
        }
    });

    let total = 0;
    let max = 0;
    const rows = order.map(id => {
        const bucket = buckets[id];
        const category = findCategory(categoryMap, id);
        const delta = yearDelta(bucket.current, bucket.prev, type);
        total += bucket.current;
        if (bucket.current > max) {
            max = bucket.current;
        }
        return {
            id,
            name: category.name,
            icon: category.icon,
            bgColor: hexToRgba(category.color, 0.16),
            barColor: hexToRgba(category.color, 0.85),
            currentText: formatAmount(bucket.current),
            prevText: formatAmount(bucket.prev),
            countText: bucket.count > 0 ? String(bucket.count) + ' 笔' : '本年无',
            deltaText: delta.text,
            deltaTrend: delta.trend,
            amount: bucket.current,
            prevAmount: bucket.prev,
            barWidth: '0%',
        };
    });

    const base = max > 0 ? max : 1;
    rows.forEach(row => {
        row.barWidth = row.amount > 0 ? Math.max(Math.round((row.amount / base) * 100), 3) + '%' : '0%';
    });
    rows.sort((left, right) => (right.amount - left.amount) || (right.prevAmount - left.prevAmount));

    return { rows, total, totalText: formatAmount(total) };
}

// 历年总览：每年一行，用于「一眼看完全部年份」与点选切换
function yearSummaryList(allRecords) {
    const totals = {};
    allRecords.forEach(record => {
        const key = yearOfDate(record.date);
        if (!/^\d{4}$/.test(key)) {
            return;
        }
        if (!totals[key]) {
            totals[key] = { expense: 0, income: 0, count: 0 };
        }
        if (record.type === 'income') {
            totals[key].income += record.amount;
        } else if (record.type === 'expense') {
            totals[key].expense += record.amount;
        }
        totals[key].count += 1;
    });

    return Object.keys(totals)
        .map(Number)
        .sort((left, right) => right - left)
        .map(year => {
            const current = totals[String(year)];
            const previous = totals[String(year - 1)] || { expense: 0, income: 0 };
            const balance = current.income - current.expense;
            const delta = yearDelta(current.expense, previous.expense, 'expense');
            return {
                year,
                yearText: String(year),
                expenseText: formatAmount(current.expense),
                incomeText: formatAmount(current.income),
                balanceText: formatAmount(Math.abs(balance)),
                balanceNegative: balance < 0,
                countText: String(current.count) + ' 笔',
                expenseDeltaText: delta.text,
                expenseDeltaTrend: delta.trend,
            };
        });
}

/* ---------- 月度预算 ---------- */

const LEVEL_NONE = 'none';
const LEVEL_SAFE = 'safe';
const LEVEL_WARN = 'warn';
const LEVEL_OVER = 'over';

const LEVEL_COLOR = {
    none: '#C8C8C8',
    safe: '#2E9E77',
    warn: '#C97A2B',
    over: '#D43C33',
};

// 68.5% / 68% —— 只保留一位小数，整数不带 .0
function percentLabel(percent) {
    const value = Math.round(percent * 10) / 10;
    return (value % 1 === 0 ? String(value) : value.toFixed(1)) + '%';
}

// 80% 起提醒，超过总额算超支
function budgetLevelOf(used, limit) {
    if (!(limit > 0)) {
        return LEVEL_NONE;
    }
    if (used > limit) {
        return LEVEL_OVER;
    }
    if (used * 100 >= limit * 80) {
        return LEVEL_WARN;
    }
    return LEVEL_SAFE;
}

// 预算进度：总额为 0 视为未设置，此时 hasBudget 为 false，页面改展示设置引导
function budgetProgress(expenseCents, totalCents) {
    const used = Math.max(0, Math.round(Number(expenseCents) || 0));
    const total = Math.max(0, Math.round(Number(totalCents) || 0));
    if (total <= 0) {
        return {
            hasBudget: false,
            used,
            total: 0,
            usedText: formatAmount(used),
            totalText: '0.00',
            remainText: '0.00',
            remainNegative: false,
            percent: 0,
            percentText: '0%',
            level: LEVEL_NONE,
            levelClass: 'lv-none',
            barColor: LEVEL_COLOR.none,
            barWidth: '0%',
            tipText: '',
            overText: '',
        };
    }

    const percent = Math.round((used * 1000) / total) / 10;
    const remain = total - used;
    const level = budgetLevelOf(used, total);
    const barPercent = Math.min(percent, 100);

    return {
        hasBudget: true,
        used,
        total,
        usedText: formatAmount(used),
        totalText: formatAmount(total),
        remainText: formatAmount(Math.abs(remain)),
        remainNegative: remain < 0,
        percent,
        percentText: percentLabel(percent),
        level,
        levelClass: 'lv-' + level,
        barColor: LEVEL_COLOR[level],
        barWidth: used > 0 ? Math.max(barPercent, 1.5) + '%' : '0%',
        tipText: remain < 0
            ? '超支 ¥' + formatAmount(Math.abs(remain))
            : '还剩 ¥' + formatAmount(remain),
        overText: remain < 0 ? '已超支' : '',
    };
}

// 分类额度：已用 / 额度 / 使用率 / 剩余。隐藏且未设额度的分类不展示。
function budgetCategoryRows(records, categories, limits) {
    const limitMap = limits !== null && typeof limits === 'object' ? limits : {};
    const usedMap = {};
    records.forEach(record => {
        // 转账不挂分类也不算支出，预算已用只看支出
        if (record.type !== 'expense') {
            return;
        }
        const key = record.categoryId || 'unknown';
        usedMap[key] = (usedMap[key] || 0) + record.amount;
    });

    const rows = [];
    (Array.isArray(categories) ? categories : []).forEach(category => {
        if (!category || !category.id) {
            return;
        }
        // 预算是支出预算：收入分类即使曾经设过额度也不进列表，否则整页会混着「工资 0.00 未设额度」
        if (category.type === 'income') {
            return;
        }
        const limit = Math.max(0, Math.round(Number(limitMap[category.id]) || 0));
        if (category.hidden && limit <= 0) {
            return;
        }
        const used = usedMap[category.id] || 0;
        const level = budgetLevelOf(used, limit);
        const percent = limit > 0 ? Math.round((used * 1000) / limit) / 10 : 0;
        rows.push({
            id: category.id,
            name: category.name,
            icon: category.icon,
            bgColor: hexToRgba(category.color, 0.16),
            used,
            usedText: formatAmount(used),
            hasLimit: limit > 0,
            limit,
            limitText: limit > 0 ? formatAmount(limit) : '',
            percent: limit > 0 ? percent : 0,
            percentText: limit > 0 ? percentLabel(percent) : '',
            level,
            levelClass: 'lv-' + level,
            barColor: LEVEL_COLOR[level],
            barWidth: limit > 0 && used > 0 ? Math.max(Math.min(percent, 100), 1.5) + '%' : '0%',
            tipText: limit > 0
                ? (used > limit
                    ? '超支 ¥' + formatAmount(used - limit)
                    : '剩 ¥' + formatAmount(limit - used))
                : '未设额度',
        });
    });

    return rows;
}

// 分类额度合计：用于判断是否超过总预算
function budgetLimitSum(limits) {
    const map = limits !== null && typeof limits === 'object' ? limits : {};
    return Object.keys(map).reduce((sum, key) => {
        const value = Number(map[key]);
        return sum + (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
    }, 0);
}

function overallStats(allRecords) {
    const days = {};
    allRecords.forEach(record => {
        days[record.date] = true;
    });
    const expense = sumByType(allRecords, 'expense');
    const income = sumByType(allRecords, 'income');
    return {
        count: allRecords.length,
        countText: String(allRecords.length),
        dayCount: Object.keys(days).length,
        dayCountText: String(Object.keys(days).length),
        expense,
        income,
        expenseText: formatAmount(expense),
        incomeText: formatAmount(income),
    };
}

// 单日支出强度分档：0 = 无支出，1~4 由浅到深，用于日历色块
function calendarLevel(expense, maxExpense) {
    if (!(expense > 0) || !(maxExpense > 0)) {
        return 0;
    }
    const ratio = expense / maxExpense;
    if (ratio <= 0.25) {
        return 1;
    }
    if (ratio <= 0.5) {
        return 2;
    }
    if (ratio <= 0.75) {
        return 3;
    }
    return 4;
}

// 日历格子里的迷你金额：取整到元，过万用「万」，保证最窄格子也不溢出
function shortMoney(cents) {
    const yuan = Math.round(Math.abs(Number(cents) || 0) / 100);
    if (yuan >= 10000) {
        const wan = yuan / 10000;
        return (wan >= 10 ? String(Math.round(wan)) : wan.toFixed(1)) + '万';
    }
    return String(yuan);
}

// 月历：以周一为第一列，前后补足整周；每格带当日收支、强度档位、迷你金额
function calendarMonth(allRecords, month) {
    const value = padMonth(month);
    const year = Number(value.slice(0, 4));
    const monthIndex = Number(value.slice(5, 7)) - 1;
    const source = Array.isArray(allRecords) ? allRecords : [];
    const todayText = currentDate();

    const daily = {};
    let expense = 0;
    let income = 0;
    let count = 0;
    source.forEach(record => {
        if (!record || typeof record.date !== 'string' || !isSameMonth(record.date, value)) {
            return;
        }
        const bucket = daily[record.date] || (daily[record.date] = { expense: 0, income: 0, count: 0 });
        bucket.count += 1;
        count += 1;
        if (record.type === 'income') {
            bucket.income += record.amount;
            income += record.amount;
        } else if (record.type === 'expense') {
            bucket.expense += record.amount;
            expense += record.amount;
        }
    });

    let maxExpense = 0;
    let activeDays = 0;
    Object.keys(daily).forEach(date => {
        if (daily[date].expense > maxExpense) {
            maxExpense = daily[date].expense;
        }
        if (daily[date].count > 0) {
            activeDays += 1;
        }
    });

    // 周一为第一列：周日(0) 变成第 7 列
    const firstWeekday = new Date(year, monthIndex, 1).getDay();
    const lead = (firstWeekday + 6) % 7;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const cellCount = Math.ceil((lead + daysInMonth) / 7) * 7;

    const cells = [];
    for (let index = 0; index < cellCount; index += 1) {
        const dayOffset = index - lead + 1;
        const target = new Date(year, monthIndex, dayOffset);
        const dateText = String(target.getFullYear()) + '-' + pad2(target.getMonth() + 1) + '-' + pad2(target.getDate());
        const inMonth = dayOffset >= 1 && dayOffset <= daysInMonth;
        const bucket = inMonth ? daily[dateText] : null;
        const dayExpense = bucket ? bucket.expense : 0;
        cells.push({
            key: 'cell-' + String(index),
            date: dateText,
            day: target.getDate(),
            inMonth,
            today: dateText === todayText,
            hasRecord: !!bucket && bucket.count > 0,
            level: inMonth ? calendarLevel(dayExpense, maxExpense) : 0,
            amountText: dayExpense > 0 ? shortMoney(dayExpense) : '',
        });
    }

    return {
        month: value,
        monthLabel: value.slice(0, 4) + '年' + String(monthIndex + 1) + '月',
        weekdays: ['一', '二', '三', '四', '五', '六', '日'],
        rows: cellCount / 7,
        cells,
        summary: {
            expense,
            income,
            count,
            activeDays,
            expenseText: formatAmount(expense),
            incomeText: formatAmount(income),
            avgText: activeDays > 0 ? formatAmount(Math.round(expense / activeDays)) : formatAmount(0),
        },
        maxExpenseText: maxExpense > 0 ? formatAmount(maxExpense) : formatAmount(0),
    };
}

// ———————— 月度报告 ————————
// 把「这个月花了多少」拆成几件人话能读的事：日均、最大单笔、结构占比、环比、以及结论句。
// 口径：日均的分母，当前月按「已过天数」，历史月按整月天数——否则月初算出来会把日均放得很大。

function monthSpan(month) {
    const value = padMonth(month);
    const year = Number(value.slice(0, 4));
    const monthIndex = Number(value.slice(5, 7)) - 1;
    const today = currentDate();
    const isCurrent = value === today.slice(0, 7);
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const passed = Math.min(daysInMonth, Math.max(1, Number(today.slice(8, 10))));
    return { isCurrent, daysInMonth, passed, span: isCurrent ? passed : daysInMonth };
}

// 结构条：前 5 个分类单列，剩下的合并成「其他」。比例太小的段直接并进其他，
// 否则会出现宽度 0.3% 的细线，既看不见又占位。
function buildStructure(rows, total) {
    if (!(total > 0) || rows.length === 0) {
        return [];
    }
    const main = [];
    let otherAmount = 0;
    rows.forEach(row => {
        const ratio = (row.amount / total) * 100;
        if (main.length < 5 && ratio >= 2) {
            main.push({
                key: 'seg-' + row.id,
                name: row.name,
                color: hexToRgba(row.color, 0.78),
                percent: ratio,
                width: ratio.toFixed(1) + '%',
                label: ratio >= 9 ? Math.round(ratio) + '%' : '',
                amountText: row.amountText,
            });
        } else {
            otherAmount += row.amount;
        }
    });
    if (otherAmount > 0) {
        const ratio = (otherAmount / total) * 100;
        main.push({
            key: 'seg-other',
            name: '其他',
            color: 'rgba(150, 160, 153, 0.6)',
            percent: ratio,
            width: ratio.toFixed(1) + '%',
            label: ratio >= 9 ? Math.round(ratio) + '%' : '',
            amountText: formatAmount(otherAmount),
        });
    }
    return main;
}

// 结论句：最多三条。从「整体」到「具体」，且不重复点名同一件事——
// 第一条已经说了 top 分类，后面就别再围着它转，换成环比和单笔视角。
function buildInsights(options) {
    const list = [];
    const { top, compare, biggest, recordCount, expenseCount, expenseAvgText } = options;

    if (top && top.percent >= 28) {
        list.push('「' + top.name + '」占了 ' + Math.round(top.percent) + '%，是这个月最大的去处');
    } else if (top && recordCount >= 3) {
        list.push('花得最多的是「' + top.name + '」，共 ¥' + top.amountText);
    }

    if (compare.has && Math.abs(compare.percent) >= 5) {
        list.push(compare.percent > 0
            ? '比上月多花 ¥' + formatAmount(compare.deltaAmount) + '，多出来的部分要留意'
            : '比上月少花 ¥' + formatAmount(-compare.deltaAmount) + '，这个月更稳一些');
    }

    // 最大单笔只在它「不是 top 分类」时单独说，否则和第一条重复
    if (biggest && biggest.amount >= 30000 && (!top || biggest.name !== top.name)) {
        list.push('最大一笔是 ' + biggest.dateLabel + ' 的「' + biggest.name + '」，¥' + biggest.amountText);
    } else if (expenseCount >= 3 && expenseAvgText) {
        list.push('平均每笔 ¥' + expenseAvgText + '，共 ' + expenseCount + ' 笔支出');
    }

    return list.slice(0, 3);
}

function monthReport(currentRecords, prevRecords, month, categoryMap) {
    const current = Array.isArray(currentRecords) ? currentRecords : [];
    const previous = Array.isArray(prevRecords) ? prevRecords : [];
    const value = padMonth(month);
    const map = categoryMap || {};
    const summary = monthSummary(current);
    const prevSummary = monthSummary(previous);
    const range = monthSpan(value);

    const expenseList = current.filter(record => record.type === 'expense');
    const daySet = {};
    current.forEach(record => {
        if (record && record.date) {
            daySet[record.date] = true;
        }
    });
    const activeDays = Object.keys(daySet).length;

    // 最大单笔
    let biggest = null;
    expenseList.forEach(record => {
        if (!biggest || record.amount > biggest.amount) {
            biggest = record;
        }
    });
    let biggestView = null;
    if (biggest) {
        const category = findCategory(map, biggest.categoryId);
        biggestView = {
            id: biggest.id,
            name: category.name,
            icon: category.icon,
            bgColor: hexToRgba(category.color, 0.16),
            note: biggest.note || '',
            amount: biggest.amount,
            amountText: formatAmount(biggest.amount),
            dateLabel: dateLabel(biggest.date),
        };
    }

    const rank = categoryRank(current, map, 'expense');
    const incomeRank = categoryRank(current, map, 'income');
    const structure = buildStructure(rank.rows, rank.total);
    const incomeStructure = buildStructure(incomeRank.rows, incomeRank.total);

    const deltaAmount = summary.expense - prevSummary.expense;
    const compare = {
        has: prevSummary.expense > 0,
        deltaAmount,
        percent: prevSummary.expense > 0
            ? Math.round((deltaAmount / prevSummary.expense) * 1000) / 10
            : 0,
        previousText: prevSummary.expenseText,
        cls: deltaAmount > 0 ? 'up' : (deltaAmount < 0 ? 'down' : 'flat'),
        text: prevSummary.expense > 0
            ? (deltaAmount > 0
                ? '比上月多花 ¥' + formatAmount(deltaAmount)
                : (deltaAmount < 0 ? '比上月少花 ¥' + formatAmount(-deltaAmount) : '与上月持平'))
            : '',
    };

    const top = rank.rows.length > 0
        ? {
            name: rank.rows[0].name,
            icon: rank.rows[0].icon,
            bgColor: rank.rows[0].bgColor,
            amountText: rank.rows[0].amountText,
            percent: rank.rows[0].amount / (rank.total || 1) * 100,
            countText: rank.rows[0].countText,
        }
        : null;

    const expenseCount = expenseList.length;
    const insights = buildInsights({
        top,
        compare,
        biggest: biggestView,
        recordCount: current.length,
        expenseCount,
        expenseAvgText: expenseCount > 0 ? formatAmount(Math.round(rank.total / expenseCount)) : '',
    });

    // 日均位数过多时页面降一档字号，避免大字挤到右侧两格
    const avgText = formatAmount(Math.round(summary.expense / range.span));

    return {
        month: value,
        monthLabel: value.slice(0, 4) + '年' + String(Number(value.slice(5, 7))) + '月',
        hasData: current.length > 0,
        expense: summary.expense,
        income: summary.income,
        balance: summary.balance,
        expenseText: summary.expenseText,
        incomeText: summary.incomeText,
        balanceText: summary.balanceText,
        balanceNegative: summary.balanceNegative,
        avgText,
        avgLong: avgText.length > 8,
        avgHint: range.isCurrent ? '按已过 ' + range.passed + ' 天算' : '按整月 ' + range.daysInMonth + ' 天算',
        activeDays,
        activeDaysText: String(activeDays),
        recordCount: current.length,
        recordCountText: String(current.length),
        top,
        biggest: biggestView,
        structure,
        structures: { expense: structure, income: incomeStructure },
        compare,
        insights,
    };
}

// '#RRGGBB' -> 'rgba(r, g, b, alpha)'
function hexToRgba(hex, alpha) {
    const value = typeof hex === 'string' ? hex.trim() : '';
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
        return 'rgba(151, 162, 154, ' + String(alpha) + ')';
    }
    const r = parseInt(value.slice(1, 3), 16);
    const g = parseInt(value.slice(3, 5), 16);
    const b = parseInt(value.slice(5, 7), 16);
    return 'rgba(' + String(r) + ', ' + String(g) + ', ' + String(b) + ', ' + String(alpha) + ')';
}

module.exports = {
    buildCategoryMap,
    decorateRecord,
    accountBalances,
    monthSummary,
    groupByDate,
    fullDateLabel,
    searchRecords,
    categoryRank,
    monthlyTrend,
    overallStats,
    availableYears,
    yearCompare,
    yearSummaryList,
    monthlyCompare,
    categoryYearCompare,
    yearDelta,
    budgetProgress,
    budgetCategoryRows,
    budgetLimitSum,
    calendarMonth,
    calendarLevel,
    shortMoney,
    monthReport,
    hexToRgba,
};
