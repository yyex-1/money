// 微信 / 支付宝官方账单导入适配。
// 两个平台导出的都是 CSV，但列名、编码与散装行完全不同：
//   微信支付账单：首行就是表头「交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注」
//   支付宝账单：前面有若干行散装说明，真正的表头含「交易创建时间」，金额列叫「金额（元）」（全角括号）
// 识别到官方格式就按官方列解析；识别不到就原样交给通用 import-csv。
// 收/支 = 不计收支（如账户间转账、理财买入）的行跳过，不算收支。

const { CATEGORY_ALIASES, AMOUNT_MAX_CENTS, RECORD_TYPE } = require('./constants');
const { toCents } = require('./format');
const genericCsv = require('./import-csv');

const NOTE_MAX_LENGTH = 40;
const FALLBACK_ID = {
    expense: 'exp_other',
    income: 'inc_other',
};

// 只认「成功」的行：失败 / 已关闭 / 全额退款都不进账本（部分退款的行按原金额进，用户可自行改）
const WECHAT_FAIL_WORDS = ['失败', '已关闭', '交易关闭', '已撤销', '已全额退款', '待付款', '已收单'];
const ALIPAY_FAIL_WORDS = ['交易失败', '交易关闭'];

/* ---------- 格式探测 ---------- */

// 返回 'wechat' | 'alipay' | 'generic'，同时给出表头行号与列映射
function detectFormat(text) {
    const rows = genericCsv.parseRows(text);
    for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
        const cells = rows[i].map(cell => String(cell).trim());
        if (cells.indexOf('交易时间') !== -1 && cells.indexOf('收/支') !== -1) {
            return { format: 'wechat', headerIndex: i, columns: mapWechatColumns(cells), rows };
        }
        if (cells.indexOf('交易创建时间') !== -1 && cells.indexOf('收/支') !== -1) {
            return { format: 'alipay', headerIndex: i, columns: mapAlipayColumns(cells), rows };
        }
    }
    return { format: 'generic', headerIndex: -1, columns: null, rows };
}

function mapWechatColumns(cells) {
    return {
        time: indexOf(cells, ['交易时间']),
        counterpart: indexOf(cells, ['交易对方']),
        product: indexOf(cells, ['商品']),
        flow: indexOf(cells, ['收/支']),
        amount: indexOf(cells, ['金额(元)']),
        payChannel: indexOf(cells, ['支付方式']),
        status: indexOf(cells, ['当前状态']),
        note: indexOf(cells, ['备注']),
    };
}

function mapAlipayColumns(cells) {
    return {
        time: indexOf(cells, ['交易创建时间', '付款时间']),
        counterpart: indexOf(cells, ['交易对方']),
        product: indexOf(cells, ['商品名称', '商品说明']),
        flow: indexOf(cells, ['收/支']),
        amount: indexOf(cells, ['金额（元）', '金额(元)']),
        payChannel: indexOf(cells, ['付款方式', '支付方式']),
        status: indexOf(cells, ['交易状态']),
        note: indexOf(cells, ['备注']),
    };
}

function indexOf(cells, names) {
    for (let i = 0; i < cells.length; i += 1) {
        if (names.indexOf(cells[i]) !== -1) {
            return i;
        }
    }
    return -1;
}

/* ---------- 分类映射：交易对方 + 商品名 对着口语别名表挑最长的命中 ---------- */

// 启动时把别名表摊平成 [{text, id}]，按别名长度倒序——「视频会员」优先于「会员」
const ALIAS_LIST = (() => {
    const list = [];
    Object.keys(CATEGORY_ALIASES).forEach(categoryId => {
        CATEGORY_ALIASES[categoryId].forEach(alias => {
            list.push({ text: alias.toLowerCase(), id: categoryId });
        });
    });
    list.sort((a, b) => b.text.length - a.text.length);
    return list;
})();

function mapCategoryByText(text) {
    const source = String(text || '').toLowerCase();
    if (source === '') {
        return '';
    }
    for (let i = 0; i < ALIAS_LIST.length; i += 1) {
        if (source.indexOf(ALIAS_LIST[i].text) !== -1) {
            return ALIAS_LIST[i].id;
        }
    }
    return '';
}

// 别名表只按文案映射，不保证收支类型正确；对不上的类型落到该类型的「其他」
function resolveCategoryId(aliasId, type, lookup, categoryName) {
    const pool = lookup.idsByType[type] || {};
    if (aliasId !== '' && pool[aliasId]) {
        return aliasId;
    }
    const byName = categoryName !== '' ? lookup.byTypeAndName[type + '|' + categoryName] : '';
    if (byName && pool[byName]) {
        return byName;
    }
    return pool[FALLBACK_ID[type]] ? FALLBACK_ID[type] : '';
}

/* ---------- 官方格式解析 ---------- */

