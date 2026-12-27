// 我的：累计数据 + 分类管理 / 清除数据 / 关于
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const budgetStore = require('../../utils/budget-store');
const goalStore = require('../../utils/goal-store');
const exportUtil = require('../../utils/export');
const importCsv = require('../../utils/import-csv');
const importBill = require('../../utils/import-bill');
const backup = require('../../utils/backup');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const accountBaseline = require('../../utils/account-baseline');
const { syncTabBar } = require('../../utils/tabbar');
const share = require('../../utils/share');

const MAIN_GROUPS = [
    {
        key: 'group-main',
        title: '账本设置',
        items: [
            { key: 'budget', text: '月度预算', desc: '设置本月总额与分类额度' },
            { key: 'goal', text: '记账目标', desc: '存钱 / 省钱目标，日历里能看到' },
            { key: 'recurring', text: '周期记账', desc: '房租、订阅、工资自动生成' },
            { key: 'category', text: '分类管理', desc: '新增、改名或隐藏分类' },
        ],
    },
    {
        key: 'group-more',
        title: '数据',
        items: [
            { key: 'export', text: '导出账单', desc: 'CSV 文件，可发到微信长期保存' },
            { key: 'import', text: '导入账单', desc: '微信 / 支付宝账单或通用 CSV，重复自动跳过' },
            { key: 'backup', text: '备份数据', desc: '本机保留最近 3 份快照，有云环境时可上传' },
            { key: 'restore', text: '恢复数据', desc: '从本机快照或云端恢复整本账' },
            { key: 'clear', text: '清除全部流水', desc: '分类保留，流水不可恢复' },
            { key: 'about', text: '关于简记', desc: 'v1.1 · 数据只存本机，可备份' },
        ],
    },
];

