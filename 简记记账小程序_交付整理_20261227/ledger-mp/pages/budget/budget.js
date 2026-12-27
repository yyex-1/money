// 月度预算：总预算 + 分类额度。只对当月生效，不按月份存档。
// 交互约定：输入框失焦即保存，不设「保存」按钮；保存后用内存数据重算，不重新读存储。
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const budgetStore = require('../../utils/budget-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const { AMOUNT_MAX_CENTS } = require('../../utils/constants');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        monthLabel: '',
        viewState: 'loading',
        errorText: '',
        totalInput: '',
        totalError: '',
        usedText: '0.00',
        progress: {
            hasBudget: false,
            percentText: '0%',
            barWidth: '0%',
            barColor: '#BFC8C1',
            levelClass: 'lv-none',
            tipText: '',
        },
        rows: [],
        limitSumText: '0.00',
        sumWarning: '',
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
    },

    onLoad() {
        share.enableShareMenu();
        this.records = [];
        this.categories = [];
        this.budget = { total: 0, categoryLimits: {} };
        this.setData({ monthLabel: format.monthLabel(format.currentMonth()) });
        this.loadData();
    },

    loadData() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        const month = format.currentMonth();

        Promise.all([
            recordStore.list({ month }),
            categoryStore.list({ includeHidden: true }),
            budgetStore.get(),
        ]).then(results => {
            const recordsResult = results[0];
            const categoriesResult = results[1];
            const budgetResult = results[2];

            if (recordsResult.error) {
                this.setData({
                    viewState: 'error',
                    errorText: recordsResult.error.message,
                });
                return;
            }

            this.records = recordsResult.data || [];
            this.categories = categoriesResult.error ? [] : (categoriesResult.data || []);
            this.budget = budgetResult.error
                ? { total: 0, categoryLimits: {} }
                : budgetResult.data;

            this.render();
            this.setData({ viewState: 'ready' });
        });
    },

    // 用内存里的 records / categories / budget 重算整页
    render() {
        const summary = ledger.monthSummary(this.records);
        const progress = ledger.budgetProgress(summary.expense, this.budget.total);
        const limitSum = ledger.budgetLimitSum(this.budget.categoryLimits);
        const rows = ledger.budgetCategoryRows(this.records, this.categories, this.budget.categoryLimits);

        this.setData({
            totalInput: this.budget.total > 0 ? amountToInput(this.budget.total) : '',
            totalError: '',
            usedText: summary.expenseText,
            progress: {
                hasBudget: progress.hasBudget,
                percentText: progress.percentText,
                barWidth: progress.barWidth,
                barColor: progress.barColor,
                levelClass: progress.levelClass,
                tipText: progress.tipText,
            },
            rows: rows.map(row => ({
                id: row.id,
                name: row.name,
                icon: row.icon,
                bgColor: row.bgColor,
                hasLimit: row.hasLimit,
                percentText: row.percentText,
                levelClass: row.levelClass,
                subText: row.hasLimit
                    ? '本月 ¥' + row.usedText + ' · ' + row.tipText
                    : '本月 ¥' + row.usedText,
                inputValue: row.hasLimit ? amountToInput(row.limit) : '',
                error: '',
            })),
            limitSumText: format.formatAmount(limitSum),
            sumWarning: progress.hasBudget && limitSum > this.budget.total
                ? '分类额度合计 ¥' + format.formatAmount(limitSum) + '，超过了总预算'
                : '',
        });
    },

    handleRetry() {
        this.loadData();
    },

    handleTotalInput() {
        if (this.data.totalError !== '') {
            this.setData({ totalError: '' });
        }
    },

    handleTotalBlur(event) {
        const parsed = parseAmount(event.detail.value);
        if (!parsed.ok) {
            this.setData({ totalError: '请输入 0 ~ 99,999,999 之间的金额' });
            return;
        }
        if (parsed.cents === this.budget.total) {
            this.setData({
                totalInput: this.budget.total > 0 ? amountToInput(this.budget.total) : '',
            });
            return;
        }
        this.persist({ total: parsed.cents });
    },

    handleLimitInput(event) {
        const index = Number(event.currentTarget.dataset.index);
        const row = this.data.rows[index];
        if (row && row.error !== '') {
            this.setData({ ['rows[' + index + '].error']: '' });
        }
    },

    handleLimitBlur(event) {
        const index = Number(event.currentTarget.dataset.index);
        const id = String(event.currentTarget.dataset.id || '');
        const row = this.data.rows[index];
        if (!row || id === '') {
            return;
        }
        const parsed = parseAmount(event.detail.value);
        if (!parsed.ok) {
            this.setData({ ['rows[' + index + '].error']: '金额格式不正确' });
            return;
        }
        if ((this.budget.categoryLimits[id] || 0) === parsed.cents) {
            this.setData({
                ['rows[' + index + '].inputValue']: parsed.cents > 0 ? amountToInput(parsed.cents) : '',
            });
            return;
        }
        const next = {};
        Object.keys(this.budget.categoryLimits).forEach(key => {
            next[key] = this.budget.categoryLimits[key];
        });
        if (parsed.cents > 0) {
            next[id] = parsed.cents;
        } else {
            delete next[id];
        }
        this.persist({ categoryLimits: next });
    },

    persist(patch) {
        budgetStore.save(patch).then(result => {
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none' });
                return;
            }
            this.budget = result.data;
            this.render();
        });
    },

    handleOpenClear() {
        const limitCount = Object.keys(this.budget.categoryLimits).length;
        if (this.budget.total <= 0 && limitCount === 0) {
            wx.showToast({ title: '还没有预算设置', icon: 'none' });
            return;
        }
        wx.showModal({
            title: '清除预算',
            content: '总预算与分类额度都会被清空，流水记录不受影响。',
            confirmText: '清除',
            confirmColor: '#C96A5B',
            success: modal => {
                if (!modal.confirm) {
                    return;
                }
                budgetStore.clear().then(result => {
                    if (result.error) {
                        wx.showToast({ title: result.error.message, icon: 'none' });
                        return;
                    }
                    this.budget = result.data;
                    this.render();
                    wx.showToast({ title: '已清除', icon: 'success', duration: 700 });
                });
            },
        });
    },
});

// 空字符串视为 0（即清除），非法或超上限返回 ok: false
function parseAmount(text) {
    const raw = typeof text === 'string' ? text.trim() : '';
    if (raw === '') {
        return { ok: true, cents: 0 };
    }
    const cents = format.toCents(raw);
    if (!Number.isFinite(cents) || cents < 0 || cents > AMOUNT_MAX_CENTS) {
        return { ok: false, cents: 0 };
    }
    return { ok: true, cents };
}

// 分 -> 输入框文本：3000.00 显示为 3000，12.50 显示为 12.5
function amountToInput(cents) {
    const text = format.formatAmountPlain(cents);
    if (text.slice(-3) === '.00') {
        return text.slice(0, -3);
    }
    if (text.slice(-1) === '0') {
        return text.slice(0, -1);
    }
    return text;
}
