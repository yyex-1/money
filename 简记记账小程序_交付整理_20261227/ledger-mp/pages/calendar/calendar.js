// 日历页：按月看每天花多少，点某天看当天明细；目标在设立日 / 达成日都会留痕
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const goalStore = require('../../utils/goal-store');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        month: '',
        monthLabel: '',
        maxMonth: format.currentMonth(),
        nextDisabled: true,
        animClass: 'rise',
        viewState: 'loading',
        errorText: '',
        weekdays: ['一', '二', '三', '四', '五', '六', '日'],
        cells: [],
        summary: {
            expenseText: '0.00',
            incomeText: '0.00',
            count: 0,
            activeDays: 0,
            avgText: '0.00',
        },
        selectedDate: '',
        selectedLabel: '',
        selectedSummary: '',
        dayItems: [],
        goalRows: [],
        dayEvents: [],
    },

    onLoad(options) {
        share.enableShareMenu();
        this.monthRecords = [];
        this.categoryMap = {};
        this.skipNextShow = true;
        const raw = options && options.month;
        const month = typeof raw === 'string' && /^\d{4}-\d{2}$/.test(raw) ? raw : format.currentMonth();
        this.applyMonth(month, true);
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        if (this.skipNextShow) {
            this.skipNextShow = false;
            return;
        }
        // 从编辑页返回：静默刷新，保留当前选中日
        this.replayEntrance();
        this.loadData();
    },

    // 切月 / 从编辑页返回：轻量「落定」，交替动画名重播且不销毁节点
    replayEntrance() {
        this.setData({ animClass: this.data.animClass === 'settle' ? 'settle-alt' : 'settle' });
    },

    applyMonth(month, isFirst) {
        if (!isFirst) {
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
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });

        Promise.all([
            recordStore.list({ month }),
            categoryStore.list({ includeHidden: true }),
            goalStore.list(),
            recordStore.list({}),
        ]).then(results => {
            const recordsResult = results[0];
            const categoriesResult = results[1];
            const goalsResult = results[2];
            const allRecordsResult = results[3];

            if (recordsResult.error) {
                this.setData({ viewState: 'error', errorText: recordsResult.error.message });
                return;
            }

            const records = recordsResult.data || [];
            this.monthRecords = records;
            this.categoryMap = ledger.buildCategoryMap(categoriesResult.error ? [] : categoriesResult.data);

            // 与本月有关的目标：起始日 / 终止日 / 达成日都标出来，便于在日历上直接看与删
            const allRecords = allRecordsResult.error ? records : (allRecordsResult.data || records);
            const goalRows = goalsResult.error ? [] : goalStore.decorate(
                (goalsResult.data || []).filter(item => goalStore.overlapsMonth(item, month)),
                allRecords,
                format.currentDate()
            );
            this.goalRows = goalRows;
            const eventDates = {};
            goalRows.forEach(row => {
                eventDates[row.startDate] = true;
                if (row.endDate !== '') {
                    eventDates[row.endDate] = true;
                }
                if (row.completedAt) {
                    eventDates[row.completedAt] = true;
                }
            });

            const cal = ledger.calendarMonth(records, month);
            const cells = cal.cells.map(cell => Object.assign({}, cell, {
                goal: !!eventDates[cell.date],
            }));
            const today = format.currentDate();
            let selected = this.data.selectedDate;
            if (!selected || selected.slice(0, 7) !== month) {
                selected = format.isSameMonth(today, month) ? today : '';
            }

            // 月历本身有信息量，空月份也照常展示，不切到空态
            this.setData({
                cells,
                weekdays: cal.weekdays,
                summary: cal.summary,
                goalRows,
                viewState: 'ready',
            });

            if (selected) {
                this.renderDay(selected);
            } else {
                this.setData({ selectedDate: '', selectedLabel: '', selectedSummary: '', dayItems: [], dayEvents: [] });
            }
        });
    },

    renderDay(dateText) {
        const list = this.monthRecords.filter(record => record.date === dateText);
        const group = ledger.groupByDate(list, this.categoryMap)[0];
        const summary = ledger.monthSummary(list);
        const parts = [];
        if (summary.expense > 0) {
            parts.push('支出 ¥' + summary.expenseText);
        }
        if (summary.income > 0) {
            parts.push('收入 ¥' + summary.incomeText);
        }

        // 这天的目标事件：开始、到期、达成各说一句
        const events = [];
        (this.goalRows || []).forEach(row => {
            if (row.startDate === dateText) {
                events.push({ key: row.id + '-start', text: '目标「' + row.title + '」开始', done: false });
            }
            if (row.completedAt === dateText) {
                events.push({
                    key: row.id + '-done',
                    text: (row.kind === 'spend' ? '守住了目标「' : '攒够了目标「') + row.title + '」',
                    done: true,
                });
            }
            // 到期日与达成日是同一天时只显示上面那条，不重复
            if (row.endDate !== '' && row.endDate === dateText && row.completedAt !== dateText) {
                events.push({
                    key: row.id + '-end',
                    text: '目标「' + row.title + '」到期，' + (row.hasTarget ? row.gapText : row.progressText),
                    done: false,
                });
            }
        });

        this.setData({
            selectedDate: dateText,
            selectedLabel: format.dateLabel(dateText) + ' ' + format.weekdayLabel(dateText),
            selectedSummary: parts.length > 0 ? parts.join(' · ') : '这天没有记录',
            dayItems: group ? group.items : [],
            dayEvents: events,
        });
    },

    // 日历上的便捷删除：确认一次即删，流水不受影响
    handleDeleteGoal(event) {
        const id = event.currentTarget.dataset.id;
        const row = (this.goalRows || []).filter(item => item.id === id)[0];
        if (!row) {
            return;
        }
        wx.showModal({
            title: '删除目标',
            content: '「' + row.title + '」将被删除，流水记录不受影响。',
            confirmText: '删除',
            confirmColor: '#C96A5B',
            success: modal => {
                if (!modal.confirm) {
                    return;
                }
                goalStore.remove(id).then(result => {
                    if (result.error) {
                        wx.showToast({ title: result.error.message, icon: 'none' });
                        return;
                    }
                    wx.showToast({ title: '已删除', icon: 'success', duration: 700 });
                    this.loadData();
                });
            },
        });
    },

    handlePickDay(event) {
        const dateText = event.currentTarget.dataset.date;
        if (!dateText) {
            return;
        }
        // 点到前后月的补位格子：直接切到那个月再看
        if (dateText.slice(0, 7) !== this.data.month) {
            this.setData({ selectedDate: dateText });
            this.applyMonth(dateText.slice(0, 7));
            return;
        }
        this.renderDay(dateText);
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

    handleAdd() {
        wx.navigateTo({ url: '/pages/add/add' });
    },
});
