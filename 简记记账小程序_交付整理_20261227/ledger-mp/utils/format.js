// 金额与日期格式化。金额单位统一为「分」的整数。

function pad2(value) {
    return value < 10 ? '0' + String(value) : String(value);
}

// '12.34' -> 1234；非法输入返回 NaN
function toCents(text) {
    const raw = typeof text === 'string' ? text.trim() : '';
    if (raw === '' || raw === '.') {
        return NaN;
    }
    const parts = raw.split('.');
    if (parts.length > 2) {
        return NaN;
    }
    const intPart = parts[0] === '' ? '0' : parts[0];
    if (!/^\d+$/.test(intPart)) {
        return NaN;
    }
    let decPart = parts.length === 2 ? parts[1] : '';
    if (!/^\d*$/.test(decPart)) {
        return NaN;
    }
    decPart = (decPart + '00').slice(0, 2);
    return Number(intPart) * 100 + Number(decPart);
}

function groupThousands(intText) {
    let result = '';
    let count = 0;
    for (let i = intText.length - 1; i >= 0; i -= 1) {
        result = intText.charAt(i) + result;
        count += 1;
        if (count % 3 === 0 && i > 0) {
            result = ',' + result;
        }
    }
    return result;
}

// 1234 -> '12.34'
function formatAmount(cents) {
    const value = Math.round(Math.abs(Number(cents) || 0));
    const yuan = Math.floor(value / 100);
    const fen = value % 100;
    return groupThousands(String(yuan)) + '.' + pad2(fen);
}

// 不带千分位，用于输入区
function formatAmountPlain(cents) {
    const value = Math.round(Math.abs(Number(cents) || 0));
    return String(Math.floor(value / 100)) + '.' + pad2(value % 100);
}

function formatSigned(type, cents) {
    const sign = type === 'income' ? '+' : '-';
    return sign + formatAmount(cents);
}

function currentMonth() {
    const now = new Date();
    return String(now.getFullYear()) + '-' + pad2(now.getMonth() + 1);
}

function currentDate() {
    const now = new Date();
    return String(now.getFullYear()) + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
}

function padMonth(month) {
    const value = typeof month === 'string' ? month : currentMonth();
    return /^\d{4}-\d{2}$/.test(value) ? value : currentMonth();
}

// '2026-11' -> '2026年11月'
function monthLabel(month) {
    const value = padMonth(month);
    return value.slice(0, 4) + '年' + String(Number(value.slice(5, 7))) + '月';
}

// '2026-11' -> '11月'
function monthShortLabel(month) {
    const value = padMonth(month);
    return String(Number(value.slice(5, 7))) + '月';
}

// 月份加减，跨年正确
function shiftMonth(month, delta) {
    const value = padMonth(month);
    const year = Number(value.slice(0, 4));
    const index = Number(value.slice(5, 7)) - 1;
    const date = new Date(year, index + delta, 1);
    return String(date.getFullYear()) + '-' + pad2(date.getMonth() + 1);
}

function parseDateParts(dateText) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ''));
    if (!match) {
        return null;
    }
    return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

// '2026-11-01' -> '11月1日'
function dateLabel(dateText) {
    const parts = parseDateParts(dateText);
    if (!parts) {
        return dateText || '';
    }
    return String(parts.month) + '月' + String(parts.day) + '日';
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function weekdayLabel(dateText) {
    const parts = parseDateParts(dateText);
    if (!parts) {
        return '';
    }
    const date = new Date(parts.year, parts.month - 1, parts.day);
    return WEEKDAYS[date.getDay()];
}

function isSameMonth(dateText, month) {
    return typeof dateText === 'string' && dateText.slice(0, 7) === padMonth(month);
}

module.exports = {
    pad2,
    toCents,
    formatAmount,
    formatAmountPlain,
    formatSigned,
    currentMonth,
    currentDate,
    padMonth,
    monthLabel,
    monthShortLabel,
    shiftMonth,
    parseDateParts,
    dateLabel,
    weekdayLabel,
    isSameMonth,
};
