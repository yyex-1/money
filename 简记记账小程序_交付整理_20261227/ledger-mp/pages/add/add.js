// 记一笔：新增与编辑共用。支出/收入分段 + 分类网格 + 自定义数字键盘。
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const parseEntry = require('../../utils/parse-entry');
const recurringStore = require('../../utils/recurring-store');
const goalStore = require('../../utils/goal-store');
const storage = require('../../utils/storage');
const { AMOUNT_MAX_CENTS, STORAGE_KEYS, ACCOUNTS, DEFAULT_ACCOUNT } = require('../../utils/constants');
const share = require('../../utils/share');

// 账户芯片是静态数据，装饰一次全局复用
const ACCOUNT_CHIPS = ACCOUNTS.map(item => ({
    id: item.id,
    name: item.name,
    icon: item.icon,
    badge: item.badge,
    tone: item.tone,
    toneBg: item.toneBg,
}));

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        mode: 'create',
        recordId: '',
        segIndex: 0,
        type: 'expense',
        amountText: '0',
        note: '',
        date: '',
        dateLabel: '',
        today: '',
        categories: [],
        categoryId: '',
        catEmpty: false,
        currentCategoryIcon: '🏷️',
        currentCategoryName: '选择分类',
        currentCategoryBg: 'rgba(151, 162, 154, 0.14)',
        accounts: ACCOUNT_CHIPS,
        account: DEFAULT_ACCOUNT,
        accountFrom: DEFAULT_ACCOUNT,
        accountTo: 'bank',
        errorText: '',
        saving: false,
        smartText: '',
        smartTip: '',
        smartTipType: '',
        repeatMonthly: false,
        repeatDay: 1,
        padExpanded: true,
        draftRestored: false,
        hasDraft: false,
        goalLine: '',
    },

    onLoad(options) {
        share.enableShareMenu();
        const today = format.currentDate();
        const mode = options && options.mode === 'edit' ? 'edit' : 'create';
        // 「再来一笔」：沿用某条记录的收支类型/金额/分类/备注，但日期用今天、仍是新建
        const presetId = options && options.mode === 'repeat' && options.id ? String(options.id) : '';
        this.selectedByType = { expense: '', income: '' };
        this.skipNextShow = true;

        this.setData({
            mode,
            recordId: options && options.mode === 'edit' && options.id ? String(options.id) : '',
            today,
            date: today,
            dateLabel: this.dateText(today),
            repeatDay: Number(today.slice(8, 10)),
        });

        // 2026-11-26：记账默认沿用上次用的账户，减少每笔手动切换。
        // 草稿不存 account；编辑 / 再来一笔会各自 setData 覆盖，不冲突。
        const last = storage.readText(STORAGE_KEYS.ACCOUNT_LAST, '');
        const remembered = ACCOUNT_CHIPS.some(item => item.id === last.value)
            ? last.value : DEFAULT_ACCOUNT;
        this.setData({ account: remembered, accountFrom: remembered });

        if (mode === 'edit') {
            this.loadRecord();
        } else if (presetId !== '') {
            this.loadPreset(presetId);
        } else {
            this.restoreDraft();
        }
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        // 目标提示跟随日期所在月份，每次露出都刷新
        this.loadGoalHint();
        // 从分类管理页返回时刷新分类，保留当前选择
        if (this.skipNextShow) {
            this.skipNextShow = false;
            return;
        }
        this.loadCategories(this.data.type, this.data.categoryId);
    },

    /* ——— 草稿：没记完的一笔先存起来，下次进来原样恢复 ——— */
    restoreDraft() {
        const read = storage.readObject(STORAGE_KEYS.DRAFT);
        const draft = read.ok ? read.value : null;
        const valid = draft !== null && typeof draft === 'object'
            && (draft.type === 'expense' || draft.type === 'income')
            && Number.isFinite(draft.amount) && draft.amount > 0
            && /^(\d{4})-(\d{2})-(\d{2})$/.test(String(draft.date));
        if (!valid) {
            this.setData({ hasDraft: false, draftRestored: false });
            this.loadCategories('expense', '');
            return;
        }
        this.setData({
            type: draft.type,
            segIndex: draft.type === 'income' ? 1 : 0,
            amountText: format.formatAmountPlain(draft.amount),
            note: typeof draft.note === 'string' ? draft.note : '',
            date: draft.date,
            dateLabel: this.dateText(draft.date),
            repeatDay: Number(draft.date.slice(8, 10)),
            draftRestored: true,
            hasDraft: true,
        });
        this.loadCategories(draft.type, typeof draft.categoryId === 'string' ? draft.categoryId : '');
    },

    handleSaveDraft() {
        // 转账是一步完成的，没有「没记完」的中间态
        if (this.data.type === 'transfer') {
            wx.showToast({ title: '转账不用存草稿', icon: 'none' });
            return;
        }
        const cents = format.toCents(this.data.amountText);
        if (!(cents > 0) || cents > AMOUNT_MAX_CENTS) {
            this.setData({ errorText: '先填一个金额，再存草稿' });
            return;
        }
        const write = storage.writeObject(STORAGE_KEYS.DRAFT, {
            type: this.data.type,
            amount: cents,
            categoryId: this.data.categoryId,
            note: this.data.note,
            date: this.data.date,
            savedAt: Date.now(),
        });
        if (!write.ok) {
            wx.showToast({ title: '草稿没存上，再试一次', icon: 'none' });
            return;
        }
        this.setData({ hasDraft: true, errorText: '' });
        wx.showToast({ title: '已存草稿', icon: 'success', duration: 800 });
    },

    handleClearDraft() {
        storage.remove(STORAGE_KEYS.DRAFT);
        this.setData({ hasDraft: false, draftRestored: false });
        wx.showToast({ title: '已清除草稿', icon: 'success', duration: 700 });
    },

    /* ——— 目标提示：正在进行中的目标，记一笔时顺手看一眼 ——— */
    loadGoalHint() {
        if (this.data.mode !== 'create') {
            this.setData({ goalLine: '' });
            return;
        }
        const today = format.currentDate();
        Promise.all([
            goalStore.list(),
            recordStore.list({}),
        ]).then(results => {
            const goalsResult = results[0];
            if (goalsResult.error) {
                this.setData({ goalLine: '' });
                return;
            }
            const records = results[1].error ? [] : results[1].data || [];
            const parts = goalStore.decorate(goalsResult.data, records, today)
                .filter(item => !item.done && !item.failed && !item.ended && !item.notStarted)
                .filter(item => item.startDate <= today && (item.endDate === '' || today <= item.endDate))
                .slice(0, 2)
                .map(item => item.kindText + '「' + item.title + '」' + (item.hasTarget ? item.percentText : item.progressText));
            this.setData({ goalLine: parts.join('　·　') });
        });
    },

    dateText(dateText) {
        const parts = format.parseDateParts(dateText);
        if (!parts) {
            return dateText;
        }
        const now = new Date();
        const prefix = parts.year === now.getFullYear() ? '' : String(parts.year) + '年';
        return prefix + format.dateLabel(dateText) + ' ' + format.weekdayLabel(dateText);
    },

    loadRecord() {
        recordStore.get(this.data.recordId).then(result => {
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none' });
                setTimeout(() => {
                    wx.navigateBack({ delta: 1 });
                }, 900);
                return;
            }
            const record = result.data;
            const type = record.type;
            const isTransfer = type === 'transfer';
            this.setData({
                type,
                segIndex: isTransfer ? 2 : (type === 'income' ? 1 : 0),
                amountText: format.formatAmountPlain(record.amount),
                note: record.note,
                date: record.date,
                dateLabel: this.dateText(record.date),
                account: record.account || this.data.account,
                accountFrom: isTransfer ? (record.accountFrom || this.data.accountFrom) : this.data.accountFrom,
                accountTo: isTransfer ? (record.accountTo || this.data.accountTo) : this.data.accountTo,
            });
            if (!isTransfer) {
                this.loadCategories(type, record.categoryId);
            }
        });
    },

    // 再来一笔：照抄原记录的收支类型、金额、分类、备注，日期保持今天
    loadPreset(id) {
        recordStore.get(id).then(result => {
            if (result.error) {
                wx.showToast({ title: '原记录已不存在', icon: 'none' });
                this.loadCategories('expense', '');
                return;
            }
            const record = result.data;
            const type = record.type;
            const isTransfer = type === 'transfer';
            this.setData({
                type,
                segIndex: isTransfer ? 2 : (type === 'income' ? 1 : 0),
                amountText: format.formatAmountPlain(record.amount),
                note: record.note || '',
                account: record.account || this.data.account,
                accountFrom: isTransfer ? (record.accountFrom || this.data.accountFrom) : this.data.accountFrom,
                accountTo: isTransfer ? (record.accountTo || this.data.accountTo) : this.data.accountTo,
            });
            if (!isTransfer) {
                this.loadCategories(type, record.categoryId);
            }
            wx.showToast({ title: '已带入上次内容', icon: 'none' });
        });
    },

    loadCategories(type, selectedId) {
        return categoryStore.list({ type }).then(result => {
            if (result.error) {
                this.setData({
                    categories: [],
                    catEmpty: true,
                    categoryId: '',
                    errorText: result.error.message,
                });
                return;
            }

            const list = result.data || [];
            let target = selectedId || this.selectedByType[type] || '';
            const exists = list.filter(item => item.id === target).length > 0;
            if (!exists) {
                target = list.length > 0 ? list[0].id : '';
            }
            this.selectedByType[type] = target;

            const decorated = list.map(item => ({
                id: item.id,
                name: item.name,
                icon: item.icon,
                bgColor: ledger.hexToRgba(item.color, 0.16),
                active: item.id === target,
            }));
            const current = decorated.filter(item => item.active);

            this.setData({
                categories: decorated,
                categoryId: target,
                catEmpty: list.length === 0,
                currentCategoryName: current.length > 0 ? current[0].name : '选择分类',
                currentCategoryIcon: current.length > 0 ? current[0].icon : '🏷️',
                currentCategoryBg: current.length > 0 ? current[0].bgColor : 'rgba(151, 162, 154, 0.14)',
            });
        });
    },

    handleSegTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (index === this.data.segIndex) {
            return;
        }
        const type = index === 2 ? 'transfer' : (index === 1 ? 'income' : 'expense');
        this.setData({
            segIndex: index,
            type,
            errorText: '',
        });
        if (type !== 'transfer') {
            this.loadCategories(type, this.selectedByType[type] || '');
        }
    },

    // 账户芯片：支出 / 收入选「从哪个账户花的」，转账分转出 / 转入两组
    handleAccountTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        if (ACCOUNT_CHIPS.some(item => item.id === id) && id !== this.data.account) {
            this.setData({ account: id, errorText: '' });
        }
    },

    handleFromTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        if (ACCOUNT_CHIPS.some(item => item.id === id) && id !== this.data.accountFrom) {
            const patch = { accountFrom: id, errorText: '' };
            // 转出换成与转入相同的账户时，自动把转入挪到另一个账户，避免同户互转
            if (id === this.data.accountTo) {
                patch.accountTo = this.data.accountFrom;
            }
            this.setData(patch);
        }
    },

    handleToTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        if (ACCOUNT_CHIPS.some(item => item.id === id) && id !== this.data.accountTo) {
            const patch = { accountTo: id, errorText: '' };
            if (id === this.data.accountFrom) {
                patch.accountFrom = this.data.accountTo;
            }
            this.setData(patch);
        }
    },

    handlePickCategory(event) {
        const id = event.currentTarget.dataset.id;
        if (!id || id === this.data.categoryId) {
            return;
        }
        this.selectedByType[this.data.type] = id;
        const decorated = this.data.categories.map(item => ({
            id: item.id,
            name: item.name,
            icon: item.icon,
            bgColor: item.bgColor,
            active: item.id === id,
        }));
        const current = decorated.filter(item => item.active);
        this.setData({
            categories: decorated,
            categoryId: id,
            errorText: '',
            currentCategoryName: current.length > 0 ? current[0].name : '选择分类',
            currentCategoryIcon: current.length > 0 ? current[0].icon : '🏷️',
            currentCategoryBg: current.length > 0 ? current[0].bgColor : 'rgba(151, 162, 154, 0.14)',
        });
    },

    handleKey(event) {
        const key = String(event.currentTarget.dataset.key || '');
        let value = this.data.amountText;

        if (key === 'del') {
            value = value.length > 1 ? value.slice(0, -1) : '0';
        } else if (key === 'clear') {
            value = '0';
        } else if (key === '.') {
            if (value.indexOf('.') !== -1) {
                return;
            }
            value = value + '.';
        } else if (/^\d$/.test(key)) {
            const dotIndex = value.indexOf('.');
            if (dotIndex !== -1 && value.length - dotIndex > 2) {
                return;
            }
            if (dotIndex === -1 && value.length >= 8) {
                return;
            }
            value = value === '0' ? key : value + key;
        } else {
            return;
        }

        // 输入时就拦住超上限的金额（如 99,999,999.99），不等到保存才报错
        const nextCents = format.toCents(value);
        if (Number.isFinite(nextCents) && nextCents > AMOUNT_MAX_CENTS) {
            return;
        }

        this.setData({ amountText: value, errorText: '' });
    },

    handleNoteInput(event) {
        this.setData({ note: event.detail.value, errorText: '' });
    },

    handleDateChange(event) {
        const date = event.detail.value;
        this.setData({
            date,
            dateLabel: this.dateText(date),
            repeatDay: Number(date.slice(8, 10)),
            errorText: '',
        });
    },

    handleToggleRepeat() {
        if (this.data.mode === 'edit' || this.data.type === 'transfer') {
            return;
        }
        this.setData({
            repeatMonthly: !this.data.repeatMonthly,
            repeatDay: Number(this.data.date.slice(8, 10)),
            errorText: '',
        });
    },

    handleSmartInput(event) {
        this.setData({
            smartText: event.detail.value,
            smartTip: '',
            smartTipType: '',
        });
    },

    // 解析成功只回填表单，仍然要用户点「保存」才落库，避免误记
    handleSmartParse() {
        if (this.data.mode === 'edit') {
            return;
        }
        if (this.data.type === 'transfer') {
            this.setData({ smartTip: '转账直接填金额保存就行', smartTipType: 'err' });
            return;
        }
        const parsed = parseEntry.parse(this.data.smartText, {});
        if (!parsed.ok) {
            this.setData({ smartTip: parsed.error, smartTipType: 'err' });
            return;
        }

        const type = parsed.type;
        this.setData({
            segIndex: type === 'income' ? 1 : 0,
            type,
            amountText: parsed.amountText,
            note: parsed.note,
            date: parsed.date,
            dateLabel: this.dateText(parsed.date),
            errorText: '',
            smartTip: this.smartTipText(parsed, ''),
            smartTipType: 'ok',
        });

        this.loadCategories(type, parsed.categoryId || '').then(() => {
            this.setData({ smartTip: this.smartTipText(parsed, this.data.currentCategoryName) });
        });

        if (wx.hideKeyboard) {
            wx.hideKeyboard({});
        }
    },

    smartTipText(parsed, resolvedName) {
        const categoryText = parsed.categoryId === '' ? '分类待选' : (resolvedName || '分类已选');
        const dateText = parsed.isToday ? '今天' : format.dateLabel(parsed.date);
        return '已填好：' + categoryText + ' · ¥' + parsed.amountText + ' · ' + dateText + '，点右下角保存';
    },

    handleSave() {
        if (this.data.saving) {
            return;
        }
        const cents = format.toCents(this.data.amountText);
        if (!(cents > 0)) {
            this.setData({ errorText: '请输入大于 0 的金额' });
            return;
        }
        if (cents > AMOUNT_MAX_CENTS) {
            this.setData({ errorText: '单笔最多记到 99,999,999.99 元' });
            return;
        }
        if (this.data.type === 'transfer') {
            if (this.data.accountFrom === this.data.accountTo) {
                this.setData({ errorText: '转出和转入不能是同一个账户' });
                return;
            }
            const transferPayload = {
                type: 'transfer',
                amount: cents,
                categoryId: '',
                note: this.data.note,
                date: this.data.date,
                accountFrom: this.data.accountFrom,
                accountTo: this.data.accountTo,
            };
            this.setData({ saving: true, errorText: '' });
            const transferRequest = this.data.mode === 'edit'
                ? recordStore.update(this.data.recordId, transferPayload)
                : recordStore.create(transferPayload);
            transferRequest.then(result => {
                if (result.error) {
                    this.setData({ saving: false, errorText: result.error.message });
                    return;
                }
                this.finishSave(this.data.mode === 'edit' ? '已保存' : '已转账');
            });
            return;
        }

        if (this.data.categoryId === '') {
            this.setData({ errorText: '请先选择一个分类' });
            return;
        }

        const payload = {
            type: this.data.type,
            amount: cents,
            categoryId: this.data.categoryId,
            note: this.data.note,
            date: this.data.date,
            account: this.data.account,
        };

        this.setData({ saving: true, errorText: '' });

        const request = this.data.mode === 'edit'
            ? recordStore.update(this.data.recordId, payload)
            : recordStore.create(payload);

        request.then(result => {
            if (result.error) {
                this.setData({ saving: false, errorText: result.error.message });
                return;
            }
            // 记住这次用的账户（转账记转出方），下次进来直接带上
            storage.writeText(STORAGE_KEYS.ACCOUNT_LAST,
                this.data.type === 'transfer' ? this.data.accountFrom : this.data.account);
            if (this.data.mode === 'create' && this.data.repeatMonthly) {
                this.saveRecurring(payload);
                return;
            }
            this.finishSave(this.data.mode === 'edit' ? '已保存' : '已记一笔');
        });
    },

    // 收起 / 展开数字键盘：收起后底部只剩「展开键盘 + 保存」迷你条
    handlePadToggle() {
        this.setData({ padExpanded: !this.data.padExpanded });
    },

    // 开关打开时顺手存一条周期模板；本月这条已经记过了，用 lastRunMonth 标记住，不会再生成一次
    saveRecurring(payload) {
        const month = payload.date.slice(0, 7);
        recurringStore.create({
            type: payload.type,
            amount: payload.amount,
            categoryId: payload.categoryId,
            note: payload.note,
            dayOfMonth: this.data.repeatDay,
            startMonth: month,
            lastRunMonth: month,
            enabled: true,
        }).then(result => {
            this.setData({ saving: false });
            this.tapFeedback();
            if (result.error) {
                wx.showToast({ title: '已记账，周期设置没生效', icon: 'none', duration: 1600 });
            } else {
                // 带 success 图标时标题超过 7 个字会被截断，这条信息更重要，用纯文字
                wx.showToast({ title: '已记一笔 · 每月重复', icon: 'none', duration: 1400 });
            }
            setTimeout(() => {
                wx.navigateBack({ delta: 1 });
            }, 520);
        });
    },

    // 轻触感：部分设备 / 模拟器不支持震动，失败静默，不影响保存
    tapFeedback() {
        wx.vibrateShort({
            type: 'light',
            fail: () => {},
        });
    },

    finishSave(title) {
        this.setData({ saving: false });
        // 新建成功即草稿使命完成，清掉，避免下次进来误恢复
        if (this.data.mode === 'create') {
            storage.remove(STORAGE_KEYS.DRAFT);
            this.setData({ hasDraft: false, draftRestored: false });
        }
        // 轻触感：保存成功给一下很轻的短震动，收尾舒缓
        this.tapFeedback();
        wx.showToast({
            title,
            icon: 'success',
            duration: 800,
        });
        setTimeout(() => {
            wx.navigateBack({ delta: 1 });
        }, 400);
    },

    handleDelete() {
        wx.showModal({
            title: '删除这条记录',
            content: '删除后不可恢复，确定继续吗？',
            confirmText: '删除',
            confirmColor: '#C96A5B',
            success: result => {
                if (!result.confirm) {
                    return;
                }
                recordStore.remove(this.data.recordId).then(removed => {
                    if (removed.error) {
                        wx.showToast({ title: removed.error.message, icon: 'none' });
                        return;
                    }
                    wx.showToast({ title: '已删除', icon: 'success', duration: 700 });
                    setTimeout(() => {
                        wx.navigateBack({ delta: 1 });
                    }, 360);
                });
            },
        });
    },

    handleOpenCategories() {
        wx.navigateTo({ url: '/pages/category/category?type=' + this.data.type });
    },
});
