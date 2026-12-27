// 搜索：按备注、分类、金额、日期在全部流水里找记录
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        keyword: '',
        autoFocus: true,
        scopeIndex: 0,
        scopes: [
            { key: 'all', label: '全部' },
            { key: 'month', label: '本月' },
        ],
        viewState: 'loading',
        errorText: '',
        countText: '0',
        expenseText: '0.00',
        incomeText: '0.00',
        groups: [],
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
    },

    onLoad() {
        share.enableShareMenu();
        this.allRecords = [];
        this.categoryMap = {};
        this.loadData();
    },

    loadData() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        Promise.all([
            recordStore.list({}),
            categoryStore.list({ includeHidden: true }),
        ]).then(results => {
            const recordsResult = results[0];
            const categoriesResult = results[1];
            if (recordsResult.error) {
                this.setData({
                    viewState: 'error',
                    errorText: recordsResult.error.message,
                });
                return;
            }
            this.allRecords = recordsResult.data || [];
            this.categoryMap = ledger.buildCategoryMap(categoriesResult.error ? [] : categoriesResult.data);
            this.applySearch(this.data.keyword, this.data.scopeIndex);
        });
    },

    applySearch(keyword, scopeIndex) {
        const text = typeof keyword === 'string' ? keyword : this.data.keyword;
        const scope = typeof scopeIndex === 'number' ? scopeIndex : this.data.scopeIndex;

        if (text.trim() === '') {
            this.setData({
                viewState: 'idle',
                groups: [],
                countText: '0',
                expenseText: '0.00',
                incomeText: '0.00',
            });
            return;
        }

        const pool = scope === 1
            ? this.allRecords.filter(item => item.date.slice(0, 7) === format.currentMonth())
            : this.allRecords;
        const matched = ledger.searchRecords(pool, this.categoryMap, text);
        const summary = ledger.monthSummary(matched.records);

        this.setData({
            viewState: matched.count === 0 ? 'empty' : 'ready',
            groups: ledger.groupByDate(matched.records, this.categoryMap, { showYear: true }),
            countText: String(matched.count),
            expenseText: summary.expenseText,
            incomeText: summary.incomeText,
        });
    },

    handleInput(event) {
        const keyword = event.detail.value;
        this.setData({ keyword });
        this.applySearch(keyword, this.data.scopeIndex);
    },

    handleClear() {
        this.setData({ keyword: '' });
        this.applySearch('', this.data.scopeIndex);
    },

    handleScopeTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (index === this.data.scopeIndex) {
            return;
        }
        this.setData({ scopeIndex: index });
        this.applySearch(this.data.keyword, index);
    },

    handleRetry() {
        this.loadData();
    },

    handleOpenRecord(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) {
            return;
        }
        wx.navigateTo({ url: '/pages/add/add?mode=edit&id=' + id });
    },
});
