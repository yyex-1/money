// 记账目标：设立 / 删除存钱、省钱目标。
// 时间长度自己定：起始日必填（默认今天），终止日可以设也可以不设；
// 进度与完成日由流水实时推算（见 utils/goal-store.js decorate）。
const recordStore = require('../../utils/record-store');
const goalStore = require('../../utils/goal-store');
const format = require('../../utils/format');
const { AMOUNT_MAX_CENTS } = require('../../utils/constants');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        viewState: 'loading',
        errorText: '',
        form: {
            title: '',
            kind: 'save',
            amountInput: '',
            startDate: '',
            endDate: '',
        },
        // picker 需要一个合法初值，终止日未设时用它兜底
        pickEndValue: '',
        formError: '',
        kindList: [
            { key: 'save', text: '存钱', desc: '区间内攒到目标额；攒够即结束' },
            { key: 'spend', text: '省钱', desc: '区间内支出不超过上限' },
        ],
        rows: [],
    },

    onLoad() {
        share.enableShareMenu();
        const today = format.currentDate();
        this.setData({ 'form.startDate': today, pickEndValue: today });
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        this.loadData();
    },

    loadData() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        Promise.all([
            goalStore.list(),
            recordStore.list({}),
        ]).then(results => {
            const goalsResult = results[0];
            const recordsResult = results[1];
            if (goalsResult.error) {
                this.setData({ viewState: 'error', errorText: goalsResult.error.message });
                return;
            }
            const records = recordsResult.error ? [] : recordsResult.data || [];
            const rows = goalStore.decorate(goalsResult.data, records, format.currentDate())
                .slice()
                .sort((a, b) => {
                    // 进行中 → 未开始 → 已结束（达成 / 到期），同组内按设立时间倒序
                    const rankOf = row => {
                        if (row.done || row.failed || row.ended) {
                            return 2;
                        }
                        return row.notStarted ? 1 : 0;
                    };
                    if (rankOf(a) !== rankOf(b)) return rankOf(a) - rankOf(b);
                    if (a.createdAt === b.createdAt) return 0;
                    return a.createdAt < b.createdAt ? 1 : -1;
                });
            this.setData({ rows, viewState: 'ready' });
        });
    },

    handleRetry() {
        this.loadData();
    },

    handleTitleInput(event) {
        this.setData({ 'form.title': event.detail.value, formError: '' });
    },

    handleKindTap(event) {
        const key = event.currentTarget.dataset.key;
        if (key === this.data.form.kind) {
            return;
        }
        this.setData({ 'form.kind': key, formError: '' });
    },

    handleAmountInput(event) {
        this.setData({ 'form.amountInput': event.detail.value, formError: '' });
    },

    handleStartChange(event) {
        const value = event.detail && event.detail.value;
        if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            return;
        }
        // 起始日往后挪时，早于它的终止日自动让路
        const endDate = this.data.form.endDate !== '' && this.data.form.endDate < value
            ? value
            : this.data.form.endDate;
        this.setData({
            'form.startDate': value,
            'form.endDate': endDate,
            pickEndValue: endDate !== '' ? endDate : value,
            formError: '',
        });
    },

    handleEndChange(event) {
        const value = event.detail && event.detail.value;
        if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            return;
        }
        if (value < this.data.form.startDate) {
            this.setData({ formError: '终止日不能早于起始日' });
            return;
        }
        this.setData({ 'form.endDate': value, pickEndValue: value, formError: '' });
    },

    handleClearEnd() {
        this.setData({ 'form.endDate': '', pickEndValue: this.data.form.startDate, formError: '' });
    },

    handleCreate() {
        const form = this.data.form;
        const title = form.title.trim();
        if (title === '') {
            this.setData({ formError: '先给目标起个名字' });
            return;
        }
        const raw = form.amountInput.trim();
        let cents = 0;
        if (raw !== '') {
            cents = format.toCents(raw);
            if (!Number.isFinite(cents) || cents <= 0 || cents > AMOUNT_MAX_CENTS) {
                this.setData({ formError: '金额要大于 0' });
                return;
            }
        }
        if (form.kind === 'spend' && cents <= 0) {
            this.setData({ formError: '省钱目标要给一个上限金额' });
            return;
        }
        if (form.endDate !== '' && form.endDate < form.startDate) {
            this.setData({ formError: '终止日不能早于起始日' });
            return;
        }
        goalStore.create({
            title,
            kind: form.kind,
            target: cents,
            startDate: form.startDate,
            endDate: form.endDate,
            createdAt: format.currentDate(),
        }).then(result => {
            if (result.error) {
                this.setData({ formError: result.error.message });
                return;
            }
            wx.showToast({ title: '目标已设立', icon: 'success', duration: 900 });
            this.setData({
                form: {
                    title: '',
                    kind: form.kind,
                    amountInput: '',
                    startDate: form.startDate,
                    endDate: form.endDate,
                },
                formError: '',
            });
            this.loadData();
        });
    },

    handleRemoveGoal(event) {
        const id = event.currentTarget.dataset.id;
        const row = this.data.rows.filter(item => item.id === id)[0];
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
});
