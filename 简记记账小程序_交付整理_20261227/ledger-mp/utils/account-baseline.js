// 账户期初余额：读写、金额解析、批量保存。
// 「我的」页（展示）与「账户余额设置」页（编辑）共用同一套逻辑，避免两处口径不一致。
//
// 结构 { [accountId]: { amount: 分, at: 校准时间戳 ms } }，只存数值，不污染流水明细。
// 余额 = 基准 + createdAt > at 的流水净变动（见 utils/ledger.js 的 accountBalances）。

const storage = require('./storage');
const { STORAGE_KEYS, ACCOUNT_IDS, ACCOUNTS } = require('./constants');
const format = require('./format');

function readBaselines() {
    const read = storage.readObject(STORAGE_KEYS.ACCOUNT_BASELINE);
    if (!read.ok || !read.value) {
        return {};
    }
    const out = {};
    ACCOUNT_IDS.forEach(id => {
        const item = read.value[id];
        if (item && Number.isFinite(item.amount)) {
            out[id] = {
                amount: Math.round(item.amount),
                at: Number.isFinite(item.at) ? item.at : 0,
            };
        }
    });
    return out;
}

function writeBaselines(map) {
    return storage.writeObject(STORAGE_KEYS.ACCOUNT_BASELINE, map);
}

/* 解析一处输入。返回值三种：
 *   null            → 空输入，表示「不修改这个账户」
 *   false           → 格式非法
 *   { cents: Number } → 合法（单位分，可负）
 * 数字键盘敲不出负号，负号由调用方的 ± 按钮传 negative；同时兼容手动输入的 '-'。 */
function parseAmount(text, negative) {
    const raw = String(text == null ? '' : text).trim();
    if (raw === '') {
        return null;
    }
    const minus = raw.charAt(0) === '-';
    const body = minus ? raw.slice(1).trim() : raw;
    const cents = format.toCents(body);
    if (!Number.isFinite(cents)) {
        return false;
    }
    return { cents: (minus || !!negative) ? -cents : cents };
}

/* 批量保存：updates = [{ id, text, negative }]。
 * 只写入合法且非空的账户；只要有任意一处非法，整批不落盘（避免部分写入）。
 * 返回 { ok, saved, invalid }，invalid 是非法账户 id 数组。 */
function saveBaselines(updates) {
    const map = readBaselines();
    const now = Date.now();
    const invalid = [];
    const pending = [];
    (Array.isArray(updates) ? updates : []).forEach(item => {
        if (!item || ACCOUNT_IDS.indexOf(item.id) === -1) {
            return;
        }
        const parsed = parseAmount(item.text, item.negative);
        if (parsed === false) {
            invalid.push(item.id);
            return;
        }
        if (parsed === null) {
            return;
        }
        pending.push({ id: item.id, amount: parsed.cents });
    });
    if (invalid.length) {
        return { ok: false, saved: 0, invalid };
    }
    if (pending.length === 0) {
        return { ok: true, saved: 0, invalid: [] };
    }
    pending.forEach(item => {
        map[item.id] = { amount: item.amount, at: now };
    });
    const written = writeBaselines(map);
    return { ok: !!written.ok, saved: written.ok ? pending.length : 0, invalid: [] };
}

module.exports = {
    readBaselines,
    writeBaselines,
    parseAmount,
    saveBaselines,
    ACCOUNT_IDS,
    ACCOUNTS,
};
