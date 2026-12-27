// 账户余额设置：专门的金额录入页。
// 2026-11-26 起替代「我的」页的 wx.showModal({editable:true}) 原生弹窗：
// 4 个账户一屏可见、逐项输入、统一保存；留空不改动，负数用 ± 按钮切换。
// 余额 = 基准 + createdAt > at 的流水净变动，读写统一走 utils/account-baseline.js。
//
// 22:30「无法修改」修复：输入时绝不能全量 setData({ rows }) 替换 wx:for 数组。
// 之前每敲一个字符都重建 4 行对象，WebView / Skyline 下 input 是原生组件，
// 列表重绘会收起键盘、把正在输入的值冲掉，表现为「输不进去 / 改不了」。
// 现在：
//   · patchRow 用精确路径 rows[i].xxx 局部更新，节点复用、value 不回退；
//   · this._inputs 另存一份兜底，bindblur / bindconfirm 再兜一次；
//   · loadRows 的异步回调不得覆盖已有输入（真机 recordStore.list 可能晚返回）。
// 这与 pages/budget/budget.js 的分类额度输入一致（那里 bindinput 只清 error、
// 值在 bindblur 读），是本项目已验证可正常输入的范式。
const recordStore = require('../../utils/record-store');
const ledger = require('../../utils/ledger');
const accountBaseline = require('../../utils/account-baseline');
const share = require('../../utils/share');

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        rows: [],
    },

    onLoad(options) {
        share.enableShareMenu();
        // 从「我的」页点某个账户进来时高亮并直接聚焦那一行
        this.focusId = String((options && options.id) || '');
        // 输入值缓存：不依赖 setData 回写，原生 input 被打断时仍留得住值
        this._inputs = {};
        // 标记「有未保存输入」，阻止异步 loadRows 覆盖
        this._dirty = false;
        this._loadGen = 0;
    },

    onShow() {
        this.setData({ theme: getApp().currentTheme() });
        this.loadRows();
    },

    loadRows() {
        if (this._dirty) {
            return;
        }
        const gen = (this._loadGen = (this._loadGen || 0) + 1);
        const baselines = accountBaseline.readBaselines();
        recordStore.list({}).then(result => {
            // 真机上 list 可能晚于首次输入返回；此时不能把用户已输的值冲掉
            if (this._dirty || gen !== this._loadGen) {
                return;
            }
            const rows = ledger.accountBalances(
                result.error ? [] : (result.data || []), baselines);
            this._inputs = {};
            this.setData({
                rows: rows.map(row => ({
                    id: row.id,
                    name: row.name,
                    badge: row.badge,
                    tone: row.tone,
                    toneBg: row.toneBg,
                    balanceText: row.balanceText,
                    hasBaseline: row.hasBaseline,
                    deltaText: row.deltaText,
                    deltaUp: row.deltaUp,
                    deltaDown: row.deltaDown,
                    input: '',
                    negative: false,
                    error: '',
                    focus: row.id === this.focusId,
                })),
            });
        });
    },

    /* 局部更新一行：用精确路径 rows[i].xxx，绝不整体替换 rows 数组。
     * 全量替换会让 wx:for 重绘，input 是原生组件，重绘会收起键盘 / 回退 value。 */
    patchRow(id, patch) {
        const rows = this.data.rows || [];
        let idx = -1;
        for (let i = 0; i < rows.length; i += 1) {
            if (rows[i].id === id) {
                idx = i;
                break;
            }
        }
        if (idx < 0) {
            return;
        }
        const dataPatch = {};
        Object.keys(patch).forEach(key => {
            dataPatch['rows[' + idx + '].' + key] = patch[key];
        });
        this.setData(dataPatch);
    },

    handleInput(event) {
        const id = String(event.currentTarget.dataset.id || '');
        const value = String((event.detail && event.detail.value) || '');
        (this._inputs = this._inputs || {})[id] = value;
        if (value !== '') {
            this._dirty = true;
        }
        this.patchRow(id, { input: value, error: '' });
    },

    /* 某些机型 bindinput 会漏事件；失焦 / 完成键再兜一次，只写缓存不 setData */
    handleBlur(event) {
        const id = String(event.currentTarget.dataset.id || '');
        if (event.detail && event.detail.value !== undefined) {
            const value = String(event.detail.value);
            (this._inputs = this._inputs || {})[id] = value;
            if (value !== '') {
                this._dirty = true;
            }
        }
    },

    // 数字键盘敲不出负号，用 ± 按钮切换（信用卡 / 透支余额）
    handleSignTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        const row = (this.data.rows || []).filter(item => item.id === id)[0];
        if (row) {
            this.patchRow(id, { negative: !row.negative });
        }
    },

    handleClearTap(event) {
        const id = String(event.currentTarget.dataset.id || '');
        (this._inputs = this._inputs || {})[id] = '';
        this.patchRow(id, { input: '', error: '' });
    },

    handleSave() {
        const inputs = this._inputs || {};
        const updates = (this.data.rows || []).map(row => ({
            id: row.id,
            // 缓存优先，data 里的值兜底（bindinput / bindblur 至少有一个会写）
            text: Object.prototype.hasOwnProperty.call(inputs, row.id)
                ? inputs[row.id] : row.input,
            negative: row.negative,
        }));
        const result = accountBaseline.saveBaselines(updates);
        if (!result.ok) {
            result.invalid.forEach(id => {
                this.patchRow(id, { error: '金额格式不对' });
            });
            wx.showToast({ title: '金额格式不对', icon: 'none' });
            return;
        }
        if (result.saved === 0) {
            wx.showToast({ title: '没有需要保存的修改', icon: 'none' });
            return;
        }
        this._dirty = false;
        this._inputs = {};
        wx.showToast({ title: '已保存', icon: 'success', duration: 800 });
        // 立即返回「我的」页，其 onShow 重读流水与基准，余额立刻等于刚输的值。
        // 不再延迟 500ms：延迟会让人以为「点了保存没反应 / 还是改不了」。
        // 万一页面栈只有一层（扫码 / 单页模式直接进来），fail 时就地刷新。
        wx.navigateBack({
            delta: 1,
            fail: () => { this.loadRows(); },
        });
    },
});
