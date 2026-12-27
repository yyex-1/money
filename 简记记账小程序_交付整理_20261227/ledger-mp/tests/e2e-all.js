// 简记 · 全功能端到端自测
// 运行：node tests/e2e-all.js
// 做的事：用内存 Map 模拟 wx，写入 50 条测试数据（含 8 个目标），然后逐个页面调用真实的
// onLoad / onShow 与事件方法（点周、切月、点格子、存草稿、记一笔、立目标、改预算、删模板、
// 隐藏分类、搜索、年度对比、导出），确认「有数据之后每个功能都点得动、算得对」。

const path = require('path');

const root = path.resolve(__dirname, '..');

const store = new Map();
const calls = { toast: [], nav: [], modal: [], sheet: [], clipboard: '' };

// 统计页 3D 球 canvas mock：记录斑块填充与钉线
const donutCalls = { rects: [], fills: [], strokes: [], gradients: 0, moveTo: 0, lineTo: 0, clips: 0 };
const donutCtx = {
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    scale() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    arc() {},
    save() {},
    restore() {},
    clip() {
        donutCalls.clips += 1;
    },
    moveTo() {
        donutCalls.moveTo += 1;
    },
    lineTo() {
        donutCalls.lineTo += 1;
    },
    stroke() {
        donutCalls.strokes.push(this.lineWidth);
    },
    fill() {
        donutCalls.fills.push(this.fillStyle);
    },
    fillRect(x, y, w, h) {
        donutCalls.rects.push({ x, y, w, h, color: this.fillStyle });
    },
    createRadialGradient() {
        donutCalls.gradients += 1;
        return { addColorStop() {} };
    },
    createLinearGradient() {
        donutCalls.gradients += 1;
        return { addColorStop() {} };
    },
};
const donutNode = {
    width: 0,
    height: 0,
    getContext: () => donutCtx,
};

