// 账单导入：把「简记」导出的 CSV（或结构相近的表格）解析成流水。
// 纯函数，不碰 wx，便于单测。页面只负责取文件 / 剪贴板，然后调用 analyze。
//
// 支持的列：日期、类型、分类、金额(元)、备注（顺序固定，也可带表头、列序任意）
// 兼容：BOM、CRLF、字段内含逗号/引号/换行、金额带 ¥ 与千分位、日期写 2026/11/1 或 2026年11月1日

const { RECORD_TYPE, AMOUNT_MAX_CENTS, TYPE_TEXT } = require('./constants');
const { toCents } = require('./format');

const NOTE_MAX_LENGTH = 40;
const FALLBACK_ID = {
    expense: 'exp_other',
    income: 'inc_other',
};

/* ---------- CSV 解析 ---------- */

// 逐字符扫描：支持双引号包裹、"" 转义、字段内换行
function parseRows(text) {
    const source = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        if (inQuotes) {
            if (ch === '"') {
                if (source[i + 1] === '"') {
                    cell += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                cell += ch;
            }
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(cell);
            cell = '';
        } else if (ch === '\n') {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else if (ch !== '\r') {
            cell += ch;
        }
    }
    if (cell !== '' || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return rows.filter(item => item.some(cellText => String(cellText).trim() !== ''));
}

/* ---------- 字段归一化 ---------- */

const HEADER_ALIASES = {
    date: ['日期', '时间', 'date'],
    type: ['类型', '收支', 'type'],
    category: ['分类', '类别', 'category'],
    note: ['备注', '说明', '备注信息', 'note'],
};

function pad2(value) {
    return value < 10 ? '0' + value : String(value);
}

// 2026-11-01 / 2026/11/1 / 2026.11.1 / 2026年11月1日 / 2026-11-01 00:00:00 → 2026-11-01
function normalizeDate(raw) {
    const text = String(raw || '')
        .trim()
        .replace(/[年月/.]/g, '-')
        .replace(/[日号]/g, '')
        .trim();
    const matched = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
    if (!matched) {
        return '';
    }
    const year = Number(matched[1]);
    const month = Number(matched[2]);
    const day = Number(matched[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return '';
    }
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return '';
    }
    return String(year) + '-' + pad2(month) + '-' + pad2(day);
}

// 去掉 ¥ / 千分位 / 空格；负号单独记下来，交给类型判断用
function parseAmountCell(raw) {
    let text = String(raw === undefined || raw === null ? '' : raw)
        .trim()
        .replace(/[¥￥\s]/g, '')
        .replace(/,/g, '');
    let negative = false;
    if (text.charAt(0) === '-') {
        negative = true;
        text = text.slice(1);
    } else if (text.charAt(0) === '+') {
        text = text.slice(1);
    }
    const cents = toCents(text);
    if (!Number.isFinite(cents)) {
        return NaN;
    }
    return negative ? -cents : cents;
}

// 类型列：中文 / 英文 / 正负号；留空按支出处理（账单导出不会为空，手工整理的表格常常不写）
function parseTypeCell(raw, amountCents) {
    const text = String(raw || '').trim().toLowerCase();
    if (text === '' || text === '-' || text === TYPE_TEXT.expense || text === 'expense') {
        return RECORD_TYPE.EXPENSE;
    }
    if (text === '+' || text === TYPE_TEXT.income || text === 'income') {
        return RECORD_TYPE.INCOME;
    }
    if (amountCents < 0) {
        return RECORD_TYPE.EXPENSE;
    }
    return '';
}

function findHeaderIndex(headerRow) {
    const cells = headerRow.map(cell => String(cell).trim().toLowerCase());
    const indexOfAny = names => {
        for (let i = 0; i < cells.length; i += 1) {
            if (names.indexOf(cells[i]) !== -1) {
                return i;
            }
        }
        return -1;
    };
    const dateIndex = indexOfAny(HEADER_ALIASES.date);
    if (dateIndex === -1) {
        return null;
    }
    const amountIndex = cells.findIndex(cell => cell.indexOf('金额') === 0 || cell === 'amount');
    return {
        date: dateIndex,
        type: indexOfAny(HEADER_ALIASES.type),
        category: indexOfAny(HEADER_ALIASES.category),
        amount: amountIndex,
        note: indexOfAny(HEADER_ALIASES.note),
    };
}

/* ---------- 分析 ---------- */

function buildCategoryLookup(categories) {
    const byTypeAndName = {};
    const idsByType = {};
    (Array.isArray(categories) ? categories : []).forEach(item => {
        if (!item || typeof item.id !== 'string' || item.id === '') {
            return;
        }
        const type = item.type === RECORD_TYPE.INCOME ? RECORD_TYPE.INCOME : RECORD_TYPE.EXPENSE;
        byTypeAndName[type + '|' + String(item.name || '').trim()] = item.id;
        idsByType[type] = idsByType[type] || {};
        idsByType[type][item.id] = true;
    });
    return { byTypeAndName, idsByType };
}

function dedupeKey(record) {
    return [record.date, record.type, record.amount, record.categoryId, record.note].join('|');
}

// 返回：可导入列表 + 无效行 + 重复数 + 落了默认分类的分类名
function analyze(text, options) {
    const opts = options || {};
    const lookup = buildCategoryLookup(opts.categories);
    const existingKeys = {};
    (Array.isArray(opts.existingRecords) ? opts.existingRecords : []).forEach(record => {
        existingKeys[dedupeKey(record)] = true;
    });

    const rows = parseRows(text);
    if (rows.length === 0) {
        return { total: 0, valid: [], invalid: [], duplicateCount: 0, unknownCategories: [], headerSkipped: false };
    }

    const header = findHeaderIndex(rows[0]);
    const columns = header || { date: 0, type: 1, category: 2, amount: 3, note: 4 };
    const startIndex = header ? 1 : 0;

    const valid = [];
    const invalid = [];
    const unknownCategories = [];
    const seenInFile = {};
    let duplicateCount = 0;

    for (let i = startIndex; i < rows.length; i += 1) {
        const row = rows[i];
        const lineNo = i + 1;
        const cellAt = index => (index >= 0 && index < row.length ? row[index] : '');

        const date = normalizeDate(cellAt(columns.date));
        if (date === '') {
            invalid.push({ lineNo, reason: '日期无法识别' });
            continue;
        }

        const amountCents = parseAmountCell(cellAt(columns.amount));
        if (!Number.isFinite(amountCents) || amountCents === 0) {
            invalid.push({ lineNo, reason: '金额无法识别' });
            continue;
        }
        const absCents = Math.abs(amountCents);
        if (absCents > AMOUNT_MAX_CENTS) {
            invalid.push({ lineNo, reason: '金额超出上限' });
            continue;
        }

        const type = parseTypeCell(cellAt(columns.type), amountCents);
        if (type === '') {
            invalid.push({ lineNo, reason: '收支类型无法识别' });
            continue;
        }

        const categoryName = String(cellAt(columns.category) || '').trim();
        let categoryId = lookup.byTypeAndName[type + '|' + categoryName] || '';
        if (categoryId === '') {
            const fallback = FALLBACK_ID[type];
            const available = lookup.idsByType[type] || {};
            categoryId = available[fallback] ? fallback : '';
            if (categoryId === '') {
                invalid.push({ lineNo, reason: '找不到该类型的分类' });
                continue;
            }
            if (categoryName !== '' && unknownCategories.indexOf(categoryName) === -1) {
                unknownCategories.push(categoryName);
            }
        }

        const record = {
            type,
            amount: absCents,
            categoryId,
            note: String(cellAt(columns.note) || '').trim().slice(0, NOTE_MAX_LENGTH),
            date,
            lineNo,
        };

        const key = dedupeKey(record);
        if (existingKeys[key] || seenInFile[key]) {
            duplicateCount += 1;
            continue;
        }
        seenInFile[key] = true;
        valid.push(record);
    }

    return {
        total: rows.length - startIndex,
        valid,
        invalid,
        duplicateCount,
        unknownCategories,
        headerSkipped: !!header,
    };
}

// 给页面用的摘要文案：一句话说清「能进多少、跳过多少、错多少」
function summarize(result) {
    const invalidCount = result.invalid.length;
    const parts = ['共 ' + result.total + ' 行'];
    parts.push('可导入 ' + result.valid.length + ' 笔');
    if (result.duplicateCount > 0) {
        parts.push('跳过重复 ' + result.duplicateCount + ' 条');
    }
    if (invalidCount > 0) {
        const lineNos = result.invalid.slice(0, 3).map(item => '第 ' + item.lineNo + ' 行').join('、');
        parts.push(invalidCount + ' 行格式不对（' + lineNos + (invalidCount > 3 ? ' 等' : '') + '）');
    }
    return parts.join('，');
}

module.exports = {
    parseRows,
    normalizeDate,
    parseAmountCell,
    parseTypeCell,
    analyze,
    summarize,
};
