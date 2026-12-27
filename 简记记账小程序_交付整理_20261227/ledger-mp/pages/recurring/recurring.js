// 周期记账管理：查看模板、开关、删除。
const recurringStore = require('../../utils/recurring-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        viewState: 'loading',
        errorText: '',
        rows: [],
    },

    onLoad() {
        share.enableShareMenu();
        this.loadData();
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        this.loadData();
    },

    loadData() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        Promise.all([
            recurringStore.list(),
            categoryStore.list({ includeHidden: true }),
        ]).then(results => {
            const templatesResult = results[0];
            const categoriesResult = results[1];

            if (templatesResult.error) {
                this.setData({ viewState: 'error', errorText: templatesResult.error.message });
                return;
            }

            const categories = categoriesResult.error ? [] : categoriesResult.data;
            const categoryMap = ledger.buildCategoryMap(categories);
            const today = format.currentDate();
            const rows = templatesResult.data.map(template => this.decorate(template, categoryMap, today));

            this.setData({
                rows,
                viewState: rows.length === 0 ? 'empty' : 'ready',
            });
        });
    },

    decorate(template, categoryMap, today) {
        const category = categoryMap[template.categoryId];
        return {
            id: template.id,
            icon: category ? category.icon : '🏷️',
            bgColor: category ? ledger.hexToRgba(category.color, 0.16) : 'rgba(151, 162, 154, 0.14)',
            name: category ? category.name : '分类已删除',
            note: template.note,
            amountText: (template.type === 'income' ? '+' : '-') + format.formatAmount(template.amount),
            isIncome: template.type === 'income',
            dayText: '每月 ' + template.dayOfMonth + ' 日',
            dayNumber: template.dayOfMonth,
            enabled: template.enabled,
            nextText: this.nextRunText(template, today),
        };
    },

    nextRunText(template, today) {
        const thisMonth = today.slice(0, 7);
        const current = recurringStore.dateForMonth(thisMonth, template.dayOfMonth);
        const next = current && current >= today
            ? current
            : recurringStore.dateForMonth(format.shiftMonth(thisMonth, 1), template.dayOfMonth);

        if (template.endMonth && next.slice(0, 7) > template.endMonth) {
            return '已结束';
        }
        return '下次 ' + format.dateLabel(next);
    },

    handleRetry() {
        this.loadData();
    },

    handleToggle(event) {
        const id = String(event.currentTarget.dataset.id || '');
        const target = this.findRow(id);
        if (!target) {
            return;
        }
        recurringStore.toggle(id, !target.enabled).then(result => {
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none' });
                return;
            }
            this.loadData();
        });
    },

    handleRowTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        const target = this.findRow(id);
        if (!target) {
            return;
        }
        wx.showActionSheet({
            itemList: ['删除这条周期记账'],
            itemColor: '#C96A5B',
            success: result => {
                if (result.tapIndex === 0) {
                    this.confirmDelete(target);
                }
            },
        });
    },

    confirmDelete(row) {
        wx.showModal({
            title: '删除周期记账',
            content: '「' + row.name + ' · 每月 ' + row.dayNumber + ' 日」将不再自动生成，已经记过的流水保留。',
            confirmText: '删除',
            confirmColor: '#C96A5B',
            success: result => {
                if (!result.confirm) {
                    return;
                }
                recurringStore.remove(row.id).then(removed => {
                    if (removed.error) {
                        wx.showToast({ title: removed.error.message, icon: 'none' });
                        return;
                    }
                    wx.showToast({ title: '已删除', icon: 'success', duration: 800 });
                    this.loadData();
                });
            },
        });
    },

    handleCreate() {
        wx.navigateTo({ url: '/pages/add/add' });
    },

    findRow(id) {
        const rows = this.data.rows || [];
        for (let i = 0; i < rows.length; i += 1) {
            if (rows[i].id === id) {
                return rows[i];
            }
        }
        return null;
    },
});