global.wx = {
    getStorageSync: key => (store.has(key) ? store.get(key) : ''),
    setStorageSync: (key, value) => { store.set(key, value); },
    removeStorageSync: key => { store.delete(key); },
    showToast: options => { calls.toast.push(options.title); },
    hideToast: () => {},
    showLoading: () => {},
    hideLoading: () => {},
    showModal: options => {
        calls.modal.push(options.title);
        if (options.success) {
            options.success({ confirm: true, cancel: false });
        }
    },
    showActionSheet: options => {
        calls.sheet.push((options.itemList || []).join(' / '));
        if (options.success) {
            options.success({ tapIndex: 0 });
        }
    },
    navigateTo: options => { calls.nav.push(options.url); },
    navigateBack: () => { calls.nav.push('back'); },
    vibrateShort: () => {},
    hideKeyboard: () => {},
    getAppBaseInfo: () => ({ theme: 'light' }),
    getSystemInfoSync: () => ({ platform: 'devtools', windowWidth: 375, windowHeight: 812, pixelRatio: 2 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getFileSystemManager: () => ({
        writeFileSync: () => {},
        readFile: options => { if (options.success) options.success({ data: '' }); },
    }),
    env: { USER_DATA_PATH: '/tmp' },
    shareFileMessage: options => { if (options.fail) options.fail({}); },
    setClipboardData: options => {
        calls.clipboard = options.data;
        if (options.success) options.success({});
    },
    getClipboardData: options => { if (options.success) options.success({ data: '' }); },
    chooseMessageFile: options => { if (options.fail) options.fail({}); },
    createSelectorQuery: () => {
        const query = {
            in() { return query; },
            select() { return query; },
            fields() { return query; },
            exec(callback) { callback([{ node: donutNode, width: 375, height: 310, left: 0, top: 0 }]); },
        };
        return query;
    },
};

global.getApp = () => ({ currentTheme: () => 'light', globalData: { theme: 'light' } });
global.getCurrentPages = () => [];

const format = require(path.join(root, 'utils/format'));
const recordStore = require(path.join(root, 'utils/record-store'));
const categoryStore = require(path.join(root, 'utils/category-store'));
const budgetStore = require(path.join(root, 'utils/budget-store'));
const goalStore = require(path.join(root, 'utils/goal-store'));
const recurringStore = require(path.join(root, 'utils/recurring-store'));
const demoData = require(path.join(root, 'utils/demo-data'));

const lines = [];
let passed = 0;
let failed = 0;

function section(title) {
    lines.push('\n【' + title + '】');
}

function ok(name, condition, detail) {
    if (condition) {
        passed += 1;
        lines.push('  ✓ ' + name);
        return;
    }
    failed += 1;
    lines.push('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail));
}

function check(name, actual, expected) {
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    ok(name, same, same ? undefined : '实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected));
}

// 本地存储是同步的，但页面里全是 Promise 链，等几轮微任务再断言
function flush(rounds) {
    const count = rounds || 4;
    let chain = Promise.resolve();
    for (let i = 0; i < count; i += 1) {
        chain = chain.then(() => new Promise(resolve => setTimeout(resolve, 0)));
    }
    return chain;
}

// 把 setData 的路径写法（'collapsed.2026-11-01'、'rows[0].error'）落到对象上
function setPath(target, key, value) {
    const tokens = String(key).replace(/\[(\d+)\]/g, '.$1').split('.');
    let cursor = target;
    for (let i = 0; i < tokens.length - 1; i += 1) {
        const token = tokens[i];
        if (cursor[token] === undefined || cursor[token] === null) {
            cursor[token] = /^\d+$/.test(tokens[i + 1]) ? [] : {};
        }
        cursor = cursor[token];
    }
    cursor[tokens[tokens.length - 1]] = value;
}

// 取页面配置并造一个「像页面实例」的对象：data 深拷贝 + setData 补丁
function makePage(relative) {
    let config = null;
    global.Page = cfg => { config = cfg; };
    const file = path.join(root, relative);
    delete require.cache[require.resolve(file)];
    require(file);

    const page = Object.create(config);
    page.data = JSON.parse(JSON.stringify(config.data || {}));
    page.setData = (patch, callback) => {
        Object.keys(patch).forEach(key => setPath(page.data, key, patch[key]));
        if (callback) {
            callback();
        }
    };
    page.getTabBar = () => null;
    return page;
}

function reseed() {
    return Promise.resolve(demoData.seed('fifty')).then(() => flush(2));
}

async function main() {
    const today = format.currentDate();
    const month = format.currentMonth();
    const lastMonth = format.shiftMonth(month, -1);
    const year = Number(month.slice(0, 4));

    /* ---------- 0. 写入测试数据 ---------- */
    section('测试数据写入');
    await reseed();
    const seeded = {
        records: (await recordStore.list({})).data,
        goals: (await goalStore.list()).data,
        budget: (await budgetStore.get()).data,
        recurring: (await recurringStore.list()).data,
    };
    check('流水 50 笔', seeded.records.length, 50);
    check('目标 8 个', seeded.goals.length, 8);
    check('预算总额', seeded.budget.total, 1200000);
    check('周期模板 3 个', seeded.recurring.length, 3);
    const states = goalStore.decorate(seeded.goals, seeded.records, today).map(row => row.stateText);
    ok('目标覆盖全部状态', ['已达成', '进行中', '已超支', '未达成', '已守住', '未开始'].every(text => states.indexOf(text) !== -1), states.join('/'));

    /* ---------- 1. 明细（首页） ---------- */
    section('明细页');
    const home = makePage('pages/home/home.js');
    home.onLoad({});
    home.onShow();
    await flush();
    check('进入即就绪', home.data.viewState, 'ready');
    check('本月支出与数据一致', home.data.summary.expenseText, '13,823.51');
    check('本月 26 笔', home.data.summary.countText, '26');
    ok('按周分组出来了', home.data.weeks.length >= 3, home.data.weeks.length);
    ok('所有周默认收起', home.data.weeks.every(week => home.data.collapsedWeeks[week.key] === true));
    ok('所有天默认收起', Object.keys(home.data.collapsed).every(key => home.data.collapsed[key] === true));
    check('目标最多 3 条上墙', home.data.goalRows.length, 3);
    ok('目标默认收起', home.data.goalsFolded === true);
    home.handleToggleGoals();
    ok('点头部展开目标列表', home.data.goalsFolded === false);
    home.handleToggleGoals();
    ok('再点收起', home.data.goalsFolded === true);
    ok('预算进度算好了', home.data.budget.hasBudget === true && home.data.budget.percentText !== '', home.data.budget.percentText);
    ok('问候语不是空文案', typeof home.data.greeting === 'string' && home.data.greeting.length > 0, home.data.greeting);

    const weekKey = home.data.weeks[0].key;
    home.handleToggleWeek({ currentTarget: { dataset: { week: weekKey } } });
    check('点周标题展开该周', home.data.collapsedWeeks[weekKey], false);
    const dayDate = home.data.weeks[0].days[0].date;
    home.handleToggleDay({ currentTarget: { dataset: { date: dayDate } } });
    check('点日期展开当天明细', home.data.collapsed[dayDate], false);

    home.handlePrevMonth();
    await flush();
    check('切到上个月', home.data.month, lastMonth);
    check('上月支出跟着换', home.data.summary.expenseText, '4,402.00');
    const monthBeforeIllegal = home.data.month;
    home.handlePickMonth({ detail: { value: '9999-13' } });
    check('非法月份被拦住', home.data.month, monthBeforeIllegal);
    home.handleBackToday();
    await flush();
    check('「本月」回到当前月', home.data.month, month);
    home.handleJumpPrevYear();
    await flush();
    check('长按箭头跳 12 个月', home.data.month, format.shiftMonth(month, -12));
    home.handleBackToday();
    await flush();

    home.handleOpenCalendar();
    home.handleOpenBudget();
    home.handleOpenSearch();
    ok('日历 / 预算 / 搜索入口都能跳', ['/pages/calendar', '/pages/budget', '/pages/search'].every(prefix => calls.nav.some(url => url.indexOf(prefix) === 0)), calls.nav.join(','));

    const firstId = home.data.groups[0].items[0].id;
    home.handleLongPress({ currentTarget: { dataset: { id: firstId } } });
    ok('长按弹出「编辑 / 再来一笔 / 删除」', calls.sheet.some(text => text.indexOf('编辑这一笔') !== -1), calls.sheet.join('|'));
    home.handleSwipeDelete({ currentTarget: { dataset: { id: firstId } } });
    await flush();
    check('左滑删除生效', (await recordStore.list({})).data.length, 49);

    /* ---------- 2. 统计 ---------- */
    await reseed();
    section('统计页');
    const stats = makePage('pages/stats/stats.js');
    stats.__testHarness = true;   // 自转帧序列是动画，e2e 只验业务与绘制调用数
    stats.onLoad({});
    stats.paintMode = 'batch';   // e2e 锁 batch：聚焦业务断言，绘制策略在 page-flow 单测覆盖
    stats.onShow();
    await flush();
    check('统计本月支出', stats.data.summary.expenseText, '13,823.51');
    // 类别色会出现两次（斑块 + 球上锚点色心），按去重数比较
    const hexFills = () => new Set(donutCalls.fills.filter(color => /^#[0-9A-Fa-f]{6}$/.test(String(color)))).size;
    // 初始姿态下部分类别在球背面（转动后进入视野），按可见类数断言
    const visibleCats = stats.sphere.byCat.reduce((sum, cells, ci) => {
        let front = 0;
        cells.forEach(base => {
            const row = Math.floor(base / stats.sphere.colsPlus1);
            const col = base % stats.sphere.colsPlus1;
            const sinPsi = -1 + (2 * row + 1) / stats.sphere.rows;
            const cosPsi = Math.sqrt(Math.max(0, 1 - sinPsi * sinPsi));
            const phi = ((col + 0.5) / stats.sphere.cols) * Math.PI * 2;
            const x = cosPsi * Math.sin(phi);
            const y = sinPsi;
            const z = cosPsi * Math.cos(phi);
            const m = stats.ball.m;
            if (m[6] * x + m[7] * y + m[8] * z > 0) {
                front += 1;
            }
        });
        return sum + (front > 0 ? 1 : 0);
    }, 0);
    ok('3D 球画了可见类别的不规则斑块（' + visibleCats + ' 片可见）', hexFills() === visibleCats, donutCalls.fills.length);
    ok('球面叠了明暗 + 高光两层光照，最大占比块另有一层玻璃扫光', donutCalls.gradients === 3, donutCalls.gradients);
    ok('光照层用圆形 clip 裁剪、合成模式全程 source-over（Skyline 兼容）',
        donutCalls.clips >= 1 && donutCtx.globalCompositeOperation === 'source-over',
        'clip ' + donutCalls.clips + ' / op ' + donutCtx.globalCompositeOperation);
    ok('斑块同色细描边 ×可见类数 + 三条 1px 细线（类间缝 + 玻璃棱边 + 球外引线）',
        donutCalls.strokes.filter(width => Math.abs(width - 0.5) < 0.01).length === visibleCats
        && donutCalls.strokes.filter(width => width === 1).length === 3,
        JSON.stringify(donutCalls.strokes));
    ok('球面画了大量格子多边形', donutCalls.moveTo >= 300 && donutCalls.lineTo >= 900,
        donutCalls.moveTo + '/' + donutCalls.lineTo);
    ok('斑块面积正比占比（格数 ±1.5）',
        stats.sphere.byCat.every((cells, ci) => Math.abs(cells.length - (stats.data.structure[ci].percent / 100) * stats.sphere.count) <= 1.5),
        JSON.stringify(stats.sphere.byCat.map(cells => Math.round(cells.length / stats.sphere.count * 1000) / 10)));
    ok('斑块形状确定性（同输入同形状）', (() => {
        const snap = JSON.stringify(stats.sphere.byCat.map(cells => cells.slice(0, 8)));
        return JSON.stringify(stats.buildSphere(stats.data.structure).byCat.map(cells => cells.slice(0, 8))) === snap;
    })());
    ok('球体标签外置', stats.data.donutLabels.length >= 3, stats.data.donutLabels.length);
    ok('标签左右分列、同列不重叠、不越界', (() => {
        const ls = stats.data.donutLabels;
        const tops = [true, false].map(side => ls.filter(item => item.right === side).map(item => item.top).sort((a, b) => a - b));
        return ls.every(item => typeof item.reverse === 'boolean' && item.top >= 0 && item.top <= 584)
            && tops.every(list => list.every((t, i) => i === 0 || t - list[i - 1] >= 43));
    })());
    ok('分类明细有行', stats.data.rankRows.length >= 3, stats.data.rankRows.length);
    check('明细默认只露前 3 类', stats.data.rankExpanded, false);
    stats.handleToggleRank();
    check('点「展开全部」', stats.data.rankExpanded, true);
    check('近 6 个月趋势', stats.data.trend.length, 6);
    ok('洞察句至少一条', stats.data.report.insights.length >= 1);
    ok('统计页不再渲染目标模块', stats.data.goalRows === undefined, typeof stats.data.goalRows);

    // 灰阶两族共用，不能跨球去重——只统计切换后新增的 hex 填充（斑块+锚点）
    const incomeFillsAt = donutCalls.fills.length;
    stats.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await flush();
    check('切到收入构成', stats.data.type, 'income');
    const incomeHexes = new Set(donutCalls.fills.slice(incomeFillsAt)
        .filter(color => /^#[0-9A-Fa-f]{6}$/.test(String(color))));
    ok('切收入构成触发球体重画（含收入主色）',
        incomeHexes.has('#1E6E54') && incomeHexes.size >= 3, incomeHexes.size);
    stats.handleSegTap({ currentTarget: { dataset: { index: 0 } } });
    check('切回支出构成', stats.data.type, 'expense');

    stats.handlePrevMonth();
    await flush();
    check('统计切月', stats.data.month, lastMonth);
    check('上月支出正确', stats.data.summary.expenseText, '4,402.00');
    stats.handleBackToday();
    await flush();
    check('统计回本月', stats.data.month, month);

    /* ---------- 3. 日历 ---------- */
    section('日历页');
    const calendar = makePage('pages/calendar/calendar.js');
    calendar.onLoad({});
    calendar.onShow();
    await flush();
    ok('月历格子铺满', calendar.data.cells.length >= 28, calendar.data.cells.length);
    const todayCell = calendar.data.cells.filter(cell => cell.date === today)[0];
    ok('今天有支出着色', !!todayCell && todayCell.level > 0, todayCell && todayCell.level);
    ok('目标日在格子上标了点', calendar.data.cells.some(cell => cell.goal === true));
    check('今天 3 笔明细', calendar.data.dayItems.length, 3);
    check('本月相关目标 5 个', calendar.data.goalRows.length, 5);
    calendar.handlePickDay({ currentTarget: { dataset: { date: month + '-01' } } });
    ok('月初能看到目标开始事件', calendar.data.dayEvents.length >= 3, calendar.data.dayEvents.length);
    calendar.handlePickDay({ currentTarget: { dataset: { date: today } } });
    ok('点回今天明细还在', calendar.data.dayItems.length === 3);

    const dropGoalId = calendar.data.goalRows[0].id;
    calendar.handleDeleteGoal({ currentTarget: { dataset: { id: dropGoalId } } });
    await flush();
    check('日历里便捷删除目标', (await goalStore.list()).data.length, 7);

    /* ---------- 4. 记一笔 + 草稿 ---------- */
    await reseed();
    section('记一笔 / 草稿');
    const add = makePage('pages/add/add.js');
    add.onLoad({});
    add.onShow();
    await flush();
    check('金额初始为 0', add.data.amountText, '0');
    ok('分类已载入', add.data.categories.length > 0, add.data.categories.length);
    ok('目标提示有一句', add.data.goalLine !== '', add.data.goalLine);
    ['1', '2', '.', '5'].forEach(key => add.handleKey({ currentTarget: { dataset: { key } } }));
    check('键盘输入金额', add.data.amountText, '12.5');
    add.handleNoteInput({ detail: { value: '测到一半先存着' } });
    add.handleSaveDraft();
    check('存草稿打上标记', add.data.hasDraft, true);
    ok('草稿写进本机', !!wx.getStorageSync('ledger:draft:v1'));

    const addAgain = makePage('pages/add/add.js');
    addAgain.onLoad({});
    addAgain.onShow();
    await flush();
    check('重进自动恢复金额', addAgain.data.amountText, '12.50');
    check('显示恢复提示', addAgain.data.draftRestored, true);
    check('备注也恢复', addAgain.data.note, '测到一半先存着');
    addAgain.handleClearDraft();
    check('清除草稿', addAgain.data.hasDraft, false);
    ok('草稿已从本机删掉', !wx.getStorageSync('ledger:draft:v1'));

    addAgain.handleSmartInput({ detail: { value: '午饭 25' } });
    addAgain.handleSmartParse();
    await flush();
    check('一句话识别出金额', format.toCents(addAgain.data.amountText), 2500);
    ok('一句话识别出分类', addAgain.data.categoryId === 'exp_food', addAgain.data.categoryId);

    addAgain.handleKey({ currentTarget: { dataset: { key: 'clear' } } });
    ['3', '8'].forEach(key => addAgain.handleKey({ currentTarget: { dataset: { key } } }));
    addAgain.handleSave();
    await flush(6);
    check('记一笔落库', (await recordStore.list({})).data.length, 51);
    ok('保存成功后草稿被清掉', !wx.getStorageSync('ledger:draft:v1'));

    /* ---------- 5. 我的 ---------- */
    section('我的页');
    const mine = makePage('pages/mine/mine.js');
    mine.onShow();
    await flush(6);
    check('我的页就绪', mine.data.viewState, 'ready');
    check('累计 51 笔', mine.data.stats.countText, '51');
    ok('菜单里有记账目标入口', mine.data.menuGroups[0].items.some(item => item.key === 'goal'));
    ok('目标菜单显示数量', /已设 8 个/.test(mine.data.menuGroups[0].items[1].desc), mine.data.menuGroups[0].items[1].desc);
    ok('测试数据分组已移除、我的页菜单只剩两组',
        !mine.data.menuGroups.some(group => group.key === 'group-demo') && mine.data.menuGroups.length === 2);
    ok('预算菜单显示金额', mine.data.menuGroups[0].items[0].desc.indexOf('12,000') !== -1, mine.data.menuGroups[0].items[0].desc);
    mine.handleMenuTap({ currentTarget: { dataset: { key: 'goal' } } });
    ok('点记账目标能跳转', calls.nav.some(url => url.indexOf('/pages/goal/goal') !== -1));

    mine.handleExport();
    await flush(8);
    ok('导出本月拿到 CSV 内容', /日期,类型,分类/.test(calls.clipboard), calls.clipboard.slice(0, 20));
    ok('本月导出行数 = 27 笔 + 表头', calls.clipboard.split('\r\n').length === 28, calls.clipboard.split('\r\n').length);
    mine.doExport(2);
    await flush(8);
    ok('导出全部 51 笔', calls.clipboard.split('\r\n').length === 52, calls.clipboard.split('\r\n').length);

    /* ---------- 6. 目标页 ---------- */
    section('目标页');
    const goal = makePage('pages/goal/goal.js');
    goal.onLoad();
    goal.onShow();
    await flush();
    check('目标列表 8 条', goal.data.rows.length, 8);
    check('默认起始日是今天', goal.data.form.startDate, today);
    const openRow = goal.data.rows.filter(row => row.stateText === '进行中')[0];
    ok('进行中的目标排前面', !!openRow && goal.data.rows[0].stateText === '进行中', goal.data.rows[0].stateText);

    goal.handleTitleInput({ detail: { value: '端到端测试目标' } });
    goal.handleKindTap({ currentTarget: { dataset: { key: 'spend' } } });
    goal.handleAmountInput({ detail: { value: '500' } });
    goal.handleStartChange({ detail: { value: today } });
    goal.handleEndChange({ detail: { value: format.shiftMonth(month, 1) + '-28' } });
    goal.handleCreate();
    await flush(6);
    check('新目标写入列表', goal.data.rows.length, 9);
    const createdGoal = (await goalStore.list()).data.filter(item => item.title === '端到端测试目标')[0];
    ok('起止日期存对了', !!createdGoal && createdGoal.startDate === today && createdGoal.endDate === format.shiftMonth(month, 1) + '-28');
    goal.handleRemoveGoal({ currentTarget: { dataset: { id: createdGoal.id } } });
    await flush();
    check('删除目标', goal.data.rows.length, 8);

    /* ---------- 7. 预算 ---------- */
    section('预算页');
    const budget = makePage('pages/budget/budget.js');
    budget.onLoad();
    budget.onShow();
    await flush();
    check('总额已带入', budget.data.totalInput, '12000');
    ok('分类额度行铺开了', budget.data.rows.length >= 10, budget.data.rows.length);
    ok('总预算超支级别', budget.data.progress.levelClass === 'lv-over', budget.data.progress.levelClass);
    budget.handleTotalBlur({ detail: { value: '15000' } });
    await flush();
    check('改总预算生效', budget.data.totalInput, '15000');
    const foodIndex = budget.data.rows.map(row => row.id).indexOf('exp_food');
    budget.handleLimitBlur({ detail: { value: '800' }, currentTarget: { dataset: { index: foodIndex, id: 'exp_food' } } });
    await flush();
    check('改分类额度落库', (await budgetStore.get()).data.categoryLimits.exp_food, 80000);
    budget.handleOpenClear();
    await flush();
    check('清除预算', (await budgetStore.get()).data.total, 0);

    /* ---------- 8. 周期记账 ---------- */
    await reseed();
    section('周期记账');
    const recurring = makePage('pages/recurring/recurring.js');
    recurring.onLoad();
    recurring.onShow();
    await flush();
    check('模板 3 条', recurring.data.rows.length, 3);
    const templateId = recurring.data.rows[0].id;
    recurring.handleToggle({ currentTarget: { dataset: { id: templateId } } });
    await flush();
    check('启停开关生效', (await recurringStore.list()).data.filter(item => item.id === templateId)[0].enabled, false);
    recurring.handleRowTap({ currentTarget: { dataset: { id: templateId } } });
    await flush();
    check('长按删模板', recurring.data.rows.length, 2);
    check('删模板不动历史流水', (await recordStore.list({})).data.length, 50);

    /* ---------- 9. 分类管理 ---------- */
    section('分类管理');
    const category = makePage('pages/category/category.js');
    category.onLoad({ type: 'expense' });
    category.onShow();
    await flush();
    const baseRows = category.data.list.length;
    ok('支出分类 11 个（含自定义宠物）', baseRows === 11 && category.data.list.some(row => row.id === 'demo_pet'), baseRows);
    category.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await flush();
    check('切到收入分类', category.data.list.length, 5);
    category.handleSegTap({ currentTarget: { dataset: { index: 0 } } });
    await flush();

    category.handleOpenSheet();
    category.handleNameInput({ detail: { value: '端到端分类' } });
    category.handlePickIcon({ currentTarget: { dataset: { icon: '🧪' } } });
    category.handleSaveCategory();
    await flush();
    check('新增分类', category.data.list.length, baseRows + 1);
    const newCategory = category.data.list.filter(row => row.name === '端到端分类')[0];
    ok('新分类标成自定义', !!newCategory && newCategory.builtin === false);
    category.handleToggleHidden({ currentTarget: { dataset: { id: newCategory.id, hidden: false } } });
    await flush();
    check('隐藏分类', category.data.list.filter(row => row.id === newCategory.id)[0].hidden, true);
    category.handleRemove({ currentTarget: { dataset: { id: newCategory.id, name: '端到端分类' } } });
    await flush();
    check('删除分类', category.data.list.length, baseRows);

    /* ---------- 10. 搜索 ---------- */
    section('搜索页');
    const search = makePage('pages/search/search.js');
    search.onLoad();
    search.onShow();
    await flush();
    check('未输入时是空态', search.data.viewState, 'idle');
    search.handleInput({ detail: { value: '午饭' } });
    await flush();
    ok('搜到备注含「午饭」的记录', Number(search.data.countText) >= 1, search.data.countText);
    search.handleScopeTap({ currentTarget: { dataset: { index: 1 } } });
    check('切到本月范围', search.data.scopeIndex, 1);
    search.handleClear();
    check('清空回到空态', search.data.viewState, 'idle');
    search.handleInput({ detail: { value: '这个关键词一定没有' } });
    await flush();
    check('搜不到时是空结果态', search.data.viewState, 'empty');

    /* ---------- 11. 年度对比 ---------- */
    section('年度对比页');
    const yearPage = makePage('pages/year/year.js');
    yearPage.onLoad();
    yearPage.onShow();
    await flush();
    check('年度页就绪', yearPage.data.viewState, 'ready');
    check('12 个月柱', yearPage.data.months.length, 12);
    ok('有分类对比行', yearPage.data.categoryRows.length > 0, yearPage.data.categoryRows.length);
    ok('今年有数据', yearPage.data.summary.expenseText !== '0.00', yearPage.data.summary.expenseText);
    yearPage.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    check('切到收入对比', yearPage.data.type, 'income');
    yearPage.handleChartTap({ currentTarget: { dataset: { index: 2 } } });
    check('点柱子出金额气泡', yearPage.data.chartActive, 2);
    ok('只有一年时「上一年」不可点', yearPage.data.prevDisabled === true, yearPage.data.prevDisabled);

    /* ---------- 汇总 ---------- */
    lines.push('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
    console.log(lines.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(error => {
    console.error('自测脚本异常：', error);
    process.exit(1);
});
