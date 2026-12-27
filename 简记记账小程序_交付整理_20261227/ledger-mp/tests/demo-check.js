// 简记 · 演示数据全功能自测
// 运行：node tests/demo-check.js
// 做的事：用内存 Map 模拟 wx.storage → 写入演示数据 → 把十个页面依赖的数据层、聚合层、
// 导入导出链路全部跑一遍，确认「有数据之后每个功能都还正常」。

const path = require('path');

const store = new Map();
global.wx = {
    getStorageSync(key) {
        return store.has(key) ? store.get(key) : '';
    },
    setStorageSync(key, value) {
        store.set(key, value);
    },
    removeStorageSync(key) {
        store.delete(key);
    },
};

const root = path.resolve(__dirname, '..');
const format = require(path.join(root, 'utils/format'));
const ledger = require(path.join(root, 'utils/ledger'));
const recordStore = require(path.join(root, 'utils/record-store'));
const categoryStore = require(path.join(root, 'utils/category-store'));
const budgetStore = require(path.join(root, 'utils/budget-store'));
const recurringStore = require(path.join(root, 'utils/recurring-store'));
const goalStore = require(path.join(root, 'utils/goal-store'));
const exportUtil = require(path.join(root, 'utils/export'));
const importCsv = require(path.join(root, 'utils/import-csv'));
const parseEntry = require(path.join(root, 'utils/parse-entry'));
const demoData = require(path.join(root, 'utils/demo-data'));

const lines = [];
let passed = 0;
let failed = 0;

function section(title) {
    lines.push('\n【' + title + '】');
}

function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    tally(ok, name, ok ? '' : '实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected));
}

function ok(name, condition, detail) {
    tally(!!condition, name, condition ? '' : (detail || '条件不成立'));
}

function tally(pass, name, detail) {
    if (pass) {
        passed += 1;
        lines.push('  ✓ ' + name);
    } else {
        failed += 1;
        lines.push('  ✗ ' + name + (detail ? ' → ' + detail : ''));
    }
}

function sum(records, type) {
    return records.reduce((total, item) => (item.type === type ? total + item.amount : total), 0);
}

function centsText(records, type) {
    return format.formatAmount(sum(records, type));
}

