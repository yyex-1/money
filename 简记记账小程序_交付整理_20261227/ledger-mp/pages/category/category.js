// 分类管理：内置分类只能隐藏，自定义分类可删除；新增走底部弹层
const categoryStore = require('../../utils/category-store');
const recordStore = require('../../utils/record-store');
const ledger = require('../../utils/ledger');
const { EMOJI_CHOICES } = require('../../utils/constants');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        type: 'expense',
        segIndex: 0,
        viewState: 'loading',
        errorText: '',
        list: [],
        showSheet: false,
        formName: '',
        formIcon: '📦',
        iconChoices: EMOJI_CHOICES,
        sheetError: '',
        submitting: false,
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
    },

    onLoad(options) {
        share.enableShareMenu();
        const type = options && options.type === 'income' ? 'income' : 'expense';
        this.setData({
            type,
            segIndex: type === 'income' ? 1 : 0,
        });
        this.loadList();
    },

    loadList() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        categoryStore.list({ type: this.data.type, includeHidden: true }).then(result => {
            if (result.error) {
                this.setData({ viewState: 'error', errorText: result.error.message });
                return;
            }
            const list = result.data.map(item => ({
                id: item.id,
                name: item.name,
                icon: item.icon,
                bgColor: ledger.hexToRgba(item.color, 0.16),
                hidden: item.hidden,
                builtin: item.builtin,
                badge: item.builtin ? '内置' : '自定义',
            }));
            this.setData({
                list,
                viewState: list.length === 0 ? 'empty' : 'ready',
            });
        });
    },

    handleRetry() {
        this.loadList();
    },

    handleSegTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (index === this.data.segIndex) {
            return;
        }
        this.setData({
            segIndex: index,
            type: index === 1 ? 'income' : 'expense',
        });
        this.loadList();
    },

    handleToggleHidden(event) {
        const id = event.currentTarget.dataset.id;
        const raw = event.currentTarget.dataset.hidden;
        const hidden = raw === true || raw === 'true';
        categoryStore.setHidden(id, !hidden).then(result => {
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none' });
                return;
            }
            this.loadList();
        });
    },

    handleRemove(event) {
        const id = event.currentTarget.dataset.id;
        const name = event.currentTarget.dataset.name || '这个分类';
        // 先查分类下的记录数，把删除的影响说清楚，避免用户莫名看到「未分类」记录
        recordStore.countByCategory(id).then(countResult => {
            const count = countResult.error ? 0 : (countResult.data || 0);
            const impact = count > 0
                ? '分类下的 ' + count + ' 笔记录会保留，显示为「未分类」。'
                : '删除后不可恢复。';
            wx.showModal({
                title: '删除分类',
                content: '删除「' + name + '」？' + impact,
                confirmText: '删除',
                confirmColor: '#C96A5B',
                success: modal => {
                    if (!modal.confirm) {
                        return;
                    }
                    categoryStore.remove(id).then(result => {
                        if (result.error) {
                            wx.showToast({ title: result.error.message, icon: 'none' });
                            return;
                        }
                        wx.showToast({ title: '已删除', icon: 'success', duration: 700 });
                        this.loadList();
                    });
                },
            });
        });
    },

    handleOpenSheet() {
        this.setData({
            showSheet: true,
            formName: '',
            formIcon: '📦',
            sheetError: '',
            submitting: false,
        });
    },

    handleCloseSheet() {
        if (this.data.submitting) {
            return;
        }
        this.setData({ showSheet: false, sheetError: '' });
    },

    handleMaskTap() {
        this.handleCloseSheet();
    },

    handleNameInput(event) {
        this.setData({ formName: event.detail.value, sheetError: '' });
    },

    handlePickIcon(event) {
        this.setData({ formIcon: String(event.currentTarget.dataset.icon || '📦') });
    },

    handleSaveCategory() {
        if (this.data.submitting) {
            return;
        }
        const name = this.data.formName.trim();
        if (name === '') {
            this.setData({ sheetError: '请填写分类名称' });
            return;
        }
        this.setData({ submitting: true, sheetError: '' });
        categoryStore.create({
            type: this.data.type,
            name,
            icon: this.data.formIcon,
        }).then(result => {
            if (result.error) {
                this.setData({ submitting: false, sheetError: result.error.message });
                return;
            }
            this.setData({ submitting: false, showSheet: false });
            wx.showToast({ title: '已添加', icon: 'success', duration: 700 });
            this.loadList();
        });
    },
});
