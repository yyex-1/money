// 简记 · 回归测试（Node 环境，wx.storage 用内存 Map 模拟）
// 运行：node tests/verify.js
// 覆盖：金额格式化、流水 CRUD、统计聚合、预算、周期账、一句话解析、CSV 导出、边界防护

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
const constants = require(path.join(root, 'utils/constants'));
const recordStore = require(path.join(root, 'utils/record-store'));
const categoryStore = require(path.join(root, 'utils/category-store'));
const budgetStore = require(path.join(root, 'utils/budget-store'));
const recurringStore = require(path.join(root, 'utils/recurring-store'));
const parseEntry = require(path.join(root, 'utils/parse-entry'));
const exportUtil = require(path.join(root, 'utils/export'));
const importCsv = require(path.join(root, 'utils/import-csv'));
const ledger = require(path.join(root, 'utils/ledger'));

const results = [];
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' → 实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected)));
}

function section(title) {
    results.push('\n【' + title + '】');
}

async function main() {
    const today = '2026-11-01';
    const month = '2026-11';

    /* ========== 1. 金额与日期基础 ========== */
    section('金额与日期');
    check('toCents 12.34', format.toCents('12.34'), 1234);
    check('toCents 0.5', format.toCents('0.5'), 50);
    check('toCents 整数', format.toCents('1200'), 120000);
    check('toCents 拒绝多位小数点', Number.isNaN(format.toCents('1.2.3')), true);
    check('toCents 拒绝空串', Number.isNaN(format.toCents('')), true);
    check('formatAmount 千分位', format.formatAmount(123456), '1,234.56');
    check('formatAmount 0', format.formatAmount(0), '0.00');
    check('formatAmountPlain 两位小数', format.formatAmountPlain(1005), '10.05');
    check('回填可逆', format.toCents(format.formatAmountPlain(1234567)), 1234567);
    check('shiftMonth 跨年回退', format.shiftMonth('2026-01', -1), '2025-12');
    check('shiftMonth 跨年前进', format.shiftMonth('2025-12', 1), '2026-01');
    check('monthLabel', format.monthLabel('2026-11'), '2026年11月');
    check('dateLabel', format.dateLabel('2026-11-01'), '11月1日');
    check('weekdayLabel', format.weekdayLabel('2026-11-01'), '周日');
    check('parseDateParts 非法', format.parseDateParts('2026-1-1'), null);

    /* ========== 2. 分类种子 ========== */
    section('分类');
    const seeded = categoryStore.ensureSeed();
    check('种子分类数量', seeded.data, constants.DEFAULT_CATEGORIES.length);
    check('种子幂等', categoryStore.ensureSeed().data, constants.DEFAULT_CATEGORIES.length);

    // 旧版本写入的色板要自动同步成新色板；用户改过的名字不能被覆盖
    const catKey = constants.STORAGE_KEYS.CATEGORIES;
    const legacyCats = store.get(catKey);
    legacyCats[0].color = '#0A84FF';
    legacyCats[0].name = '吃饭';
    store.set(catKey, legacyCats);
    categoryStore.ensureSeed();
    const syncedCats = store.get(catKey);
    check('旧色板自动同步', syncedCats[0].color, constants.DEFAULT_CATEGORIES[0].color);
    check('同步不覆盖改名', syncedCats[0].name, '吃饭');
    syncedCats[0].name = constants.DEFAULT_CATEGORIES[0].name;
    store.set(catKey, syncedCats);
    const expenseCats = await categoryStore.list({ type: 'expense' });
    check('支出分类可列出', expenseCats.data.length > 0, true);
    const custom = await categoryStore.create({ type: 'expense', name: '毛孩子', icon: '🐱', color: '#97A29A' });
    check('自定义分类创建', custom.data.name, '毛孩子');
    await categoryStore.setHidden(custom.data.id, true);
    const visibleAfterHide = await categoryStore.list({ type: 'expense' });
    check('隐藏后不在默认列表', visibleAfterHide.data.filter(item => item.id === custom.data.id).length, 0);
    const withHidden = await categoryStore.list({ type: 'expense', includeHidden: true });
    check('包含隐藏可查到', withHidden.data.filter(item => item.id === custom.data.id).length, 1);

    /* ========== 3. 流水 CRUD 与校验 ========== */
    section('流水读写');
    const created = await recordStore.create({ type: 'expense', amount: 2500, categoryId: 'exp_food', note: '午饭', date: today });
    check('创建成功', !!created.data, true);
    check('金额原样存分', created.data.amount, 2500);
    check('非法类型被拒', !!(await recordStore.create({ type: 'transfer', amount: 100, categoryId: 'exp_food', date: today })).error, true);
    check('零金额被拒', !!(await recordStore.create({ type: 'expense', amount: 0, categoryId: 'exp_food', date: today })).error, true);
    check('负数被拒', !!(await recordStore.create({ type: 'expense', amount: -1, categoryId: 'exp_food', date: today })).error, true);
    check('坏日期被拒', !!(await recordStore.create({ type: 'expense', amount: 100, categoryId: 'exp_food', date: '2026/11/01' })).error, true);
    check('超上限被拒', !!(await recordStore.create({ type: 'expense', amount: constants.AMOUNT_MAX_CENTS + 1, categoryId: 'exp_food', date: today })).error, true);
    check('恰好上限可存', !!(await recordStore.create({ type: 'expense', amount: constants.AMOUNT_MAX_CENTS, categoryId: 'exp_food', date: '2024-12-31' })).data, true);
    check('备注截断到 40 字', (await recordStore.create({ type: 'expense', amount: 100, categoryId: 'exp_food', note: 'x'.repeat(60), date: '2024-12-30' })).data.note.length, 40);

    const byId = await recordStore.get(created.data.id);
    check('按 id 可读', byId.data.note, '午饭');
    const patched = await recordStore.update(created.data.id, { amount: 3000 });
    check('更新金额', patched.data.amount, 3000);
    check('更新保留创建时间', patched.data.createdAt, created.data.createdAt);
    check('更新非法金额被拒', !!(await recordStore.update(created.data.id, { amount: 0 })).error, true);
    check('更新不存在的记录报错', !!(await recordStore.update('nope', { amount: 100 })).error, true);

    await recordStore.create({ type: 'income', amount: 800000, categoryId: 'inc_salary', note: '工资', date: today });
    const listAll = await recordStore.list({});
    check('列表按日期倒序', listAll.data[0].date >= listAll.data[listAll.data.length - 1].date, true);
    const listMonth = await recordStore.list({ month });
    check('按月筛选', listMonth.data.every(item => item.date.slice(0, 7) === month), true);
    check('按类型筛选', (await recordStore.list({ type: 'income' })).data.every(item => item.type === 'income'), true);

    /* ========== 4. 统计聚合 ========== */
    section('统计聚合');
    const monthRecords = (await recordStore.list({ month })).data;
    const categories = await categoryStore.list({ includeHidden: true });
    const categoryMap = ledger.buildCategoryMap(categories.data);

    const summary = ledger.monthSummary(monthRecords);
    check('月汇总支出', summary.expense, 3000);
    check('月汇总收入', summary.income, 800000);
    check('月结余', summary.balance, 797000);
    check('结余文案千分位', summary.balanceText, '7,970.00');

    const groups = ledger.groupByDate(monthRecords, categoryMap, {});
    check('按日分组数量', groups.length, 1);
    check('分组内排序', groups[0].items[0].date, today);
    check('分类名解析', groups[0].items.filter(item => item.name === '餐饮').length > 0, true);

    const rank = ledger.categoryRank(monthRecords, categoryMap, 'expense');
    check('构成排行只有支出', rank.rows.every(row => row.id.indexOf('exp_') === 0), true);
    check('排行第一名是餐饮', rank.rows[0].name, '餐饮');
    check('排行百分比合计约 100', rank.rows.reduce((sum, row) => sum + Number(row.percentText.replace('%', '')), 0) > 99, true);

    const allRecords = (await recordStore.list({})).data;
    const trend = ledger.monthlyTrend(allRecords, month, 3);
    check('趋势图 3 个月', trend.length, 3);
    check('趋势最后一格是当月', trend[trend.length - 1].month, month);
    check('趋势标记当月', trend[trend.length - 1].current, true);

    const progress = ledger.budgetProgress(3000, 100000);
    check('预算有配置', progress.hasBudget, true);
    check('预算剩余', progress.remainText, '970.00');
    check('预算等级 safe', progress.level, 'safe');
    check('零预算不报错', ledger.budgetProgress(1000, 0).hasBudget, false);
    check('超支被识别', ledger.budgetProgress(120000, 100000).level, 'over');

    const found = ledger.searchRecords(allRecords, categoryMap, '午饭');
    check('搜索命中备注', found.count, 1);
    check('搜索命中分类名', ledger.searchRecords(allRecords, categoryMap, '餐饮').count >= 1, true);
    check('搜索空串返回空', ledger.searchRecords(allRecords, categoryMap, '').count, 0);

    const years = ledger.availableYears(allRecords);
    check('可用年份含 2026', years.indexOf(2026) !== -1, true);

    const compare = ledger.yearCompare(allRecords, '2026', '2025');
    check('年度对比今年支出', compare.current.expense, 3000);
    check('去年为空提示', compare.prevEmpty, true);
    const monthly = ledger.monthlyCompare(allRecords, '2026', '2025', 'expense');
    check('月度对比 12 格', monthly.length, 12);
    check('今年 11 月有值', monthly[10].hasCurrent, true);

    /* ========== 5. 预算存储 ========== */
    section('预算存储');
    check('初始无预算', (await budgetStore.get()).data.total, 0);
    check('保存总预算', (await budgetStore.save({ total: 500000 })).data.total, 500000);
    const withLimit = await budgetStore.save({ categoryLimits: { exp_food: 100000 } });
    check('保存分类额度', withLimit.data.categoryLimits.exp_food, 100000);
    check('保存不清空总预算', withLimit.data.total, 500000);
    check('清除预算', (await budgetStore.clear()).data.total, 0);

    /* ========== 6. 周期账 ========== */
    section('周期记账');
    check('31 号遇 2 月', recurringStore.dateForMonth('2026-02', 31), '2026-02-28');
    check('31 号遇 4 月', recurringStore.dateForMonth('2026-04', 31), '2026-04-30');
    check('31 号遇 11 月', recurringStore.dateForMonth('2026-11', 31), '2026-11-30');
    check('非法月份返回空', recurringStore.dateForMonth('2026-13', 5), '');

    const template = await recurringStore.create({
        type: 'expense', amount: 8800, categoryId: 'exp_home', note: '房租',
        dayOfMonth: 5, startMonth: month, lastRunMonth: '', enabled: true,
    });
    check('周期模板创建', !!template.data.id, true);
    const run1 = await recurringStore.materialize(month, { today: '2026-11-20' });
    check('首次生成 1 笔', run1.data.created, 1);
    const run2 = await recurringStore.materialize(month, { today: '2026-11-20' });
    check('重复调用不重复生成', run2.data.created, 0);
    const generated = (await recordStore.list({ month })).data.filter(item => item.sourceId === template.data.id);
    check('生成记录带 sourceId', generated.length, 1);
    check('生成日期按模板日', generated[0].date, '2026-11-05');

    const pending = await recurringStore.create({
        type: 'expense', amount: 1000, categoryId: 'exp_food', note: '订阅',
        dayOfMonth: 28, startMonth: month, lastRunMonth: '', enabled: true,
    });
    const run3 = await recurringStore.materialize(month, { today: '2026-11-20' });
    check('未到日子不生成', run3.data.future >= 1, true);
    check('未到日子无记录', (await recordStore.list({ month })).data.filter(item => item.sourceId === pending.data.id).length, 0);

    /* ========== 7. 一句话记账 ========== */
    section('一句话记账');
    const p1 = parseEntry.parse('昨天打车25', { today });
    check('解析金额', p1.amountCents, 2500);
    check('解析分类', p1.categoryId, 'exp_transport');
    check('解析相对日期', p1.date, '2026-10-31');
    const p2 = parseEntry.parse('工资8000', { today });
    check('识别收入', p2.type, 'income');
    const p3 = parseEntry.parse('午饭12.5', { today });
    check('小数金额', p3.amountCents, 1250);
    check('默认今天', p3.date, today);
    const p4 = parseEntry.parse('1月5日看电影50', { today });
    check('解析绝对日期', p4.date, '2026-01-05');
    check('解析到娱乐', p4.categoryId, 'exp_fun');
    check('无金额报错', parseEntry.parse('瞎写', { today }).ok, false);
    check('未来日期被拒', parseEntry.parse('下个月10号买菜30', { today }).ok, false);
    check('空输入被拒', parseEntry.parse('', { today }).ok, false);

    /* ========== 8. CSV 导出 ========== */
    section('CSV 导出');
    const exportRecords = [
        { id: 'e1', type: 'expense', amount: 2500, categoryId: 'exp_food', note: '午饭,带逗号', date: '2026-11-01', createdAt: 1 },
        { id: 'e2', type: 'income', amount: 800000, categoryId: 'inc_salary', note: '工资', date: '2026-11-01', createdAt: 2 },
    ];
    const bundle = exportUtil.buildBundle(exportRecords, categoryMap, '2026年11月', new Date('2026-11-01T10:00:00'));
    check('导出条数', bundle.count, 2);
    check('导出含表头', bundle.csv.indexOf('日期') !== -1, true);
    check('导出支出金额', bundle.csv.indexOf('25.00') !== -1, true);
    check('导出类型列', bundle.csv.indexOf('支出,餐饮') !== -1, true);
    check('导出收入金额', bundle.csv.indexOf('8000.00') !== -1, true);
    check('逗号内容加引号转义', bundle.csv.indexOf('"午饭,带逗号"') !== -1, true);
    check('文件名含范围与日期', bundle.fileName, '简记账单-2026年11月-20261101.csv');
    check('转义函数处理引号', exportUtil.escapeCell('说"好"'), '"说""好"""');

    /* ========== 9. CSV 导入 ========== */
    section('CSV 导入');
    const roundTrip = importCsv.analyze(bundle.csv, { categories: categories.data, existingRecords: [] });
    check('导出再导入条数一致', roundTrip.valid.length, 2);
    check('导入保留逗号备注', roundTrip.valid.some(item => item.note === '午饭,带逗号'), true);
    check('导入识别收入', roundTrip.valid.filter(item => item.type === 'income').length, 1);
    check('导入金额换算成分', roundTrip.valid.filter(item => item.amount === 800000).length, 1);
    check('导入日期归一', roundTrip.valid[0].date, '2026-11-01');
    check('导入分类按名称命中', roundTrip.valid[0].categoryId, 'exp_food');

    const dup = importCsv.analyze(bundle.csv, { categories: categories.data, existingRecords: exportRecords });
    check('重复记录全部跳过', dup.valid.length, 0);
    check('重复计数正确', dup.duplicateCount, 2);

    const noHeader = importCsv.analyze('2026-11-02,支出,餐饮,12.5,奶茶', { categories: categories.data, existingRecords: [] });
    check('无表头也能解析', noHeader.valid.length, 1);
    check('无表头金额', noHeader.valid[0].amount, 1250);

    const messyText = '日期,类型,分类,金额(元),备注\r\n'
        + '2026/11/3,支出,交通,"¥1,234.56","打车,加班"\r\n'
        + '2026年11月4日,收入,工资,8000,\r\n'
        + '2026-02-30,支出,餐饮,10,坏日期\r\n'
        + '2026-11-05,支出,餐饮,abc,坏金额\r\n'
        + '2026-11-06,转账,餐饮,10,坏类型';
    const messy = importCsv.analyze(messyText, { categories: categories.data, existingRecords: [] });
    check('混合格式有效行数', messy.valid.length, 2);
    check('斜杠日期归一', messy.valid[0].date, '2026-11-03');
    check('千分位与货币符号', messy.valid[0].amount, 123456);
    check('中文日期归一', messy.valid[1].date, '2026-11-04');
    check('无效行数', messy.invalid.length, 3);
    check('无效原因：日期', messy.invalid[0].reason, '日期无法识别');
    check('无效原因：金额', messy.invalid[1].reason, '金额无法识别');
    check('无效原因：类型', messy.invalid[2].reason, '收支类型无法识别');

    const unknownCat = importCsv.analyze('2026-11-07,支出,宠物,20,猫粮', { categories: categories.data, existingRecords: [] });
    check('未知分类落到其他', unknownCat.valid[0].categoryId, 'exp_other');
    check('未知分类被记录', unknownCat.unknownCategories[0], '宠物');

    check('字段内换行解析', importCsv.parseRows('"第一行\n第二行",b')[0][0], '第一行\n第二行');
    check('摘要文案含可导入', importCsv.summarize(messy).indexOf('可导入 2 笔') !== -1, true);

    const beforeImport = (await recordStore.list({})).data.length;
    const bulk = await recordStore.createMany(noHeader.valid);
    check('批量写入成功', bulk.data.created, 1);
    check('批量写入后总数 +1', (await recordStore.list({})).data.length, beforeImport + 1);

    /* ========== 10. 存储容错 ========== */
    section('存储容错');
    store.set(constants.STORAGE_KEYS.RECORDS, 'not-an-array');
    check('被改坏的数据读取不崩', (await recordStore.list({})).data.length, 0);
    store.set(constants.STORAGE_KEYS.RECORDS, [{ id: 'bad' }, null, { id: 'x', type: 'expense', amount: 'abc', categoryId: 'exp_food', date: '2026-11-01', createdAt: 1 }]);
    check('脏记录被全部过滤', (await recordStore.list({})).data.length, 0);
    store.set(constants.STORAGE_KEYS.BUDGET, 'garbage');
    check('预算被改坏返回默认值', (await budgetStore.get()).data.total, 0);

    section('日历视图');
    const calRecs = [
        { id: 'c1', type: 'expense', amount: 2500, date: '2026-11-01', categoryId: 'exp_food' },
        { id: 'c2', type: 'expense', amount: 15800, date: '2026-11-14', categoryId: 'exp_shopping' },
        { id: 'c3', type: 'income', amount: 800000, date: '2026-11-14', categoryId: 'inc_salary' },
        { id: 'c4', type: 'expense', amount: 1200, date: '2026-11-30', categoryId: 'exp_food' },
        { id: 'c5', type: 'expense', amount: 9999, date: '2026-10-15', categoryId: 'exp_food' },
    ];
    const cal = ledger.calendarMonth(calRecs, '2026-11');
    check('2026-11 为 6 行 42 格', [cal.rows, cal.cells.length], [6, 42]);
    check('1 号周日故首格为 10-26', cal.cells[0].date, '2026-10-26');
    check('本月格子 30 个', cal.cells.filter(c => c.inMonth).length, 30);
    check('今天标记存在且唯一', cal.cells.filter(c => c.today).length, 1);
    check('最大支出日强度 4', cal.cells.find(c => c.date === '2026-11-14').level, 4);
    check('小额日强度 1', cal.cells.find(c => c.date === '2026-11-30').level, 1);
    check('无支出日强度 0', cal.cells.find(c => c.date === '2026-11-05').level, 0);
    check('迷你金额取整到元', cal.cells.find(c => c.date === '2026-11-14').amountText, '158');
    check('月汇总支出', cal.summary.expense, 19500);
    check('记账天数', cal.summary.activeDays, 3);
    check('跨月数据不计入', cal.summary.income, 800000);
    const calEmpty = ledger.calendarMonth([], '2026-02');
    check('空月 5 行', calEmpty.rows, 5);
    check('空月汇总为零', [calEmpty.summary.expense, calEmpty.summary.activeDays], [0, 0]);
    check('强度边界 0', ledger.calendarLevel(0, 1000), 0);
    check('强度边界 4', ledger.calendarLevel(1000, 1000), 4);
    check('迷你金额万位', ledger.shortMoney(1234567), '1.2万');
    check('迷你金额十元', ledger.shortMoney(999), '10');

    section('月度报告');
    const reportCats = [
        { id: 'r_rent', name: '房租', icon: '🏠', color: '#6B9E8A', type: 'expense' },
        { id: 'r_food', name: '餐饮', icon: '🍜', color: '#E8875A', type: 'expense' },
        { id: 'r_bus', name: '交通', icon: '🚌', color: '#7FA8C9', type: 'expense' },
    ];
    const rMap = ledger.buildCategoryMap(reportCats);
    const rCur = [
        { id: 'm1', type: 'expense', amount: 300000, categoryId: 'r_rent', note: '六月房租', date: '2025-06-01' },
        { id: 'm2', type: 'expense', amount: 60000, categoryId: 'r_food', note: '', date: '2025-06-03' },
        { id: 'm3', type: 'expense', amount: 40000, categoryId: 'r_food', note: '', date: '2025-06-08' },
        { id: 'm4', type: 'expense', amount: 2000, categoryId: 'r_bus', note: '', date: '2025-06-09' },
    ];
    const rPrev = [
        { id: 'n1', type: 'expense', amount: 300000, categoryId: 'r_rent', note: '', date: '2025-05-01' },
        { id: 'n2', type: 'expense', amount: 50000, categoryId: 'r_food', note: '', date: '2025-05-03' },
    ];
    const rep = ledger.monthReport(rCur, rPrev, '2025-06', rMap);
    check('日均按整月天数', rep.avgText, '134.00');
    check('日均口径提示', rep.avgHint, '按整月 30 天算');
    check('报告记账天数', rep.activeDays, 4);
    check('报告笔数', rep.recordCount, 4);
    check('最大单笔归到房租', rep.biggest.name, '房租');
    check('最大单笔日期', rep.biggest.dateLabel, '6月1日');
    check('最大单笔金额', rep.biggest.amountText, '3,000.00');
    check('环比差额', rep.compare.deltaAmount, 52000);
    check('环比方向', rep.compare.cls, 'up');
    check('环比文案', rep.compare.text, '比上月多花 ¥520.00');
    check('结构条首段是最大分类', rep.structure[0].name, '房租');
    check('结构条首段标百分比', rep.structure[0].label, '75%');
    check('结构条末段是其他', rep.structure[rep.structure.length - 1].name, '其他');
    check('结构条宽度合计 100', Math.round(rep.structure.reduce((sum, item) => sum + parseFloat(item.width), 0)), 100);
    check('洞察不超过三条', rep.insights.length <= 3, true);
    check('洞察首条点名最大分类', rep.insights[0].indexOf('房租') !== -1, true);
    check('洞察不重复点名同一分类', rep.insights[rep.insights.length - 1].indexOf('最大一笔') === -1, true);
    check('收入结构单独一份', Array.isArray(rep.structures.income), true);
    const repEmpty = ledger.monthReport([], [], '2025-07', rMap);
    check('空月没有数据', repEmpty.hasData, false);
    check('空月洞察为空', repEmpty.insights.length, 0);
    check('空月最大单笔为空', repEmpty.biggest, null);
    check('空月日均归零', repEmpty.avgText, '0.00');
    check('日均位数正常时不降档', rep.avgLong, false);
    const repLong = ledger.monthReport(
        [{ id: 'L1', type: 'expense', amount: 88888800, categoryId: 'r_rent', note: '', date: '2025-08-01' }],
        [], '2025-08', rMap
    );
    check('日均位数过长时降档', repLong.avgLong, true);

    section('深色模式主题');
    const fs = require('fs');
    const appWxss = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
    check('app.wxss 含深色覆盖块', appWxss.indexOf('.page.theme-dark') !== -1, true);
    check('深色底为 #121212', appWxss.indexOf('background: #121212') !== -1, true);
    check('卡片投影已清零', appWxss.indexOf('box-shadow: 0 4rpx 16rpx') === -1, true);
    check('渐变装饰已清', appWxss.indexOf('gradient') === -1, true);
    check('页面声明保留原值兜底', /background: #FFFFFF;[\s\S]{0,40}?background: var\(--c-01\);/.test(appWxss), true);
    check('强调色 #D43C33 已落到变量', appWxss.indexOf('--c-08: #D43C33') !== -1, true);
    check('对比色 #2E9E77 已落到变量', appWxss.indexOf('--c-18: #2E9E77') !== -1, true);
    check('墨色五档齐备', ['--c-04: #323232', '--c-05: #4A4A4A', '--c-06: #6E6E6E', '--c-16: #9A9A9A', '--c-29: #C8C8C8'].every(function (v) { return appWxss.indexOf(v) !== -1; }), true);
    check('卡片描边 #EFEFEF', appWxss.indexOf('--c-63: #EFEFEF') !== -1, true);
    /* 杂志式版式：每页一个主角，其余靠留白与细线分层 */
    check('主角字号 116rpx', /\.hero-num,\s*\n?\.lead \{[\s\S]{0,220}?font-size: 116rpx/.test(appWxss), true);
    check('主角降档 76rpx 仍保留', appWxss.indexOf('.hero-num-s,') !== -1 || appWxss.indexOf('.lead-s {') !== -1, true);
    check('眉标字距 6rpx', /\.kicker \{[\s\S]{0,160}?letter-spacing: 6rpx/.test(appWxss), true);
    check('内文栏宽 48rpx', /\.mg \{[\s\S]{0,120}?padding-left: 48rpx/.test(appWxss), true);
    let noCardOk = true;
    let heroCountOk = true;
    ['home', 'stats', 'mine', 'add', 'category', 'year', 'budget', 'recurring', 'search', 'calendar'].forEach(name => {
        const wxml = fs.readFileSync(path.join(root, 'pages', name, name + '.wxml'), 'utf8');
        /* 正文区不再出现卡片容器 */
        if (wxml.indexOf('glass') !== -1) noCardOk = false;
        /* 每页至少有一个主角类：hero-num / lead / 页面自定义大数字 */
        const hasLead = wxml.indexOf('hero-num') !== -1 || wxml.indexOf('class="lead') !== -1 ||
            wxml.indexOf('result-count') !== -1 || wxml.indexOf('year-text') !== -1 ||
            wxml.indexOf('amount-value') !== -1 || wxml.indexOf('hero-value') !== -1 ||
            wxml.indexOf('total-input') !== -1 || wxml.indexOf('sum-value') !== -1 ||
            wxml.indexOf('head-count') !== -1 || wxml.indexOf('donut-canvas') !== -1;
        if (!hasLead) heroCountOk = false;
    });
    check('10 个页面正文区已无卡片容器', noCardOk, true);
    check('10 个页面各有主角元素', heroCountOk, true);
    check('金额走等宽数字字体', appWxss.indexOf('DIN Alternate') !== -1, true);
    check('旧主色残留为 0', /#0A84FF|#6B9E8A|#FF6B35|#3D5A78/.test(appWxss) === false, true);
    const themeJson = JSON.parse(fs.readFileSync(path.join(root, 'theme.json'), 'utf8'));
    check('theme.json 含深色背景', !!themeJson.dark.bgColor, true);
    const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
    check('app.json 开启 darkmode', appJson.darkmode, true);
    check('日历页已注册', appJson.pages.indexOf('pages/calendar/calendar') !== -1, true);
    const pageNames = ['home', 'stats', 'mine', 'add', 'category', 'year', 'budget', 'recurring', 'search', 'calendar'];
    let themeWxmlOk = true;
    let themeJsOk = true;
    pageNames.forEach(name => {
        const wxml = fs.readFileSync(path.join(root, 'pages', name, name + '.wxml'), 'utf8');
        const js = fs.readFileSync(path.join(root, 'pages', name, name + '.js'), 'utf8');
        if (wxml.indexOf('theme-{{theme}}') === -1) themeWxmlOk = false;
        if (js.indexOf("theme: 'light'") === -1 || js.indexOf('currentTheme()') === -1) themeJsOk = false;
    });
    check('10 个页面根节点绑定主题类', themeWxmlOk, true);
    check('10 个页面含主题数据与同步', themeJsOk, true);
    const tabWxss = fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxss'), 'utf8');
    check('tabBar 含深色覆盖', tabWxss.indexOf('.tabbar.theme-dark') !== -1, true);
    const appJs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    check('app.js 监听系统主题', appJs.indexOf('onThemeChange') !== -1, true);

    /* 50 条测试数据：数量锁死、写入幂等；v1.0 起页面入口已彻底移除，
     * 数据集只供 tests/ 下的脚本灌数据，不再打进上传包。 */
    const demoJs = fs.readFileSync(path.join(root, 'utils/demo-data.js'), 'utf8');
    check('50 条数据集笔数锁定', /const FIFTY_TOTAL = 50;/.test(demoJs), true);
    check('50 条数据集已导出', demoJs.indexOf('buildFifty,') !== -1, true);
    check('50 条数据集不重复补周期账', demoJs.indexOf('lastRunMonth: currentMonth') !== -1, true);
    const mineJs = fs.readFileSync(path.join(root, 'pages/mine/mine.js'), 'utf8');
    const mineWxml = fs.readFileSync(path.join(root, 'pages/mine/mine.wxml'), 'utf8');
    check('我的页不再有测试数据入口', mineJs.indexOf("key: 'demo-fifty'") === -1, true);
    check('菜单分组标题仍由数据驱动', mineWxml.indexOf('{{group.title}}') !== -1, true);
    check('页面不再引入 demo-data / 不再判断 envVersion',
        mineJs.indexOf('demo-data') === -1 && mineJs.indexOf("env === 'release'") === -1, true);

    /* 温柔的时段问候：节气 / 节日 / 时段前缀正确，同一天同一时段稳定 */
    const greeting = require(path.join(root, 'utils/greeting'));
    check('小雪当晚带节气前缀', greeting.build(new Date(2026, 10, 22, 20, 0)).indexOf('今日小雪') === 0, true);
    check('节气后两天叫「时节」', greeting.build(new Date(2026, 10, 24, 8, 0)).indexOf('小雪时节') === 0, true);
    check('国庆节有前缀', greeting.build(new Date(2026, 9, 1, 12, 0)).indexOf('今日国庆节') === 0, true);
    check('农历春节有前缀', greeting.build(new Date(2026, 1, 17, 9, 0)).indexOf('今日春节') === 0, true);
    check('月初有鼓励', greeting.build(new Date(2026, 5, 1, 10, 0)).indexOf('新的一个月开始了') !== -1, true);
    check('月末有提醒', greeting.build(new Date(2026, 4, 31, 19, 0)).indexOf('这个月最后一天') !== -1, true);
    const greetA = greeting.build(new Date(2026, 10, 17, 20, 5));
    const greetB = greeting.build(new Date(2026, 10, 17, 20, 40));
    check('同一时段问候稳定', greetA === greetB, true);
    const allPools = ['清晨好', '上午好', '午间好', '午后好', '傍晚好', '晚上好', '夜深了'];
    check('时段问候词齐全', allPools.every(word => fs.readFileSync(path.join(root, 'utils/greeting.js'), 'utf8').indexOf(word) !== -1), true);
    check('首页接入了问候模块', fs.readFileSync(path.join(root, 'pages/home/home.js'), 'utf8').indexOf('utils/greeting') !== -1, true);

    /* ========== 页面分享能力（2026-11-26 真机截图：转发 / 朋友圈置灰） ========== */
    section('页面分享能力：转发给朋友 + 分享到朋友圈');
    const shareUtil = require(path.join(root, 'utils/share'));
    check('分享模块导出 6 项', Object.keys(shareUtil).length, 6);
    check('朋友圈分享默认开启', shareUtil.ENABLE_TIMELINE, true);
    check('转发 path 以 / 开头', shareUtil.SHARE_PATH.charAt(0), '/');
    check('转发 path 落在首页', shareUtil.SHARE_PATH, '/pages/home/home');
    // appJson 已在上方（darkmode 段）解析，直接复用
    check('转发 path 是 app.json 注册页面',
        appJson.pages.indexOf(shareUtil.SHARE_PATH.slice(1)) !== -1, true);
    const sam = shareUtil.shareAppMessage();
    check('onShareAppMessage 返回对象而非 undefined', typeof sam === 'object' && sam !== null, true);
    check('转发内容含标题与路径',
        sam.title === shareUtil.SHARE_TITLE && sam.path === shareUtil.SHARE_PATH, true);
    const stl = shareUtil.shareTimeline();
    check('朋友圈分享只给标题（单页模式不支持自定义路径）',
        typeof stl.title === 'string' && stl.path === undefined, true);
    let shareMenuOpt = null;
    global.wx.showShareMenu = function (opt) { shareMenuOpt = opt; };
    shareUtil.enableShareMenu();
    delete global.wx.showShareMenu;
    check('enableShareMenu 调用 wx.showShareMenu', shareMenuOpt !== null, true);
    check('菜单同时开启 shareAppMessage 与 shareTimeline',
        JSON.stringify(shareMenuOpt && shareMenuOpt.menus),
        JSON.stringify(['shareAppMessage', 'shareTimeline']));
    const pageJss = appJson.pages.map(p => path.join(root, p + '.js'));
    const shareContract = p => {
        const txt = fs.readFileSync(p, 'utf8');
        return txt.indexOf("require('../../utils/share')") !== -1
            && txt.indexOf('onShareAppMessage: share.shareAppMessage') !== -1
            && txt.indexOf('onShareTimeline: share.shareTimeline') !== -1
            && txt.indexOf('share.enableShareMenu();') !== -1;
    };
    check('全部 ' + appJson.pages.length + ' 个页面接入分享（require + 两回调 + 开启菜单）',
        pageJss.every(shareContract), true);
    check('没有页面调用 hideShareMenu 关掉入口',
        pageJss.some(p => fs.readFileSync(p, 'utf8').indexOf('hideShareMenu') !== -1), false);

    /* ========== 汇总 ========== */
    const failed = results.filter(item => item.indexOf('FAIL') === 0);
    const passed = results.filter(item => item.indexOf('PASS') === 0).length;
    console.log(results.join('\n'));
    console.log('\n通过 ' + passed + ' 项，失败 ' + failed.length + ' 项');
    process.exit(failed.length > 0 ? 1 : 0);
}

main().catch(error => {
    console.error('测试框架异常：', error);
    process.exit(1);
});
