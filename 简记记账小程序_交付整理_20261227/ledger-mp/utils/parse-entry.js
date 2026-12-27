// 一句话记账解析器：把「昨天打车 25」拆成一条待确认的记录。
// 纯函数，不读写存储、不弹 UI；解析结果必须由用户确认后才落库。
const constants = require('./constants');
const format = require('./format');

const NOTE_MAX_LENGTH = 40;

// 相对日期词，长词在前，避免「前天」抢走「大前天」
const RELATIVE_DAYS = [
    { words: ['大前天'], delta: -3 },
    { words: ['前天'], delta: -2 },
    { words: ['昨天', '昨日', '昨儿'], delta: -1 },
    { words: ['今天', '今日', '今儿'], delta: 0 },
];

// 收入信号词：命中即判为收入，否则默认支出
const INCOME_WORDS = [
    '工资', '薪水', '发薪', '收入', '入账', '到账', '进账', '收到', '赚了',
    '奖金', '提成', '分红', '利息', '收益', '报销', '退款', '退货', '收红包',
    '压岁钱', '外快', '稿费', '兼职', '副业',
];

// 未来时间词：记账只记已经发生的账，命中直接拒绝而不是悄悄记到今天
const FUTURE_WORDS = ['大后天', '后天', '明天', '明日', '下周', '下星期', '下个月', '明年'];

// 备注清洗时去掉的口语噪声（只放多字词，避免误伤正文）
const FILLER_WORDS = [
    '花了', '花掉', '付了', '付款', '支付', '买了', '消费', '用了',
    '一共', '总共', '大概', '大约', '左右', '共计',
];

