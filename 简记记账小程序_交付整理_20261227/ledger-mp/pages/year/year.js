// 年度对比：跨年看收支总量、12 个月双柱走势与分类涨跌
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        years: [],
        yearIndex: 0,
        year: 0,
        prevYear: 0,
        prevDisabled: true,
        nextDisabled: true,
        viewState: 'loading',
        errorText: '',
        segIndex: 0,
        type: 'expense',
        typeText: '支出',
        summary: {
            expenseText: '0.00',
            incomeText: '0.00',
            balanceText: '0.00',
            balanceNegative: false,
        },
        prevEmpty: false,
        expenseDelta: { text: '—', trend: 'flat' },
        incomeDelta: { text: '—', trend: 'flat' },
        months: [],
        chartActive: -1,
        yearRows: [],
        categoryRows: [],
        categoryTotalText: '0.00',
        categoryEmpty: true,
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
                this.setData({ viewState: 'error', errorText: recordsResult.error.message });
                return;
            }

            this.allRecords = recordsResult.data || [];
            this.categoryMap = ledger.buildCategoryMap(categoriesResult.error ? [] : categoriesResult.data);

            const years = ledger.availableYears(this.allRecords);
            if (years.length === 0) {
                this.setData({ years: [], viewState: 'empty' });
                return;
            }

            // 默认看今年；今年还没记过账就落到最近一个有数据的年份
            const nowYear = new Date().getFullYear();
            let index = years.indexOf(nowYear);
            if (index === -1) {
                index = 0;
            }

            this.setData({ years, viewState: 'ready' });
            this.render(index);
        });
    },

    render(index) {
        const years = this.data.years;
        const year = years[index];
        const prevYear = year - 1;
        const compare = ledger.yearCompare(this.allRecords, year, prevYear);
        const rank = ledger.categoryYearCompare(
            this.allRecords,
            this.categoryMap,
            this.data.type,
            year,
            prevYear
        );

        this.setData({
            yearIndex: index,
            year,
            prevYear,
            prevDisabled: index >= years.length - 1,
            nextDisabled: index <= 0,
            summary: {
                expenseText: compare.current.expenseText,
                incomeText: compare.current.incomeText,
                balanceText: compare.current.balanceText,
                balanceNegative: compare.current.balanceNegative,
            },
            prevEmpty: compare.prevEmpty,
            expenseDelta: compare.expenseDelta,
            incomeDelta: compare.incomeDelta,
            months: ledger.monthlyCompare(this.allRecords, year, prevYear, this.data.type),
            chartActive: -1,
            yearRows: ledger.yearSummaryList(this.allRecords),
            categoryRows: rank.rows,
            categoryTotalText: rank.totalText,
            categoryEmpty: rank.rows.length === 0,
        });
    },

    handlePrevYear() {
        if (this.data.prevDisabled) {
            return;
        }
        this.render(this.data.yearIndex + 1);
    },

    handleNextYear() {
        if (this.data.nextDisabled) {
            return;
        }
        this.render(this.data.yearIndex - 1);
    },

    handlePickYear(event) {
        const year = Number(event.currentTarget.dataset.year);
        const index = this.data.years.indexOf(year);
        if (index === -1 || index === this.data.yearIndex) {
            return;
        }
        this.render(index);
    },

    // 点按某个月的双柱：弹出今年/去年金额气泡；再点一次收起
    handleChartTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        this.setData({
            chartActive: this.data.chartActive === index ? -1 : index,
        });
    },

    handleSegTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (index === this.data.segIndex) {
            return;
        }
        this.setData({
            segIndex: index,
            type: index === 1 ? 'income' : 'expense',
            typeText: index === 1 ? '收入' : '支出',
        });
        this.render(this.data.yearIndex);
    },

    handleRetry() {
        this.loadData();
    },
});
