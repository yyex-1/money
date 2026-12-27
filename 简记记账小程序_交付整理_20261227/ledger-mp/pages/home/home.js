// 明细页：按月看收支汇总 + 按日分组的流水
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const budgetStore = require('../../utils/budget-store');
const goalStore = require('../../utils/goal-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const greetingUtil = require('../../utils/greeting');
const { syncTabBar } = require('../../utils/tabbar');
const share = require('../../utils/share');

const ONBOARD_KEY = 'ledger:onboarded:v1';

/* ——— 周分组：把按天分好的组再按自然周收拢 ———
 * 一周从周日开始（与日历页网格一致）。key 用周首日，如 2026-11-15。 */
function weekStartKey(date) {
    const parts = date.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
    return start.getFullYear() + '-' + format.pad2(start.getMonth() + 1) + '-' + format.pad2(start.getDate());
}

function weekEndKey(startKey) {
    const parts = startKey.split('-').map(Number);
    const end = new Date(parts[0], parts[1] - 1, parts[2] + 6);
    return end.getFullYear() + '-' + format.pad2(end.getMonth() + 1) + '-' + format.pad2(end.getDate());
}

function shortLabel(key) {
    const parts = key.split('-');
    return Number(parts[1]) + '.' + parts[2];
}

function buildWeeks(dayGroups) {
    const weeks = [];
    const byKey = {};
    dayGroups.forEach(day => {
        const key = weekStartKey(day.date);
        if (!byKey[key]) {
            byKey[key] = {
                key,
                label: shortLabel(key) + ' – ' + shortLabel(weekEndKey(key)),
                expense: 0,
                income: 0,
                count: 0,
                days: [],
            };
            weeks.push(byKey[key]);
        }
        const week = byKey[key];
        week.days.push(day);
        week.count += day.items.length;
        week.expense += day.expense || 0;
        week.income += day.income || 0;
    });
    weeks.forEach(week => {
        const parts = [];
        if (week.expense > 0) {
            parts.push('支出 ' + format.formatAmount(week.expense));
        }
        if (week.income > 0) {
            parts.push('收入 ' + format.formatAmount(week.income));
        }
        week.summaryText = parts.join(' · ');
    });
    return weeks;
}

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        month: '',
        monthLabel: '',
        maxMonth: format.currentMonth(),
        collapsed: {},
        collapsedWeeks: {},
        goalsFolded: true,
        goalRows: [],
        greeting: '今天也好好的',
        animClass: 'rise',
        nextDisabled: true,
        viewState: 'loading',
        errorText: '',
        onboarded: true,
        summary: {
            expenseText: '0.00',
            incomeText: '0.00',
            balanceText: '0.00',
            balanceNegative: false,
            countText: '0',
        },
        groups: [],
        swipeId: '',
        refreshing: false,
        // 预算只对当月生效，历史月份整块隐藏
        budget: {
            show: false,
            hasBudget: false,
            percentText: '0%',
            tipText: '',
            levelClass: 'lv-safe',
            barWidth: '0%',
            barColor: '#6B9E8A',
        },
    },

    onLoad() {
        share.enableShareMenu();
        this.skipNextShow = true;
        this.setData({ greeting: this.buildGreeting(), onboarded: this.readOnboarded() });
        this.applyMonth(format.currentMonth());
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        syncTabBar(this, 0);
        this.setData({ greeting: this.buildGreeting() });
        if (this.skipNextShow) {
            this.skipNextShow = false;
            return;
        }
        this.replayEntrance();
        if (this.data.month === '') {
            this.applyMonth(format.currentMonth());
            return;
        }
        this.loadData();
    },

    // 切回 tab / 切月：播放轻量「落定」动效。节点不销毁，交替 settle / settle-alt 强制重播，无闪帧也不刺眼
    replayEntrance() {
        this.setData({ animClass: this.data.animClass === 'settle' ? 'settle-alt' : 'settle' });
    },

    // 时段问候：随时间 / 季节 / 节气 / 节日变化，同一时段内稳定（见 utils/greeting.js）
    buildGreeting() {
        return greetingUtil.build();
    },

    // 引导只出现一次：读不到标记就当没看过。storage 异常时按「已看过」处理，不挡主流程
    readOnboarded() {
        try {
            return wx.getStorageSync(ONBOARD_KEY) === true;
        } catch (error) {
            return true;
        }
    },

    markOnboarded() {
        this.setData({ onboarded: true });
        try {
            wx.setStorageSync(ONBOARD_KEY, true);
        } catch (error) {
            // 写不进去也不影响使用，下次最多再看一遍引导
        }
    },

    handleStartOnboard() {
        this.markOnboarded();
        this.setData({ viewState: 'empty' });
        wx.navigateTo({ url: '/pages/add/add' });
    },

    handleSkipOnboard() {
        this.markOnboarded();
        this.setData({ viewState: 'empty' });
    },

    handleGoAdd() {
        if (this.data.viewState === 'error') {
            this.loadData();
            return;
        }
        wx.navigateTo({ url: '/pages/add/add' });
    },

    applyMonth(month) {
        // 首次 onLoad 调用时 month 还为空，不重播；之后切月都重播一次入场
        if (this.data.month !== '') {
            this.replayEntrance();
        }
        this.setData({
            month,
            monthLabel: format.monthLabel(month),
            nextDisabled: month >= format.currentMonth(),
        });
        this.loadData();
    },

    handlePrevMonth() {
        this.applyMonth(format.shiftMonth(this.data.month, -1));
    },

    handleNextMonth() {
        const next = format.shiftMonth(this.data.month, 1);
        if (next > format.currentMonth()) {
            return;
        }
        this.applyMonth(next);
    },

    /* ——— 快速跨月 ———
     * 点月份文字：系统年月选择器，任意跨度直达；
     * 长按 ‹ › ：一次跳 12 个月；
     * 「本月」胶囊：一键回到当前月份 */
    handlePickMonth(e) {
        const value = e.detail && e.detail.value;
        if (value && /^(\d{4})-(0[1-9]|1[0-2])$/.test(value) && value !== this.data.month) {
            this.applyMonth(value);
        }
    },

    handleBackToday() {
        this.applyMonth(format.currentMonth());
    },

    handleJumpPrevYear() {
        this.applyMonth(format.shiftMonth(this.data.month, -12));
    },

    handleJumpNextYear() {
        const next = format.shiftMonth(this.data.month, 12);
        if (next > format.currentMonth()) {
            return;
        }
        this.applyMonth(next);
    },

    loadData() {
        const month = this.data.month;
        const isCurrent = month === format.currentMonth();
        // 空态 / 引导态切月也走静默刷新：本地读盘很快，闪一下骨架反而更难堪
        const current = this.data.viewState;
        const quiet = current === 'ready' || current === 'empty' || current === 'onboard';
        this.setData(quiet ? { errorText: '' } : { viewState: 'loading', errorText: '' });

        Promise.all([
            recordStore.list({ month }),
            categoryStore.list({ includeHidden: true }),
            isCurrent ? budgetStore.get() : Promise.resolve({ data: null, error: null }),
            goalStore.list(),
            recordStore.list({}),
        ]).then(results => {
            const recordsResult = results[0];
            const categoriesResult = results[1];
            const budgetResult = results[2];
            const goalsResult = results[3];
            const allRecordsResult = results[4];

            if (recordsResult.error) {
                this.setData({
                    viewState: 'error',
                    errorText: recordsResult.error.message,
                });
                return;
            }

            const records = recordsResult.data || [];
            const categories = categoriesResult.error ? [] : categoriesResult.data;
            const categoryMap = ledger.buildCategoryMap(categories);
            const summary = ledger.monthSummary(records);
            const budgetData = budgetResult && budgetResult.data
                ? budgetResult.data
                : { total: 0, categoryLimits: {} };
            const progress = ledger.budgetProgress(summary.expense, budgetData.total);

            // 本月目标：进度跟着流水实时推算（区间可能跨月，所以按全量流水算），最多带 3 条上墙
            const allRecords = allRecordsResult.error ? records : (allRecordsResult.data || records);
            const goalRows = goalsResult.error ? [] : goalStore.decorate(
                (goalsResult.data || []).filter(item => goalStore.overlapsMonth(item, month)),
                allRecords,
                format.currentDate()
            ).sort((a, b) => {
                const rankOf = row => (row.done || row.failed || row.ended ? 1 : 0);
                return rankOf(a) - rankOf(b);
            }).slice(0, 3);

            const groups = ledger.groupByDate(records, categoryMap);
            const weeks = buildWeeks(groups);
            // 折叠默认值：全部周收起，默认不打开；用户手动点过的周保持原状
            const collapsedWeeks = {};
            weeks.forEach((week, i) => {
                const stored = this.data.collapsedWeeks[week.key];
                collapsedWeeks[week.key] = stored === undefined ? true : stored;
            });

            // 天的折叠默认值：全部只显示日期行，点某天才展开当天明细；点过的天保持原状
            const collapsed = Object.assign({}, this.data.collapsed);
            weeks.forEach(week => {
                week.days.forEach(day => {
                    if (collapsed[day.date] === undefined) {
                        collapsed[day.date] = true;
                    }
                });
            });

            this.setData({
                summary: {
                    expenseText: summary.expenseText,
                    incomeText: summary.incomeText,
                    balanceText: summary.balanceText,
                    balanceNegative: summary.balanceNegative,
                    countText: String(summary.count),
                    // 金额过长时降一档字号，避免 hero 数字撑破屏幕
                    expenseLong: summary.expenseText.length > 9,
                },
                budget: {
                    show: isCurrent,
                    hasBudget: progress.hasBudget,
                    percentText: progress.percentText,
                    tipText: progress.tipText,
                    levelClass: progress.levelClass,
                    barWidth: progress.barWidth,
                    barColor: progress.barColor,
                },
                groups,
                weeks,
                goalRows,
                collapsedWeeks,
                collapsed,
                // 一条记录都没有且没看过引导：先给引导，而不是冷冰冰的「还没有数据」
                viewState: records.length === 0
                    ? (this.data.onboarded ? 'empty' : 'onboard')
                    : 'ready',
            });
        });
    },

    handleRetry() {
        this.loadData();
    },

    handleOpenBudget() {
        wx.navigateTo({ url: '/pages/budget/budget' });
    },

    handleOpenSearch() {
        wx.navigateTo({ url: '/pages/search/search' });
    },

    handleOpenCalendar() {
        wx.navigateTo({ url: '/pages/calendar/calendar?month=' + this.data.month });
    },

    handleOpenRecord(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) {
            return;
        }
        // 刚做完左滑手势，紧随其后的 tap 不算「点开」
        if (Date.now() - (this._swipeAt || 0) < 320) {
            return;
        }
        // 有展开的删除按钮时，第一次点只负责收起
        if (this.data.swipeId !== '') {
            this.setData({ swipeId: '' });
            return;
        }
        wx.navigateTo({ url: '/pages/add/add?mode=edit&id=' + id });
    },

    // ———————— 左滑露出删除 ————————
    // 不做跟手动画：滚动容器里抢 touchmove 容易和纵向滚动打架，
    // 改成「抬手时判断方向」，稳定且不打断滚动。
    handleTouchStart(event) {
        const touch = event.touches && event.touches[0];
        if (!touch) {
            return;
        }
        this._touch = { x: touch.clientX, y: touch.clientY, id: event.currentTarget.dataset.id };
    },

    handleTouchEnd(event) {
        const start = this._touch;
        this._touch = null;
        const touch = event.changedTouches && event.changedTouches[0];
        if (!start || !touch) {
            return;
        }
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        // 明显横向滑动才处理，阈值 36px 避免误触
        if (Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy)) {
            return;
        }
        this._swipeAt = Date.now();
        if (dx < 0) {
            if (this.data.swipeId !== start.id) {
                this.setData({ swipeId: start.id });
                wx.vibrateShort({ type: 'light', fail: () => {} });
            }
        } else if (this.data.swipeId !== '') {
            this.setData({ swipeId: '' });
        }
    },

    // 长按：不记得双击、也不记得左滑时的兜底入口
    handleLongPress(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) {
            return;
        }
        wx.vibrateShort({ type: 'light', fail: () => {} });
        wx.showActionSheet({
            itemList: ['编辑这一笔', '再来一笔', '删除'],
            success: res => {
                if (res.tapIndex === 0) {
                    wx.navigateTo({ url: '/pages/add/add?mode=edit&id=' + id });
                } else if (res.tapIndex === 1) {
                    wx.navigateTo({ url: '/pages/add/add?mode=repeat&id=' + id });
                } else if (res.tapIndex === 2) {
                    this.confirmDelete(id);
                }
            },
            fail: () => {},
        });
    },

    handleSwipeDelete(event) {
        const id = event.currentTarget.dataset.id;
        if (id) {
            this.confirmDelete(id);
        }
    },

    confirmDelete(id) {
        wx.showModal({
            title: '删除这一笔',
            content: '删除后不可恢复，确定继续吗？',
            confirmText: '删除',
            confirmColor: '#C96A5B',
            success: res => {
                if (res.confirm) {
                    this.removeRecord(id);
                }
            },
        });
    },

    removeRecord(id) {
        recordStore.remove(id).then(result => {
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none' });
                return;
            }
            this.setData({ swipeId: '' });
            wx.showToast({ title: '已删除', icon: 'none', duration: 900 });
            this.loadData();
        });
    },

    // 下拉刷新：本地数据没有「远端」，但手感要有——顺带把别处改过的数据读回来
    handleRefresh() {
        this.setData({ refreshing: true, swipeId: '' });
        this.loadData();
        // 至少留 400ms，否则转一下就没会显得卡顿
        setTimeout(() => {
            this.setData({ refreshing: false });
        }, 420);
    },

    // 折叠某一天：点日期行切换，收起时行尾显示「▸ N 笔」
    handleToggleDay(e) {
        const date = e.currentTarget.dataset.date;
        if (!date) {
            return;
        }
        const patch = {};
        patch['collapsed.' + date] = !this.data.collapsed[date];
        this.setData(patch);
    },

    // 折叠某一周：点周标题行切换，周内天数各自还能再折叠
    handleToggleWeek(e) {
        const key = e.currentTarget.dataset.week;
        if (!key) {
            return;
        }
        const patch = {};
        patch['collapsedWeeks.' + key] = !this.data.collapsedWeeks[key];
        this.setData(patch);
    },

    // 折叠目标：头部一行切换，默认收起，与周折叠同一套手感
    handleToggleGoals() {
        this.setData({ goalsFolded: !this.data.goalsFolded });
    },
});