const PUNCTUATION = /[，,。.、！!？?:：;；~～"'“”‘’()（）[\]【】]/g;

// 全角转半角、去千分位、压缩空白
function normalize(text) {
    let raw = typeof text === 'string' ? text : '';
    raw = raw.replace(/[\uFF10-\uFF19]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
    raw = raw.replace(/[．。]/g, '.').replace(/[，、]/g, ',').replace(/：/g, ':');
    raw = raw.replace(/(\d),(\d)/g, '$1$2');
    raw = raw.replace(/\s+/g, ' ').trim();
    return raw;
}

function dateTextOf(year, month, day) {
    return String(year) + '-' + format.pad2(month) + '-' + format.pad2(day);
}

function shiftDate(dateText, delta) {
    const parts = format.parseDateParts(dateText);
    if (!parts) {
        return dateText;
    }
    const date = new Date(parts.year, parts.month - 1, parts.day + delta);
    return dateTextOf(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function daysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
}

function isValidDate(year, month, day) {
    if (!(month >= 1 && month <= 12)) {
        return false;
    }
    if (!(day >= 1 && day <= daysInMonth(year, month))) {
        return false;
    }
    return true;
}

// 找日期词，返回 { start, end, date, label } 或 null
function parseDateToken(text, today) {
    const todayParts = format.parseDateParts(today) || { year: 1970, month: 1, day: 1 };

    for (let i = 0; i < RELATIVE_DAYS.length; i += 1) {
        const group = RELATIVE_DAYS[i];
        for (let j = 0; j < group.words.length; j += 1) {
            const word = group.words[j];
            const index = text.indexOf(word);
            if (index !== -1) {
                return {
                    start: index,
                    end: index + word.length,
                    date: shiftDate(today, group.delta),
                    label: word,
                };
            }
        }
    }

    // 2026-11-01 / 2026年11月1日 / 2026/11/1
    const full = /(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/.exec(text);
    if (full) {
        const year = Number(full[1]);
        const month = Number(full[2]);
        const day = Number(full[3]);
        if (isValidDate(year, month, day)) {
            return {
                start: full.index,
                end: full.index + full[0].length,
                date: dateTextOf(year, month, day),
                label: full[0].trim(),
            };
        }
    }

    // 11月1日 / 11-1 / 11/1
    const short = /(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/.exec(text);
    if (short) {
        const month = Number(short[1]);
        const day = Number(short[2]);
        if (isValidDate(todayParts.year, month, day)) {
            let date = dateTextOf(todayParts.year, month, day);
            // 解析出来的日期晚于今天，视为去年（跨年补记很常见）
            if (date > today) {
                date = dateTextOf(todayParts.year - 1, month, day);
            }
            return {
                start: short.index,
                end: short.index + short[0].length,
                date,
                label: short[0].trim(),
            };
        }
    }

    return null;
}

// 中文数字 → 阿拉伯数字，支持 零一二三四五六七八九十百千万两
function chineseToNumber(text) {
    const DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const UNITS = { 十: 10, 百: 100, 千: 1000 };
    let total = 0;
    let section = 0;
    let digit = 0;
    let seen = false;

    for (let i = 0; i < text.length; i += 1) {
        const ch = text.charAt(i);
        if (Object.prototype.hasOwnProperty.call(DIGITS, ch)) {
            digit = DIGITS[ch];
            seen = true;
        } else if (Object.prototype.hasOwnProperty.call(UNITS, ch)) {
            if (digit === 0) {
                digit = 1;
            }
            section += digit * UNITS[ch];
            digit = 0;
            seen = true;
        } else if (ch === '万') {
            section += digit;
            total += section * 10000;
            section = 0;
            digit = 0;
            seen = true;
        } else {
            return NaN;
        }
    }
    return seen ? total + section + digit : NaN;
}

// 找金额。数字后带「元/块」的优先，其次取最后一个数字（口语里金额多在句尾）
function findAmount(text) {
    const candidates = [];
    const re = /(\d+(?:\.\d+)?)\s*(元|块|圆)?/g;
    let match = re.exec(text);
    while (match) {
        candidates.push({
            start: match.index,
            end: match.index + match[0].length,
            raw: match[1],
            hasUnit: !!match[2],
        });
        match = re.exec(text);
    }

    if (candidates.length > 0) {
        const withUnit = candidates.filter(item => item.hasUnit);
        const chosen = withUnit.length > 0 ? withUnit[withUnit.length - 1] : candidates[candidates.length - 1];
        const value = Number(chosen.raw);
        return {
            start: chosen.start,
            end: chosen.end,
            cents: Math.round(value * 100),
            text: chosen.raw,
            label: chosen.raw + (chosen.hasUnit ? '元' : ''),
        };
    }

    // 没有阿拉伯数字时，识别「二十五元」这类中文金额
    const cn = /([零一二三四五六七八九十百千万两]+)\s*(元|块|圆)/.exec(text);
    if (cn) {
        const value = chineseToNumber(cn[1]);
        if (Number.isFinite(value)) {
            return {
                start: cn.index,
                end: cn.index + cn[0].length,
                cents: Math.round(value * 100),
                text: String(value),
                label: cn[0].trim(),
            };
        }
    }

    return null;
}

function detectType(text) {
    for (let i = 0; i < INCOME_WORDS.length; i += 1) {
        if (text.indexOf(INCOME_WORDS[i]) !== -1) {
            return { type: constants.RECORD_TYPE.INCOME, word: INCOME_WORDS[i] };
        }
    }
    return { type: constants.RECORD_TYPE.EXPENSE, word: '' };
}

// 按类型取别名表，长别名优先
function aliasEntries(type) {
    const prefix = type === constants.RECORD_TYPE.INCOME ? 'inc_' : 'exp_';
    const entries = [];
    Object.keys(constants.CATEGORY_ALIASES).forEach(id => {
        if (id.indexOf(prefix) !== 0) {
            return;
        }
        constants.CATEGORY_ALIASES[id].forEach(alias => {
            entries.push({ id, alias });
        });
    });
    entries.sort((left, right) => right.alias.length - left.alias.length);
    return entries;
}

function findCategory(text, type) {
    const entries = aliasEntries(type);
    for (let i = 0; i < entries.length; i += 1) {
        if (text.indexOf(entries[i].alias) !== -1) {
            return entries[i];
        }
    }
    return null;
}

function cleanupNote(text, extraWords) {
    let result = text;
    extraWords.forEach(word => {
        if (word) {
            result = result.split(word).join(' ');
        }
    });
    FILLER_WORDS.forEach(word => {
        result = result.split(word).join(' ');
    });
    result = result.replace(PUNCTUATION, ' ');
    result = result.replace(/\s+/g, ' ').trim();
    return result.slice(0, NOTE_MAX_LENGTH);
}

// 入口。options.today 可注入，便于测试跨年与相对日期
function parse(input, options) {
    const opts = options || {};
    const today = format.parseDateParts(opts.today) ? opts.today : format.currentDate();
    const normalized = normalize(input);

    if (normalized === '') {
        return { ok: false, error: '先写一句，比如「昨天打车 25」' };
    }

    for (let i = 0; i < FUTURE_WORDS.length; i += 1) {
        if (normalized.indexOf(FUTURE_WORDS[i]) !== -1) {
            return { ok: false, error: '「' + FUTURE_WORDS[i] + '」还没到，只能记今天的账' };
        }
    }

    let work = normalized;

    const dateInfo = parseDateToken(work, today);
    if (dateInfo) {
        work = work.slice(0, dateInfo.start) + ' ' + work.slice(dateInfo.end);
    }

    const amountInfo = findAmount(work);
    if (!amountInfo) {
        return { ok: false, error: '没认出金额，试试「昨天打车 25」' };
    }
    if (!(amountInfo.cents > 0)) {
        return { ok: false, error: '金额要大于 0' };
    }
    if (amountInfo.cents > constants.AMOUNT_MAX_CENTS) {
        return { ok: false, error: '金额太大了' };
    }

    work = work.slice(0, amountInfo.start) + ' ' + work.slice(amountInfo.end);

    const typeInfo = detectType(work);
    const categoryInfo = findCategory(work, typeInfo.type);

    const extraWords = [typeInfo.word];
    if (categoryInfo) {
        extraWords.push(categoryInfo.alias);
    }
    let note = cleanupNote(work, extraWords);
    if (note === '' && categoryInfo) {
        note = categoryInfo.alias;
    }
    if (note === '' && typeInfo.word) {
        note = typeInfo.word;
    }

    return {
        ok: true,
        type: typeInfo.type,
        typeText: typeInfo.type === constants.RECORD_TYPE.INCOME ? '收入' : '支出',
        amountCents: amountInfo.cents,
        amountText: format.formatAmountPlain(amountInfo.cents),
        amountLabel: amountInfo.label,
        categoryId: categoryInfo ? categoryInfo.id : '',
        categoryAlias: categoryInfo ? categoryInfo.alias : '',
        note,
        date: dateInfo ? dateInfo.date : today,
        dateLabel: dateInfo ? dateInfo.label : '',
        isToday: (dateInfo ? dateInfo.date : today) === today,
    };
}

module.exports = {
    parse,
    normalize,
    chineseToNumber,
    cleanupNote,
};