/* 账户余额的读写、金额解析与保存统一放在 utils/account-baseline.js，
 * 与「账户余额设置」页共用；本页只负责展示余额与较上次校准的变动。 */

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        viewState: 'loading',
        errorText: '',
        animClass: 'rise',
        stats: {
            countText: '0',
            dayCountText: '0',
            expenseText: '0.00',
            incomeText: '0.00',
        },
        accountRows: [],
        menuGroups: MAIN_GROUPS,
    },

    onShow() {
        share.enableShareMenu();
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        this.setData({ theme: getApp().currentTheme() });
        syncTabBar(this, 2);
        this.refreshMenu();
        // 首次进入动画由节点创建自然触发；之后每次切回本 tab 重播一次
        if (this._entered) {
            this.replayEntrance();
        }
        this._entered = true;
        this.loadData();
    },

    // 切回 tab：播放轻量「落定」动效。节点不销毁，交替 settle / settle-alt 强制重播，无闪帧也不刺眼
    replayEntrance() {
        this.setData({ animClass: this.data.animClass === 'settle' ? 'settle-alt' : 'settle' });
    },

    loadData() {
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });
        recordStore.list({}).then(result => {
            if (result.error) {
                this.setData({
                    viewState: 'error',
                    errorText: result.error.message,
                });
                return;
            }
            const stats = ledger.overallStats(result.data || []);
            const rows = ledger.accountBalances(result.data || [], accountBaseline.readBaselines());
            this.setData({
                stats: {
                    countText: stats.countText,
                    dayCountText: stats.dayCountText,
                    expenseText: stats.expenseText,
                    incomeText: stats.incomeText,
                },
                accountRows: rows,
                viewState: 'ready',
            });
            this.loadBudgetDesc();
            this.loadGoalDesc();
        });
    },

    /* ——— 账户余额：点账户或「设置金额」都进专门的设置页 ———
     * 2026-11-26 起不再用 wx.showModal({editable:true}) 原生弹窗：
     * 专门页面能一次看到 4 个账户、逐项输入、统一保存，也避开
     * Skyline 下原生输入框的表现差异。 */
    handleAccountCellTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        if (accountBaseline.ACCOUNT_IDS.indexOf(id) === -1) {
            return;
        }
        wx.navigateTo({ url: '/pages/account/account?id=' + id });
    },

    handleAccountSettingsTap() {
        wx.navigateTo({ url: '/pages/account/account' });
    },

    // 菜单里直接显示当前预算，比固定文案更有信息量
    loadBudgetDesc() {
        budgetStore.get().then(result => {
            if (result.error) {
                return;
            }
            const total = result.data.total;
            this.setData({
                'menuGroups[0].items[0].desc': total > 0
                    ? '本月 ¥' + format.formatAmount(total)
                    : '设置本月总额与分类额度',
            });
        });
    },

    // 目标菜单项带上数量：一眼知道设了几个、还差几个没达成
    loadGoalDesc() {
        Promise.all([
            goalStore.list(),
            recordStore.list({}),
        ]).then(results => {
            const goalsResult = results[0];
            if (goalsResult.error) {
                return;
            }
            const goals = goalsResult.data;
            if (goals.length === 0) {
                this.setData({ 'menuGroups[0].items[1].desc': '存钱 / 省钱目标，日历里能看到' });
                return;
            }
            const records = results[1].error ? [] : results[1].data || [];
            const rows = goalStore.decorate(goals, records, format.currentDate());
            const open = rows.filter(item => !item.done && !item.failed).length;
            this.setData({
                'menuGroups[0].items[1].desc': '已设 ' + rows.length + ' 个，进行中 ' + open + ' 个',
            });
        });
    },

    handleRetry() {
        this.loadData();
    },

    /* ---------- 菜单 ---------- */

    // v1.0 起「测试数据」分组已从页面移除：这里只把 MAIN_GROUPS 复制成
    // 一份副本，让 loadBudgetDesc / loadGoalDesc 的路径 setData 改的是 data
    // 自己的对象，不会污染模块级常量。只在首次进入时重建一次，避免每次
    // 切回 tab 都重绘整个列表。
    refreshMenu() {
        if (this._menuReady) {
            return;
        }
        this._menuReady = true;
        this.setData({
            menuGroups: MAIN_GROUPS.map(group => ({
                key: group.key,
                title: group.title,
                items: group.items.map(item => Object.assign({}, item)),
            })),
        });
    },

    handleMenuTap(event) {
        const key = event.currentTarget.dataset.key;
        if (key === 'budget') {
            wx.navigateTo({ url: '/pages/budget/budget' });
            return;
        }
        if (key === 'goal') {
            wx.navigateTo({ url: '/pages/goal/goal' });
            return;
        }
        if (key === 'recurring') {
            wx.navigateTo({ url: '/pages/recurring/recurring' });
            return;
        }
        if (key === 'category') {
            wx.navigateTo({ url: '/pages/category/category?type=expense' });
            return;
        }
        if (key === 'clear') {
            this.clearAll();
            return;
        }
        if (key === 'export') {
            this.handleExport();
            return;
        }
        if (key === 'import') {
            this.handleImport();
            return;
        }
        if (key === 'backup') {
            this.handleBackup();
            return;
        }
        if (key === 'restore') {
            this.handleRestore();
            return;
        }
        if (key === 'about') {
            wx.showModal({
                title: '关于简记',
                content: '一个只存本地的小账本：明细、搜索、记一笔（支持一句话识别与转账）、统计、年度对比、预算、周期记账、账户余额与分类管理。数据保存在手机本地，可在「数据」里备份 / 恢复；卸载或清理小程序前记得先备份。',
                showCancel: false,
                confirmText: '知道了',
            });
        }
    },

    // 导出范围：本月 / 今年 / 全部
    handleExport() {
        wx.showActionSheet({
            itemList: ['导出本月', '导出今年', '导出全部'],
            success: result => {
                this.doExport(result.tapIndex);
            },
        });
    },

    doExport(index) {
        const month = format.currentMonth();
        const year = month.slice(0, 4);
        const scopeLabel = index === 0 ? format.monthLabel(month) : (index === 1 ? year + '年' : '全部');

        Promise.all([
            recordStore.list({}),
            categoryStore.list({ includeHidden: true }),
        ]).then(results => {
            const recordsResult = results[0];
            if (recordsResult.error) {
                wx.showToast({ title: recordsResult.error.message, icon: 'none' });
                return;
            }
            let records = recordsResult.data || [];
            if (index === 0) {
                records = records.filter(item => item.date.slice(0, 7) === month);
            }
            if (index === 1) {
                records = records.filter(item => item.date.slice(0, 4) === year);
            }
            if (records.length === 0) {
                wx.showToast({ title: '这个范围还没有记录', icon: 'none' });
                return;
            }

            const categories = results[1].error ? [] : results[1].data;
            const bundle = exportUtil.buildBundle(records, ledger.buildCategoryMap(categories), scopeLabel);

            wx.showLoading({ title: '正在生成', mask: true });
            exportUtil.saveFile(bundle).then(saved => {
                if (saved.error) {
                    wx.hideLoading();
                    wx.showToast({ title: saved.error.message, icon: 'none' });
                    return;
                }
                exportUtil.shareFile(saved.data.filePath, bundle.fileName).then(shared => {
                    wx.hideLoading();
                    if (shared.data && shared.data.shared) {
                        wx.showToast({ title: '已发送', icon: 'success', duration: 900 });
                        return;
                    }
                    this.fallbackCopy(bundle);
                });
            });
        });
    },

    // 分享面板不可用时（如开发者工具）退回复制，内容仍能贴进表格
    fallbackCopy(bundle) {
        wx.showModal({
            title: '账单已生成',
            content: bundle.fileName + '（' + bundle.countText + ' 笔）已存到本机。当前环境不支持直接发送，要把内容复制到剪贴板吗？',
            confirmText: '复制',
            success: result => {
                if (!result.confirm) {
                    return;
                }
                wx.setClipboardData({
                    data: bundle.csv.replace(/^\uFEFF/, ''),
                    success: () => {
                        wx.showToast({ title: '已复制，可粘贴到表格', icon: 'none' });
                    },
                });
            },
        });
    },

    // 导入：聊天里的 CSV 文件，或直接粘贴文本。
    // 微信 / 支付宝官方账单、通用 CSV 都走同一个预览确认流程。
    handleImport() {
        wx.showActionSheet({
            itemList: ['从聊天文件选择 CSV', '从剪贴板粘贴'],
            success: result => {
                if (result.tapIndex === 0) {
                    this.pickImportFile();
                } else {
                    this.readClipboard();
                }
            },
        });
    },

    pickImportFile() {
        if (typeof wx.chooseMessageFile !== 'function') {
            wx.showToast({ title: '当前环境不支持选文件，试试粘贴', icon: 'none' });
            return;
        }
        wx.chooseMessageFile({
            count: 1,
            type: 'file',
            extension: ['csv', 'txt'],
            success: result => {
                const file = result.tempFiles && result.tempFiles[0];
                if (!file || !file.path) {
                    wx.showToast({ title: '没拿到文件内容', icon: 'none' });
                    return;
                }
                this.readImportFile(file.path);
            },
        });
    },

    readImportFile(filePath) {
        const fs = wx.getFileSystemManager && wx.getFileSystemManager();
        if (!fs || typeof fs.readFile !== 'function') {
            wx.showToast({ title: '当前环境不支持读文件', icon: 'none' });
            return;
        }
        fs.readFile({
            filePath,
            encoding: 'utf8',
            success: result => {
                this.previewImport(result.data);
            },
            fail: () => {
                wx.showToast({ title: '文件读取失败', icon: 'none' });
            },
        });
    },

    readClipboard() {
        wx.getClipboardData({
            success: result => {
                this.previewImport(result.data);
            },
            fail: () => {
                wx.showToast({ title: '读不到剪贴板', icon: 'none' });
            },
        });
    },

    // 先分析再确认：把「能进多少 / 跳过多少 / 错几行」讲清楚，用户点确认才写库
    previewImport(text) {
        if (typeof text !== 'string' || text.trim() === '') {
            wx.showToast({ title: '没有可导入的内容', icon: 'none' });
            return;
        }
        Promise.all([
            recordStore.list({}),
            categoryStore.list({ includeHidden: true }),
        ]).then(results => {
            const recordsResult = results[0];
            if (recordsResult.error) {
                wx.showToast({ title: recordsResult.error.message, icon: 'none' });
                return;
            }
            const analysis = importBill.analyzeBill(text, {
                categories: results[1].error ? [] : results[1].data,
                existingRecords: recordsResult.data || [],
            });

            if (analysis.valid.length === 0) {
                wx.showModal({
                    title: '没有可导入的记录',
                    content: importBill.summarize(analysis),
                    showCancel: false,
                    confirmText: '知道了',
                });
                return;
            }

            let content = importBill.summarize(analysis);
            if (analysis.unknownCategories.length > 0) {
                content += '\n\n有 ' + analysis.unknownCategories.length + ' 笔没匹配到分类，会按备注内容智能归类，剩下的归「其他」。';
            }

            wx.showModal({
                title: '导入预览',
                content,
                confirmText: '导入',
                success: modal => {
                    if (!modal.confirm) {
                        return;
                    }
                    wx.showLoading({ title: '正在导入', mask: true });
                    recordStore.createMany(analysis.valid).then(created => {
                        wx.hideLoading();
                        if (created.error) {
                            wx.showToast({ title: created.error.message, icon: 'none' });
                            return;
                        }
                        wx.showToast({
                            title: '已导入 ' + created.data.created + ' 笔',
                            icon: 'none',
                            duration: 1400,
                        });
                        this.loadData();
                    });
                },
            });
        });
    },

    /* ---------- 备份与恢复 ---------- */

    handleBackup() {
        const items = ['备份到本机'];
        const cloud = backup.cloudAvailable();
        if (cloud) {
            items.push('备份到云端');
        }
        wx.showActionSheet({
            itemList: items,
            success: result => {
                if (result.tapIndex === 0) {
                    this.doLocalBackup();
                } else if (cloud) {
                    this.doCloudBackup();
                }
            },
        });
    },

    doLocalBackup() {
        const saved = backup.saveLocal();
        if (saved.error) {
            wx.showToast({ title: saved.error.message, icon: 'none' });
            return;
        }
        wx.showToast({
            title: '已备份（本机 ' + saved.data.total + '/3 份）',
            icon: 'success',
            duration: 1200,
        });
    },

    doCloudBackup() {
        wx.showLoading({ title: '正在上传', mask: true });
        backup.pushCloud().then(result => {
            wx.hideLoading();
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none', duration: 1800 });
                return;
            }
            wx.showToast({ title: '已备份到云端', icon: 'success', duration: 1200 });
        });
    },

    handleRestore() {
        const cloud = backup.cloudAvailable();
        const list = backup.listLocal().data;
        if (list.length === 0 && !cloud) {
            wx.showToast({ title: '还没有备份快照', icon: 'none' });
            return;
        }
        const items = list.map(item => {
            const d = new Date(item.time);
            const pad = n => (n < 10 ? '0' + n : String(n));
            const label = Number.isFinite(item.time) && item.time > 0
                ? (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
                : '快照 ' + (item.index + 1);
            return label + ' · ' + item.count + ' 条';
        });
        if (cloud) {
            items.push('从云端恢复');
        }
        wx.showActionSheet({
            itemList: items,
            success: result => {
                if (result.tapIndex < list.length) {
                    this.confirmRestoreLocal(list[result.tapIndex]);
                } else if (cloud) {
                    this.doCloudRestore();
                }
            },
        });
    },

    confirmRestoreLocal(snapshot) {
        wx.showModal({
            title: '恢复这份快照',
            content: '当前的全部数据（流水、预算、周期、目标、分类）会被快照内容覆盖。确定继续吗？',
            confirmText: '恢复',
            confirmColor: '#C96A5B',
            success: result => {
                if (!result.confirm) {
                    return;
                }
                const restored = backup.restoreLocal(snapshot.index);
                if (restored.error) {
                    wx.showToast({ title: restored.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已恢复 ' + restored.data.count + ' 条', icon: 'success', duration: 1200 });
                this.loadData();
            },
        });
    },

    doCloudRestore() {
        wx.showLoading({ title: '正在下载', mask: true });
        backup.pullCloud().then(result => {
            wx.hideLoading();
            if (result.error) {
                wx.showToast({ title: result.error.message, icon: 'none', duration: 1800 });
                return;
            }
            wx.showToast({ title: '已从云端恢复', icon: 'success', duration: 1200 });
            this.loadData();
        });
    },

    clearAll() {
        wx.showModal({
            title: '清除全部流水',
            content: '所有记账记录将被删除且不可恢复，分类配置会保留。确定继续吗？',
            confirmText: '清除',
            confirmColor: '#C96A5B',
            success: result => {
                if (!result.confirm) {
                    return;
                }
                recordStore.clearAll().then(cleared => {
                    if (cleared.error) {
                        wx.showToast({ title: cleared.error.message, icon: 'none' });
                        return;
                    }
                    wx.showToast({ title: '已清除', icon: 'success', duration: 800 });
                    this.loadData();
                });
            },
        });
    },
});
