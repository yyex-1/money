// 账单导出：把流水拼成 CSV，写到本地临时文件后交给微信会话发送。
// 不依赖云服务：文件只落在 wx.env.USER_DATA_PATH（小程序自己的沙箱），发送动作由用户主动触发。
// 纯函数部分（buildBundle / buildCsv）不碰 wx，便于单测。

const { TYPE_TEXT } = require('./constants');
const { formatAmountPlain, formatAmount, pad2 } = require('./format');

const COLUMNS = ['日期', '类型', '分类', '金额(元)', '备注', '来源'];

function escapeCell(value) {
    const text = value === undefined || value === null ? '' : String(value);
    if (/[",\r\n]/.test(text)) {
        return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
}

function rowOf(record, categoryMap) {
    const category = categoryMap && categoryMap[record.categoryId];
    const name = category && category.name ? category.name : '未分类';
    return [
        record.date,
        record.type === 'income' ? TYPE_TEXT.income : TYPE_TEXT.expense,
        name,
        formatAmountPlain(record.amount),
        record.note || '',
        record.sourceId ? '周期记账' : '',
    ];
}

// CSV 用 CRLF + BOM，Excel / WPS 双击打开中文不乱码
function buildCsv(records, categoryMap) {
    const lines = [COLUMNS.join(',')];
    // 明细页是日期倒序，导出按日期正序更适合逐行核对
    const ordered = (Array.isArray(records) ? records : []).slice().sort((left, right) => {
        if (left.date !== right.date) {
            return left.date < right.date ? -1 : 1;
        }
        return left.createdAt - right.createdAt;
    });
    ordered.forEach(record => {
        lines.push(rowOf(record, categoryMap).map(escapeCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
}

function stampText(now) {
    const date = now instanceof Date ? now : new Date();
    return String(date.getFullYear()) + pad2(date.getMonth() + 1) + pad2(date.getDate());
}

function buildFileName(scopeLabel, now) {
    return '简记账单-' + scopeLabel + '-' + stampText(now) + '.csv';
}

// 一次算好页面要展示和保存的全部内容，避免页面里散着算
function buildBundle(records, categoryMap, scopeLabel, now) {
    const list = Array.isArray(records) ? records : [];
    let expense = 0;
    let income = 0;
    list.forEach(record => {
        if (record.type === 'income') {
            income += record.amount;
        } else {
            expense += record.amount;
        }
    });
    return {
        csv: buildCsv(list, categoryMap),
        fileName: buildFileName(scopeLabel, now),
        scopeLabel,
        count: list.length,
        countText: String(list.length),
        expenseText: formatAmount(expense),
        incomeText: formatAmount(income),
    };
}

function saveFile(bundle) {
    return new Promise(resolve => {
        try {
            if (!wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH) {
                resolve(fail('当前环境不支持文件导出'));
                return;
            }
            const filePath = wx.env.USER_DATA_PATH + '/export-' + Date.now() + '.csv';
            wx.getFileSystemManager().writeFileSync(filePath, bundle.csv, 'utf8');
            resolve({ data: { filePath }, error: null });
        } catch (error) {
            resolve(fail(messageOf(error, '写入文件失败')));
        }
    });
}

// 发送到微信会话：成功后用户可以发给「文件传输助手」长期保存
function shareFile(filePath, fileName) {
    return new Promise(resolve => {
        if (typeof wx.shareFileMessage !== 'function') {
            resolve({ data: { shared: false, reason: 'unsupported' }, error: null });
            return;
        }
        wx.shareFileMessage({
            filePath,
            fileName,
            success: () => resolve({ data: { shared: true }, error: null }),
            fail: () => resolve({ data: { shared: false, reason: 'cancel' }, error: null }),
        });
    });
}

function fail(message) {
    return { data: null, error: { code: 'EXPORT_FAILED', message } };
}

function messageOf(error, fallback) {
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message !== '') {
        return error.message;
    }
    return fallback;
}

module.exports = {
    COLUMNS,
    buildCsv,
    buildFileName,
    buildBundle,
    saveFile,
    shareFile,
    escapeCell,
    rowOf,
};