async function main() {
    const today = format.currentDate();
    const month = today.slice(0, 7);
    const prevMonth = format.shiftMonth(month, -1);
    const savingMonth = format.shiftMonth(month, -8);
    const bigMonth = format.shiftMonth(month, -5);

    /* ========== 0. 写入 ========== */
    section('写入演示数据');
    const seeded = await demoData.seed();
    ok('seed 无错误', !seeded.error, seeded.error && seeded.error.message);
    ok('写入笔数 > 200', seeded.data.seeded > 200, '实际 ' + seeded.data.seeded);
    ok('周期账自动生成 1 笔', seeded.data.autoCreated === 1, '实际 ' + seeded.data.autoCreated);

    const fullGoals = (await goalStore.list()).data;
    check('写入 4 个目标（完整演示）', fullGoals.length, 4);
    check('目标都带演示前缀', fullGoals.every(item => item.id.indexOf('demo-goal-') === 0), true);

    const all = (await recordStore.list()).data;
    const categories = (await categoryStore.list({ includeHidden: true })).data;
    const categoryMap = ledger.buildCategoryMap(categories);
    const monthRecords = (await recordStore.list({ month })).data;

    /* ========== 1. 数据集完整性 ========== */
    section('数据集完整性');
    check('总笔数 = seed 结果', all.length, seeded.data.total);
    check('覆盖 13 个月', seeded.data.meta.months, 13);
    ok('金额全是正整数（分）', all.every(item => Number.isInteger(item.amount) && item.amount > 0));
    ok('日期格式全部合法', all.every(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date)));
    ok('没有未来日期', all.every(item => item.date <= today));
    ok('分类 id 全部存在', all.every(item => !!categoryMap[item.categoryId]),
        '孤立分类 ' + JSON.stringify([...new Set(all.map(i => i.categoryId))].filter(id => !categoryMap[id])));
    check('覆盖 16 个分类', new Set(all.map(item => item.categoryId)).size, 16);
    ok('支出与收入都有', all.some(i => i.type === 'expense') && all.some(i => i.type === 'income'));
    ok('含 1 分钱记录', all.some(item => item.amount === 1));
    ok('含万元单笔', all.some(item => item.amount >= 1000000), '最大 ' + format.formatAmount(seeded.data.meta.maxAmount));
    ok('含 40 字长备注', all.some(item => item.note.length >= 40));
    ok('含空备注记录', all.some(item => item.note === ''));
    const dayBucket = {};
    all.forEach(item => {
        dayBucket[item.date] = (dayBucket[item.date] || 0) + 1;
    });
    ok('存在同日 3 笔以上', Object.keys(dayBucket).some(date => dayBucket[date] >= 3));
    check('13 个月每月都有账', new Set(all.map(item => item.date.slice(0, 7))).size, 13);
    ok('本月支出已超过预算', sum(monthRecords, 'expense') > 1200000,
        '本月支出 ' + centsText(monthRecords, 'expense'));

    /* ========== 2. 数据层 CRUD ========== */
    section('数据层 CRUD');
    check('list 全量', all.length, seeded.data.total);
    check('list 按日期倒序', all[0].date >= all[all.length - 1].date, true);
    ok('list 按月过滤', monthRecords.every(item => item.date.slice(0, 7) === month));
    const incomeList = (await recordStore.list({ type: 'income' })).data;
    ok('list 按类型过滤', incomeList.every(item => item.type === 'income'));
    const homeList = (await recordStore.list({ categoryId: 'exp_home' })).data;
    ok('list 按分类过滤', homeList.every(item => item.categoryId === 'exp_home'));
    const one = (await recordStore.get(all[0].id)).data;
    check('get 取到同一条', one.id, all[0].id);
    check('get 不存在 → 报错', (await recordStore.get('nope')).error.code, 'NOT_FOUND_OR_FORBIDDEN');
    check('get 空 id → 报错', (await recordStore.get('')).error.code, 'INVALID_ID');

    const created = await recordStore.create({
        type: 'expense', amount: 888, categoryId: 'exp_food', note: '__probe__', date: today,
    });
    ok('create 成功', !created.error);
    check('create 后总数 +1', (await recordStore.list()).data.length, all.length + 1);
    check('create 拒绝 0 金额', (await recordStore.create({
        type: 'expense', amount: 0, categoryId: 'exp_food', note: '', date: today,
    })).error.message, '请输入大于 0 的金额');
    check('create 拒绝坏日期', (await recordStore.create({
        type: 'expense', amount: 100, categoryId: 'exp_food', note: '', date: '2026-13-40',
    })).error.message, '请选择有效日期');

    const updated = await recordStore.update(created.data.id, { amount: 999, note: '__probe2__' });
    check('update 改金额', updated.data.amount, 999);
    check('update 改备注', updated.data.note, '__probe2__');
    check('update 不存在的 id', (await recordStore.update('nope', { amount: 1 })).error.code, 'NOT_FOUND_OR_FORBIDDEN');

    const many = await recordStore.createMany([
        { type: 'expense', amount: 111, categoryId: 'exp_food', note: '__probe_batch__', date: today },
        { type: 'expense', amount: 222, categoryId: 'exp_food', note: '__probe_batch__', date: today },
    ]);
    check('createMany 写入 2 笔', many.data.created, 2);
    check('createMany 后总数 +3', (await recordStore.list()).data.length, all.length + 3);

    const probes = (await recordStore.list()).data.filter(item => item.note.indexOf('__probe') === 0);
    check('找到 3 条探针记录', probes.length, 3);
    for (let i = 0; i < probes.length; i += 1) {
        await recordStore.remove(probes[i].id);
    }
    check('remove 后总数回到原值', (await recordStore.list()).data.length, all.length);
    check('remove 不存在 → 报错', (await recordStore.remove('nope')).error.code, 'NOT_FOUND_OR_FORBIDDEN');
    check('countByCategory 与手算一致', (await recordStore.countByCategory('exp_home')).data, homeList.length);

    /* ========== 3. 汇总与按日分组 ========== */
    section('汇总与按日分组');
    const summary = ledger.monthSummary(monthRecords);
    check('本月支出合计', summary.expenseText, centsText(monthRecords, 'expense'));
    check('本月结余 = 收入 - 支出', summary.balance, summary.income - summary.expense);
    const groups = ledger.groupByDate(monthRecords, categoryMap, {});
    check('分组数 = 不同日期数', groups.length, new Set(monthRecords.map(i => i.date)).size);
    const todayGroup = groups.filter(item => item.date === today)[0];
    ok('今天有独立分组', !!todayGroup);
    ok('今天至少 3 笔', todayGroup && todayGroup.items.length >= 3, todayGroup && todayGroup.items.length);
    ok('组小计含「支出」', todayGroup && todayGroup.summaryText.indexOf('支出') !== -1);
    ok('每条记录带分类名', groups[0].items[0].name !== '' && groups[0].items[0].name !== '未分类');
    const overall = ledger.overallStats(all);
    check('累计笔数', overall.count, all.length);
    check('记账天数', overall.dayCount, new Set(all.map(i => i.date)).size);

    /* ========== 4. 排行与月度报告 ========== */
    section('排行与月度报告');
    const rank = ledger.categoryRank(monthRecords, categoryMap, 'expense');
    check('本月支出第一名是购物', rank.rows[0].id, 'exp_shopping');
    ok('支出分类行数 >= 6', rank.rows.length >= 6, rank.rows.length);
    ok('排行百分比带 %', /%$/.test(rank.rows[0].percentText));
    const incomeRank = ledger.categoryRank(monthRecords, categoryMap, 'income');
    check('本月收入第一名是工资', incomeRank.rows[0].id, 'inc_salary');

    const prevRecords = (await recordStore.list({ month: prevMonth })).data;
    const report = ledger.monthReport(monthRecords, prevRecords, month, categoryMap);
    ok('报告有数据', report.hasData);
    check('报告支出与汇总一致', report.expense, summary.expense);
    ok('日均不是 0', report.avgText !== '0.00');
    ok('日均提示按已过天数', report.avgHint.indexOf('已过') !== -1, report.avgHint);
    ok('活跃天数 > 10', report.activeDays > 10, report.activeDays);
    ok('结构条至少 2 段', report.structure.length >= 2, report.structure.length);
    const widthSum = report.structure.reduce((total, seg) => total + parseFloat(seg.width), 0);
    ok('结构条宽度合计约 100%', Math.abs(widthSum - 100) < 0.6, widthSum);
    check('最大一笔是换手机', report.biggest.amount, 680000);
    check('最大一笔分类', report.biggest.name, '购物');
    ok('结论句 1~3 条', report.insights.length >= 1 && report.insights.length <= 3, report.insights.length);
    ok('有环比结论', report.compare.has, report.compare.text);
    ok('结论句里没有 undefined', report.insights.every(text => text.indexOf('undefined') === -1));

    const historyReport = ledger.monthReport(prevRecords, [], prevMonth, categoryMap);
    ok('历史月按整月算日均', historyReport.avgHint.indexOf('整月') !== -1, historyReport.avgHint);
    const emptyReport = ledger.monthReport([], [], '2020-01', categoryMap);
    ok('空月份 hasData=false', emptyReport.hasData === false);
    ok('空月份不崩（structure 为空）', emptyReport.structure.length === 0);

    /* ========== 5. 趋势与年度对比 ========== */
    section('趋势与年度对比');
    const trend = ledger.monthlyTrend(all, month, 6);
    check('趋势 6 个月', trend.length, 6);
    check('趋势最后一个月是本月', trend[trend.length - 1].month, month);
    ok('趋势每月都有金额文案', trend.every(item => typeof item.amountText === 'string' && item.amountText !== ''));
    ok('趋势柱高有区分', new Set(trend.map(item => item.barHeight)).size > 1);
    const years = ledger.availableYears(all);
    ok('年份含去年与今年', years.indexOf(Number(month.slice(0, 4))) !== -1
        && years.indexOf(Number(month.slice(0, 4)) - 1) !== -1, JSON.stringify(years));
    const yearCmp = ledger.yearCompare(all, month.slice(0, 4), String(Number(month.slice(0, 4)) - 1));
    ok('年度对比两年都有支出', yearCmp.current.expense > 0 && yearCmp.previous.expense > 0,
        JSON.stringify([yearCmp.current.expense, yearCmp.previous.expense]));
    ok('年度对比给出同比文案', typeof yearCmp.expenseDelta.text === 'string' && yearCmp.expenseDelta.text !== '—',
        yearCmp.expenseDelta.text);
    const monthCmp = ledger.monthlyCompare(all, month.slice(0, 4), String(Number(month.slice(0, 4)) - 1), 'expense');
    check('逐月对比 12 条', monthCmp.length, 12);
    ok('逐月对比有柱高', monthCmp.some(row => row.currentHeight > 0 && row.prevHeight > 0));
    const catCmp = ledger.categoryYearCompare(all, categoryMap, 'expense', month.slice(0, 4), String(Number(month.slice(0, 4)) - 1));
    ok('分类年度对比有行', catCmp.rows.length > 0);
    const yearList = ledger.yearSummaryList(all);
    check('年度汇总 2 年', yearList.length, 2);
    const savingExpense = sum(all.filter(item => item.date.slice(0, 7) === savingMonth), 'expense');
    const normalExpense = sum(all.filter(item => item.date.slice(0, 7) === format.shiftMonth(savingMonth, 1)), 'expense');
    ok('省钱月确实更低', savingExpense < normalExpense,
        '省钱月 ' + format.formatAmount(savingExpense) + ' vs 次月 ' + format.formatAmount(normalExpense));

    /* ========== 6. 日历 ========== */
    section('日历');
    const cal = ledger.calendarMonth(all, month);
    check('格子数 = 行数 × 7', cal.cells.length, cal.rows * 7);
    ok('行数 5 或 6', cal.rows === 5 || cal.rows === 6, cal.rows);
    const yearNum = Number(month.slice(0, 4));
    const monthNum = Number(month.slice(5, 7));
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
    check('当月格子数 = 当月天数', cal.cells.filter(cell => cell.inMonth).length, daysInMonth);
    ok('今天被标记', cal.cells.some(cell => cell.today));
    check('日历活跃天数与报告一致', cal.summary.activeDays, report.activeDays);
    const bigCal = ledger.calendarMonth(all, bigMonth);
    ok('大额月出现最深色块', bigCal.cells.some(cell => cell.level === 4));
    ok('大额月出现「万」单位', bigCal.cells.some(cell => cell.amountText.indexOf('万') !== -1),
        JSON.stringify(bigCal.cells.filter(c => c.amountText).map(c => c.amountText).slice(0, 8)));
    ok('日历汇总有日均', cal.summary.avgText !== '0.00');

    /* ========== 7. 预算 ========== */
    section('预算');
    const budget = (await budgetStore.get()).data;
    check('预算总额已写入', budget.total, 1200000);
    check('分类额度 5 项', Object.keys(budget.categoryLimits).length, 5);
    const progress = ledger.budgetProgress(sum(monthRecords, 'expense'), budget.total);
    ok('总预算判定为超支', progress.level === 'over', progress.level);
    ok('超支时 remainNegative', progress.remainNegative === true);
    ok('超支文案带金额', progress.tipText.indexOf('超支') === 0, progress.tipText);
    ok('进度条宽度封顶 100%', parseFloat(progress.barWidth) <= 100);
    check('安全档', ledger.budgetProgress(100, 1000).level, 'safe');
    check('预警档（80%）', ledger.budgetProgress(800, 1000).level, 'warn');
    check('超支档', ledger.budgetProgress(1001, 1000).level, 'over');
    check('未设预算分支', ledger.budgetProgress(500, 0).hasBudget, false);

    const rows = ledger.budgetCategoryRows(monthRecords, categories, budget.categoryLimits);
    const levelSet = rows.reduce((set, row) => {
        set[row.levelClass] = true;
        return set;
    }, {});
    ok('分类预算出现超支行', !!levelSet['lv-over'], Object.keys(levelSet).join(','));
    ok('分类预算出现预警行', !!levelSet['lv-warn'], Object.keys(levelSet).join(','));
    ok('分类预算出现安全行', !!levelSet['lv-safe'], Object.keys(levelSet).join(','));
    ok('出现「未设额度」行', rows.some(row => row.hasLimit === false));
    check('额度合计', ledger.budgetLimitSum(budget.categoryLimits), 430000 + 900000 + 50000 + 50000 + 30000);

    /* ========== 8. 周期记账 ========== */
    section('周期记账');
    const templates = (await recurringStore.list()).data;
    check('模板 3 个', templates.length, 3);
    const firstRun = await recurringStore.materialize(month, { today });
    check('本月已生成过，二次调用不再生成', firstRun.data.created, 0);
    check('已生成与已过期共跳过 2 个', firstRun.data.skipped, 2);
    check('未到日子的模板挂起', firstRun.data.future, 1);
    const fitness = (await recordStore.list({ month, categoryId: 'exp_fun' })).data
        .filter(item => item.sourceId === 'demo-tpl-fitness');
    check('健身房周期账已落库 1 笔', fitness.length, 1);
    check('周期账金额正确', fitness[0].amount, 19900);
    const disabled = await recurringStore.toggle('demo-tpl-fitness', false);
    check('关闭模板', disabled.data.enabled, false);
    await recurringStore.toggle('demo-tpl-fitness', true);
    check('31 号模板在 2 月落到 28 号', recurringStore.dateForMonth('2026-02', 31), '2026-02-28');
    check('31 号模板在 4 月落到 30 号', recurringStore.dateForMonth('2026-04', 31), '2026-04-30');
    check('非法月份返回空串', recurringStore.dateForMonth('2026-13', 5), '');

    /* ========== 9. 搜索 ========== */
    section('搜索');
    const coffee = ledger.searchRecords(all, categoryMap, '咖啡');
    ok('「咖啡」有结果', coffee.count > 0, coffee.count);
    ok('「咖啡」命中备注', coffee.records.every(item => item.note.indexOf('咖啡') !== -1 || categoryMap[item.categoryId].name === '餐饮'));
    const rent = ledger.searchRecords(all, categoryMap, '房租');
    check('「房租」每月 1 条 × 13', rent.count, 13);
    const incomeSearch = ledger.searchRecords(all, categoryMap, '收入');
    check('「收入」命中全部收入', incomeSearch.count, incomeList.length);
    const monthSearch = ledger.searchRecords(all, categoryMap, month);
    check('「' + month + '」命中本月全部', monthSearch.count, monthRecords.length);
    const multi = ledger.searchRecords(all, categoryMap, '咖啡 支出');
    ok('多词按「都要命中」', multi.count > 0 && multi.count <= coffee.count, multi.count + ' / ' + coffee.count);
    check('无结果关键词', ledger.searchRecords(all, categoryMap, '量子计算机').count, 0);
    check('空关键词返回空', ledger.searchRecords(all, categoryMap, '   ').count, 0);
    const amountSearch = ledger.searchRecords(all, categoryMap, '25');
    ok('数字当金额搜', amountSearch.count > 0, amountSearch.count);

    /* ========== 10. 导出与导入 ========== */
    section('导出与导入');
    const bundle = exportUtil.buildBundle(all, categoryMap, '全部', new Date(2026, 10, 17));
    const csvLines = bundle.csv.replace(/^\uFEFF/, '').split('\r\n');
    check('CSV 行数 = 表头 + 记录', csvLines.length, all.length + 1);
    check('CSV 带 BOM', bundle.csv.indexOf('\uFEFF'), 0);
    check('表头正确', csvLines[0], '日期,类型,分类,金额(元),备注,来源');
    ok('长备注原样保留', bundle.csv.indexOf('和同事在公司楼下') !== -1);
    const tricky = exportUtil.buildBundle([{
        date: today, type: 'expense', amount: 1234, categoryId: 'exp_food', note: '键盘,鼠标 "机械"', sourceId: '',
    }], categoryMap, '测试', new Date(2026, 10, 17));
    ok('含逗号与引号的备注被转义', tricky.csv.indexOf('"键盘,鼠标 ""机械"""') !== -1, tricky.csv.split('\r\n')[1]);
    ok('周期账来源标注', csvLines.some(line => line.indexOf('周期记账') !== -1));
    check('导出笔数', bundle.count, all.length);

    const analysis = importCsv.analyze(bundle.csv, { categories, existingRecords: all });
    check('导出再导入：全部识别为重复', analysis.duplicateCount, all.length);
    check('导出再导入：没有新记录', analysis.valid.length, 0);
    check('导出再导入：没有坏行', analysis.invalid.length, 0);

    const extraLine = '2026-11-17,支出,餐饮,12.50,导入测试,';
    const analysis2 = importCsv.analyze(bundle.csv + '\r\n' + extraLine, { categories, existingRecords: all });
    check('追加一行只导入 1 笔', analysis2.valid.length, 1);
    check('导入金额转成 1250 分', analysis2.valid[0].amount, 1250);

    const unknownLine = '\uFEFF日期,类型,分类,金额(元),备注\r\n2026-11-17,支出,宠物用品,88.00,猫砂';
    const analysis3 = importCsv.analyze(unknownLine, { categories, existingRecords: [] });
    check('未知分类归到其他', analysis3.valid[0].categoryId, 'exp_other');
    check('未知分类被记录', analysis3.unknownCategories.length, 1);

    /* ========== 11. 一句话记账 ========== */
    section('一句话记账');
    const p1 = parseEntry.parse('午饭 25', { today });
    ok('「午饭 25」解析成功', p1.ok);
    check('识别为餐饮', p1.categoryId, 'exp_food');
    check('金额 2500 分', p1.amountCents, 2500);
    const p2 = parseEntry.parse('打车 32.5', { today });
    check('识别为交通', p2.categoryId, 'exp_transport');
    check('小数金额 3250 分', p2.amountCents, 3250);
    const p3 = parseEntry.parse('昨天咖啡 18', { today });
    check('识别为昨天', p3.date, shiftDay(today, -1));
    const p4 = parseEntry.parse('发工资 18500', { today });
    check('识别为收入', p4.type, 'income');
    ok('「明天」被拒绝', parseEntry.parse('明天吃饭 20', { today }).ok === false);

    /* ========== 12. 交叉一致性 ========== */
    section('交叉一致性');
    const byMonth = {};
    all.forEach(item => {
        byMonth[item.date.slice(0, 7)] = (byMonth[item.date.slice(0, 7)] || 0) + 1;
    });
    check('各月笔数之和 = 总数', Object.keys(byMonth).reduce((total, key) => total + byMonth[key], 0), all.length);
    check('分类排行金额合计 = 本月支出', rank.total, sum(monthRecords, 'expense'));
    check('月度报告收入 = 本月收入', report.income, sum(monthRecords, 'income'));
    const monthSum = Object.keys(byMonth).reduce((total, key) => {
        return total + sum(all.filter(item => item.date.slice(0, 7) === key), 'expense');
    }, 0);
    check('逐月支出合计 = 总支出', monthSum, sum(all, 'expense'));

    /* ========== 13. 分类管理 ========== */
    section('分类管理');
    const pet = await categoryStore.get('demo_pet');
    ok('自定义分类「宠物」已写入', !pet.error && pet.data.name === '宠物');
    check('有流水的自定义分类不可删', (await categoryStore.remove('demo_pet')).error.code, 'CATEGORY_IN_USE');
    check('内置分类不可删', (await categoryStore.remove('exp_food')).error.code, 'BUILTIN_LOCKED');
    check('重名分类被拒', (await categoryStore.create({ type: 'expense', name: '餐饮' })).error.code, 'DUPLICATE_NAME');
    await categoryStore.setHidden('demo_pet', true);
    check('隐藏后默认列表不含', (await categoryStore.list()).data.filter(i => i.id === 'demo_pet').length, 0);
    check('includeHidden 仍可取到', (await categoryStore.list({ includeHidden: true })).data.filter(i => i.id === 'demo_pet').length, 1);
    await categoryStore.setHidden('demo_pet', false);
    check('恢复显示', (await categoryStore.list()).data.filter(i => i.id === 'demo_pet').length, 1);

    /* ========== 14. 一键清空 ========== */
    section('清空演示数据');
    const cleared = await demoData.clear();
    ok('clear 无错误', !cleared.error, cleared.error && cleared.error.message);
    check('流水已清空', (await recordStore.list()).data.length, 0);
    check('预算已清空', (await budgetStore.get()).data.total, 0);
    check('周期模板已清空', (await recurringStore.list()).data.length, 0);
    check('演示目标已回收', (await goalStore.list()).data.length, 0);
    check('演示分类已回收', (await categoryStore.list({ includeHidden: true })).data.some(i => i.id === 'demo_pet'), false);
    check('内置分类一个不少', (await categoryStore.list()).data.length, 15);
    check('清空后重算不崩', ledger.overallStats((await recordStore.list()).data).count, 0);
    check('清空后月度报告为空', ledger.monthReport([], [], month, categoryMap).hasData, false);

    /* ========== 15. 50 条精选数据集（保留，不清空） ========== */
    section('50 条精选数据集');
    const fifty = await demoData.seed('fifty');
    ok('seed(fifty) 无错误', !fifty.error, fifty.error && fifty.error.message);
    check('写入 50 笔', fifty.data.seeded, 50);
    check('周期模板不重复补账', fifty.data.autoCreated, 0);

    const fiftyAll = (await recordStore.list()).data;
    check('库内正好 50 笔', fiftyAll.length, 50);
    check('覆盖 6 个月', new Set(fiftyAll.map(i => i.date.slice(0, 7))).size, 6);
    check('覆盖 16 个分类', new Set(fiftyAll.map(i => i.categoryId)).size, 16);
    ok('日期格式合法且无未来', fiftyAll.every(i => /^\d{4}-\d{2}-\d{2}$/.test(i.date) && i.date <= today));
    ok('金额全是正整数（分）', fiftyAll.every(i => Number.isInteger(i.amount) && i.amount > 0));
    const fiftyCats = (await categoryStore.list({ includeHidden: true })).data;
    const fiftyMap = ledger.buildCategoryMap(fiftyCats);
    ok('分类 id 全部存在', fiftyAll.every(i => !!fiftyMap[i.categoryId]));

    const fiftyMonth = fiftyAll.filter(i => i.date.slice(0, 7) === month);
    check('本月 26 笔', fiftyMonth.length, 26);
    check('本月支出合计', centsText(fiftyMonth, 'expense'), '13,823.51');
    check('本月收入合计', centsText(fiftyMonth, 'income'), '19,826.50');
    const fiftySummary = ledger.monthSummary(fiftyMonth);
    check('本月结余 = 收入 - 支出', fiftySummary.balance, fiftySummary.income - fiftySummary.expense);

    const todayRows = fiftyAll.filter(i => i.date === today);
    check('今天 3 笔', todayRows.length, 3);
    ok('含 1 分钱', fiftyAll.some(i => i.amount === 1));
    ok('含 6,800 单笔', fiftyAll.some(i => i.amount === 680000));
    ok('含 40 字长备注', fiftyAll.some(i => i.note.length === 40));
    ok('含空备注', fiftyAll.some(i => i.note === ''));
    ok('含自定义分类流水', fiftyAll.some(i => i.categoryId === 'demo_pet'));
    const fiftySource = fiftyAll.filter(i => i.sourceId);
    check('2 笔周期来源流水', fiftySource.length, 2);
    ok('周期来源指向真实模板', fiftySource.every(i => ['demo-tpl-fitness', 'demo-tpl-video'].indexOf(i.sourceId) !== -1));

    const fiftyBudget = (await budgetStore.get()).data;
    check('总预算 12,000', fiftyBudget.total, 1200000);
    const usedOf = id => fiftyMonth.filter(i => i.categoryId === id).reduce((s, i) => s + i.amount, 0);
    check('居住超支', ledger.budgetProgress(usedOf('exp_home'), fiftyBudget.categoryLimits.exp_home).level, 'over');
    check('购物接近上限', ledger.budgetProgress(usedOf('exp_shopping'), fiftyBudget.categoryLimits.exp_shopping).level, 'warn');
    check('餐饮安全', ledger.budgetProgress(usedOf('exp_food'), fiftyBudget.categoryLimits.exp_food).level, 'safe');
    check('娱乐未设额度', ledger.budgetProgress(usedOf('exp_fun'), 0).hasBudget, false);

    /* ---------- 目标：8 个，覆盖全部状态 ---------- */
    const fiftyGoals = (await goalStore.list()).data;
    check('写入 8 个目标', fiftyGoals.length, 8);
    const goalRows = goalStore.decorate(fiftyGoals, fiftyAll, today);
    const goalState = title => {
        const row = goalRows.filter(item => item.title === title)[0];
        return row ? row.stateText : '(缺失)' + title;
    };
    check('存钱攒够即达成', goalState('旅行基金'), '已达成');
    check('跨月存钱目标进行中', goalState('换台新电脑'), '进行中');
    check('到期没攒够 = 未达成', goalState('上月的旅行基金'), '未达成');
    check('省钱到期守住 = 已守住', goalState('上月花销上限 1 万'), '已守住');
    check('省钱花超 = 已超支', goalState('本月零花上限 1000'), '已超支');
    check('未来起始日 = 未开始', goalState('明年的旅行'), '未开始');
    check('不设金额只记攒了多少', goalState('今年攒了多少'), '进行中');
    const tripRow = goalRows.filter(item => item.title === '旅行基金')[0];
    ok('达成目标有完成日', !!tripRow && tripRow.completedAt === '2026-08-10', tripRow && tripRow.completedAt);
    ok('达成后进度冻结', !!tripRow && tripRow.percent === 100 && tripRow.progress === 1550000, tripRow && tripRow.progress);

    const fiftyReport = ledger.monthReport(fiftyMonth, fiftyAll.filter(i => i.date.slice(0, 7) === prevMonth), month, fiftyMap);
    ok('月度报告有数据', fiftyReport.hasData === true);
    check('报告收入 = 本月收入', fiftyReport.income, sum(fiftyMonth, 'income'));
    check('报告支出 = 本月支出', fiftyReport.expense, sum(fiftyMonth, 'expense'));
    const fiftyRank = ledger.categoryRank(fiftyMonth, fiftyMap, 'expense');
    check('本月支出第一名：购物', fiftyRank.rows[0].id, 'exp_shopping');
    check('搜索「房租」命中 6 次', ledger.searchRecords(fiftyAll, fiftyMap, '房租').count, 6);
    const fiftyBundle = exportUtil.buildBundle(fiftyAll, fiftyMap, '全部', new Date());
    check('导出 50 笔', fiftyBundle.count, 50);
    ok('导出含周期记账来源列', fiftyBundle.csv.indexOf('周期记账') !== -1);
    const fiftyImport = importCsv.analyze(fiftyBundle.csv, { categories: fiftyCats, existingRecords: fiftyAll });
    check('导出再导入全部判重复', fiftyImport.duplicateCount, 50);

    const fiftyAgain = await demoData.seed('fifty');
    check('重复录入仍是 50 笔', fiftyAgain.data.seeded, 50);
    check('重复录入不翻倍', (await recordStore.list()).data.length, 50);
    check('目标重复录入不翻倍', (await goalStore.list()).data.length, 8);


    console.log(lines.join('\n'));
    console.log('\n' + '='.repeat(52));
    console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
    console.log('='.repeat(52));

    console.log('\n数据画像');
    console.log('  时间范围   ' + seeded.data.meta.firstDate + ' → ' + seeded.data.meta.lastDate + '（13 个月）');
    console.log('  笔数       ' + all.length + ' 笔（支出 ' + all.filter(i => i.type === 'expense').length
        + ' / 收入 ' + all.filter(i => i.type === 'income').length + '）');
    console.log('  累计支出   ¥' + centsText(all, 'expense'));
    console.log('  累计收入   ¥' + centsText(all, 'income'));
    console.log('  本月       ' + monthRecords.length + ' 笔，支出 ¥' + centsText(monthRecords, 'expense')
        + '，收入 ¥' + centsText(monthRecords, 'income'));
    console.log('  本月预算   ¥12,000.00 → 判定 ' + progress.level);
    console.log('  最大一笔   ¥' + seeded.data.meta.maxAmountText + '；最小 ' + format.formatAmount(seeded.data.meta.minAmount));
    console.log('  覆盖分类   ' + seeded.data.meta.categoryCount + ' / 16');

    console.log('\n各页看点');
    console.log('  明细      本月 20+ 笔按日分组，今天 3 笔；左滑任意一条看删除键');
    console.log('  统计      本月超预算、结构条与三列表格；趋势 6 个月；最大一笔 6,800');
    console.log('  日历      本月 17 日今天标记；翻到 6 月看「1.3万」深色块');
    console.log('  年度      ' + (Number(month.slice(0, 4)) - 1) + ' vs ' + month.slice(0, 4) + '，含年终奖与春节红包');
    console.log('  预算      居住超支、购物/餐饮预警、交通/学习安全、其余未设额度');
    console.log('  周期      3 个模板：本月已生成 / 未到日子 / 已过期');
    console.log('  搜索      试「咖啡」「房租」「' + month + '」「收入」');
    console.log('  导出      全部 ' + all.length + ' 笔；再导入一次应全部判重复');

    console.log('\n50 条数据集（当前库内状态）');
    console.log('  时间范围   ' + fiftyAll[fiftyAll.length - 1].date + ' → ' + fiftyAll[0].date + '（6 个月）');
    console.log('  笔数       50 笔（支出 40 / 收入 10）');
    console.log('  本月       ' + fiftyMonth.length + ' 笔，支出 ¥' + centsText(fiftyMonth, 'expense')
        + '，收入 ¥' + centsText(fiftyMonth, 'income'));
    console.log('  预算判定   总预算 ' + progress.level + '；居住 over、购物 warn、餐饮 safe、娱乐未设');
    console.log('  周期账     ' + fiftySource.length + ' 笔来自模板，重跑 materialize 不会重复补');

    if (failed > 0) {
        process.exitCode = 1;
    }
}

// 上一行日期：避免用 Date 计算跨时区
function shiftDay(dateText, delta) {
    const parts = dateText.split('-').map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2] + delta);
    return date.getFullYear() + '-' + format.pad2(date.getMonth() + 1) + '-' + format.pad2(date.getDate());
}

main().catch(error => {
    console.error('自测脚本异常：', error);
    process.exitCode = 1;
});