function parseOfficialBill(detected, options) {
    const { columns, rows } = detected;
    const lookup = genericCsv.buildCategoryLookup
        ? genericCsv.buildCategoryLookup(options.categories)
        : buildLookupShim(options.categories);
    const existingKeys = {};
    (Array.isArray(options.existingRecords) ? options.existingRecords : []).forEach(record => {
        existingKeys[dedupeKey(record)] = true;
    });

    const valid = [];
    const invalid = [];
    const unknownCategories = [];
    const seenInFile = {};
    let duplicateCount = 0;
    let skippedNeutral = 0;

    for (let i = detected.headerIndex + 1; i < rows.length; i += 1) {
        const row = rows[i];
        const lineNo = i + 1;
        const cellAt = index => (index >= 0 && index < row.length ? String(row[index]).trim() : '');

        // 尾部统计行 / 空行：没有时间或金额的直接跳过，不算错行
        const date = genericCsv.normalizeDate(cellAt(columns.time));
        if (date === '') {
            if (cellAt(columns.amount) === '' || cellAt(columns.flow) === '') {
                continue;
            }
            invalid.push({ lineNo, reason: '日期无法识别' });
            continue;
        }

        // 支付宝「不计收支」的行（账户间转账 / 理财买入卖出）不是收支，跳过
        const flow = cellAt(columns.flow);
        if (flow !== '收入' && flow !== '支出') {
            skippedNeutral += 1;
            continue;
        }
        const type = flow === '收入' ? RECORD_TYPE.INCOME : RECORD_TYPE.EXPENSE;

        // 失败 / 关闭 / 全额退款的行不进账本
        const status = cellAt(columns.status);
        const failWords = detected.format === 'wechat' ? WECHAT_FAIL_WORDS : ALIPAY_FAIL_WORDS;
        if (status !== '' && failWords.some(word => status.indexOf(word) !== -1)) {
            skippedNeutral += 1;
            continue;
        }

        const amountCents = genericCsv.parseAmountCell(cellAt(columns.amount));
        if (!Number.isFinite(amountCents) || amountCents === 0) {
            invalid.push({ lineNo, reason: '金额无法识别' });
            continue;
        }
        if (Math.abs(amountCents) > AMOUNT_MAX_CENTS) {
            invalid.push({ lineNo, reason: '金额超出上限' });
            continue;
        }

        const counterpart = cellAt(columns.counterpart);
        const product = cellAt(columns.product);
        const note = (product !== '' ? product : counterpart).slice(0, NOTE_MAX_LENGTH);

        const aliasId = mapCategoryByText(counterpart + ' ' + product);
        const categoryId = resolveCategoryId(aliasId, type, lookup, '');
        if (categoryId === '') {
            invalid.push({ lineNo, reason: '找不到该类型的分类' });
            continue;
        }
        if (aliasId === '' && unknownCategories.indexOf(note) === -1) {
            unknownCategories.push(note);
        }

        const record = {
            type,
            amount: Math.abs(amountCents),
            categoryId,
            note,
            date,
            account: guessAccount(cellAt(columns.payChannel)),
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
        format: detected.format,
        total: rows.length - detected.headerIndex - 1,
        valid,
        invalid,
        duplicateCount,
        unknownCategories,
        skippedNeutral,
        headerSkipped: true,
    };
}

// 从支付方式列猜账户：零钱 / 零钱通 → 微信，含「银行」「储蓄卡」「信用卡」→ 银行卡，
// 余额 / 余额宝 / 花呗 → 支付宝。认不出的返回空串——不标账户，余额统计跳过，不错算。
function guessAccount(payChannel) {
    const text = String(payChannel || '');
    if (text === '' || text === '/') {
        return '';
    }
    if (text.indexOf('零钱') !== -1) {
        return 'wechat';
    }
    if (text.indexOf('余额宝') !== -1 || text === '余额' || text.indexOf('花呗') !== -1) {
        return 'alipay';
    }
    if (text.indexOf('银行') !== -1 || text.indexOf('储蓄卡') !== -1 || text.indexOf('信用卡') !== -1) {
        return 'bank';
    }
    if (text.indexOf('现金') !== -1) {
        return 'cash';
    }
    return '';
}

function buildLookupShim(categories) {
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

/* ---------- 入口 ---------- */

function analyzeBill(text, options) {
    const opts = options || {};
    const detected = detectFormat(text);
    if (detected.format === 'generic') {
        const result = genericCsv.analyze(text, opts);
        result.format = 'generic';
        return result;
    }
    return parseOfficialBill(detected, opts);
}

function summarize(result) {
    const parts = [];
    if (result.format === 'wechat') {
        parts.push('识别为微信支付账单');
    } else if (result.format === 'alipay') {
        parts.push('识别为支付宝账单');
    }
    parts.push('共 ' + result.total + ' 行');
    parts.push('可导入 ' + result.valid.length + ' 笔');
    if (result.skippedNeutral > 0) {
        parts.push('跳过不计收支 / 未成功的 ' + result.skippedNeutral + ' 行');
    }
    if (result.duplicateCount > 0) {
        parts.push('跳过重复 ' + result.duplicateCount + ' 条');
    }
    if (result.invalid.length > 0) {
        const lineNos = result.invalid.slice(0, 3).map(item => '第 ' + item.lineNo + ' 行').join('、');
        parts.push(result.invalid.length + ' 行格式不对（' + lineNos + (result.invalid.length > 3 ? ' 等' : '') + '）');
    }
    return parts.join('，');
}

module.exports = {
    detectFormat,
    mapCategoryByText,
    analyzeBill,
    summarize,
};
